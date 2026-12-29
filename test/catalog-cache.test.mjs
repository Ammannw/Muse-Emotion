import test from 'node:test'
import assert from 'node:assert/strict'
import fs, { mkdtempDisposableSync, mkdirSync, writeFileSync, readFileSync, renameSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { register, annotate, saveProject, catalog } from '../server/projects.mjs'
import { createCatalogReader } from '../server/catalog-cache.mjs'
import { serve } from '../server/http.mjs'

function sample(t) {
  const temp=mkdtempDisposableSync(join(tmpdir(),'me-library-'))
  t.after(()=>temp.remove())
  const root=join(temp.path,'runs')
  const run=join(root,'test')
  mkdirSync(run,{recursive:true})
  const reader=createCatalogReader(root)
  const read=async(active=null)=>JSON.parse((await reader(active,true)).body)
  const receipt=JSON.stringify({marker:'fixture',baseline:0,sessionId:'private',title:'旧回执'})
  return {root,run,work:temp.path,read,receipt}
}

test('无变化的列表请求复用结果，不重新读取 JSON 或枚举作品和任务目录',async t=>{
  const {root,run,receipt}=sample(t)
  register(root,'test',{title:'云'})
  writeFileSync(join(run,'receipt.json'),receipt)
  writeFileSync(join(run,'watch.json'),'{"status":"unknown"}')
  const server=await serve({root,open:()=>assert.fail('不应查询账号')})
  t.after(()=>server.close())
  const get=(path,headers)=>fetch(server.url+'/api/projects'+path,{headers})
  const reads=t.mock.method(fs,'readFileSync')
  const scans=t.mock.method(fs,'readdirSync')
  syncBuiltinESMExports()
  t.after(()=>{t.mock.restoreAll();syncBuiltinESMExports()})
  const counts=()=>[reads.mock.callCount(),scans.mock.callCount()]
  for (let i=0;i<3;i++) catalog(root,null)
  const baseline=counts()
  reads.mock.resetCalls()
  scans.mock.resetCalls()
  const first=await get('?report=1')
  const etag=first.headers.get('etag')
  assert.ok(etag)
  assert.equal((await first.json()).projects[0].title,'云')
  const cold=counts()
  assert.ok(cold.every(n=>n>0))
  for (let i=0;i<3;i++) assert.equal((await get('?report=1',{'If-None-Match':etag})).status,304)
  const repeated=counts().map((n,i)=>n-cold[i])
  t.diagnostic('三次原始目录读取与首次 HTTP、后续三次条件请求的文件读取/目录枚举次数 '+JSON.stringify([baseline,cold,repeated]))
  const plain=await get('',{'If-None-Match':etag})
  assert.equal(plain.status,200)
  assert.ok(Array.isArray(await plain.json()))
  assert.deepEqual(counts(),cold)
  annotate(root,'test',{kind:'rename',title:'风'})
  const changed=await get('?report=1',{'If-None-Match':etag})
  assert.equal(changed.status,200)
  assert.equal((await changed.json()).projects[0].title,'风')
})

test('外部等长改写、媒体缺失和恢复、坏档提示与回收站恢复均在下一次请求生效',async t=>{
  const {root,run,work,read,receipt}=sample(t)
  const {project,version,dir}=register(root,'test',{title:'春',mode:'import'})
  const path='projects/'+project.id+'/V01/video.gif'
  version.exports.push({path,publishedPath:'成品/作品.gif'})
  saveProject(root,project)
  const file=join(dir,'..','project.json')
  const original=readFileSync(file,'utf8')
  const media=join(run,'original.mp4')
  const first=async()=>(await read()).projects[0]
  const output=async()=>(await first()).versions[0].exports[0].availablePath
  assert.equal((await first()).versions[0].status,'missing')
  writeFileSync(file,JSON.stringify({...JSON.parse(original),title:'秋'},null,2))
  assert.equal((await first()).title,'秋')
  writeFileSync(media,'video')
  assert.equal((await first()).versions[0].hasVideo,true)
  writeFileSync(media,'')
  assert.equal((await first()).versions[0].hasVideo,false)
  assert.equal(await output(),null)
  mkdirSync(join(work,'成品'))
  writeFileSync(join(work,'成品/作品.gif'),'GIF89a')
  assert.equal(await output(),'成品/作品.gif')
  writeFileSync(join(work,path),'GIF89a')
  assert.equal(await output(),path)
  renameSync(join(work,path),join(work,'away.gif'))
  assert.equal(await output(),'成品/作品.gif')
  writeFileSync(file,'{')
  assert.equal((await read()).warnings.length,1)
  writeFileSync(file,original)
  assert.equal((await read()).warnings.length,0)
  writeFileSync(join(run,'receipt.json'),receipt)
  annotate(root,'test',{kind:'archive',archived:true})
  const {archivedAt}=await first()
  const {folder}=annotate(root,'test',{kind:'delete',confirmed:true,archivedAt})
  assert.deepEqual(await read(),{projects:[],warnings:[]})
  const bin=join(work,folder)
  const backup=join(bin,'recycled-names.json')
  writeFileSync(backup,'{')
  assert.equal((await read()).warnings[0].path,folder+'/recycled-names.json')
  writeFileSync(backup,'["test"]')
  assert.equal((await read()).warnings.length,0)
  renameSync(bin,join(work,'projects',project.id))
  assert.equal((await first()).archivedAt,archivedAt)
})

test('空库、新回执、迟到原片、查询状态与外部跟踪进程退出均不会被旧列表遮住',async t=>{
  const {root,run,receipt,read}=sample(t)
  assert.deepEqual((await read()).projects,[])
  writeFileSync(join(run,'receipt.json'),receipt)
  const version=async active=>(await read(active)).projects[0].versions[0]
  assert.equal((await version()).status,'unchecked')
  writeFileSync(join(run,'final-check.json'),'{"error":"outcome_unknown"}')
  assert.equal((await version()).status,'unknown')
  writeFileSync(join(run,'original.mp4'),'movie')
  assert.equal((await version()).status,'downloaded')
  const child=spawn(process.execPath,['-e','process.stdin.resume()'],{windowsHide:true})
  t.after(()=>{if(child.exitCode===null)child.kill()})
  await once(child,'spawn')
  writeFileSync(join(run,'watch.json'),JSON.stringify({status:'received',watcher:child.pid}))
  assert.equal((await version()).tracking,true)
  const done=once(child,'exit')
  child.stdin.end()
  await done
  assert.equal((await version()).status,'paused')
  assert.equal((await version('test')).tracking,true)
  assert.equal((await version()).tracking,false)
  mkdirSync(join(root,'another'))
  writeFileSync(join(root,'another','receipt.json'),receipt)
  assert.equal((await read()).projects.length,2)
})
