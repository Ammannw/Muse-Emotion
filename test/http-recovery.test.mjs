import {test} from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempDisposableSync,mkdirSync,writeFileSync} from 'node:fs'
import {serve} from '../server/http.mjs'

async function setup(t){
  const tmp=mkdtempDisposableSync(join(tmpdir(),'me-recovery-'))
  const root=join(tmp.path,'runs')
  mkdirSync(root)
  const app=await serve({root,open:async()=>{throw Error('no account required')}})
  t.after(async()=>{await app.close(); tmp.remove()})
  const get=path=>fetch(app.url+'/api/'+path)
  return {get,app,root,dir:tmp.path}
}

test('作品与诊断页保留正常条目且能定位损坏项，原数组调用不受影响',async t=>{
  const {dir,root,get}=await setup(t)
  for(const id of ['valid','broken']){
    const folder=join(dir,'projects',id)
    mkdirSync(folder,{recursive:true})
    writeFileSync(join(folder,'project.json'),id==='broken'?'{':JSON.stringify({id,title:'测试',versions:[{name:'ok',mode:'import'}]}))
  }
  writeFileSync(join(root,'issues.jsonl'),'{"stage":"download"}\nnot-json\n')
  const list=await (await get('projects?report=1')).json()
  assert.ok(list.projects?.some(p=>p.id==='valid'))
  assert.ok(list.warnings.some(w=>w.path==='projects/broken/project.json'))
  assert.ok(Array.isArray(await (await get('projects')).json()))
  const detail=await (await get('diagnostics?report=1')).json()
  assert.ok(detail.groups.some(g=>g.download===1))
  assert.ok(detail.warnings.some(w=>w.line===2))
  assert.ok(Array.isArray(await (await get('diagnostics')).json()))
})

test('输入格式错误不报账号异常，诊断记录不返回正文或查询参数',async t=>{
  const {get,app}=await setup(t)
  const res=await fetch(app.url+'/api/notes?text=personal-query',{
    method:'POST',headers:{'X-Muse-Video':'1','Content-Type':'application/json'},body:'private-input'
  })
  assert.equal(res.status,400)
  assert.doesNotMatch(await res.text(),/账号操作失败|private-input/)
  assert.equal((await get('video/%ZZ')).status,400)
  const {recent}=await (await get('diagnostics?report=1')).json()
  assert.ok(recent.length>=1)
  assert.doesNotMatch(JSON.stringify(recent),/private-input|personal-query|%ZZ/)
})
