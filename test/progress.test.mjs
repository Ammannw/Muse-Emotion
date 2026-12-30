import test from 'node:test'
import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {mkdtempDisposableSync, writeFileSync, mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {version,buildId} from '../server/connection/service.mjs'

// 运行工作台和随命令启动的子进程。只替换 HTTP 与等待时钟，不启动服务或读取账号库。
async function exercise(command, states, {freeOnly, legacy=false}={}) {
  using tmp=mkdtempDisposableSync(join(tmpdir(),'me-progress-'))
  const init=join(tmp.path,'test.mjs')
  const args=[command,'sample']
  if(command==='submit'){
    writeFileSync(join(tmp.path,'prompt.txt'),'演示创意')
    writeFileSync(join(tmp.path,'plan.json'),JSON.stringify({
      title:'本地测试',request:'测试',alias:'不可外显',inputs:[],prompt:'prompt.txt',freeOnly
    }))
    args.push('plan.json')
  } else {
    mkdirSync(join(tmp.path,'runs','sample'),{recursive:true})
    writeFileSync(join(tmp.path,'runs','sample','receipt.json'),'{}')
  }
  writeFileSync(init,`
    import timers from 'node:timers/promises'
    import {syncBuiltinESMExports} from 'node:module'
    import {workspaceId} from '${new URL('../server/connection/endpoint.mjs',import.meta.url).href}'
    process.chdir=()=>{}
    let clock=0
    Date.now=()=>clock
    timers.setTimeout=async ms=>{clock+=ms}
    syncBuiltinESMExports()
    const states=${JSON.stringify(states)}
    let posted=false
    globalThis.fetch=async (url,{body,headers})=>{
      const path=new URL(url).pathname
      if(path==='/api/identity')return Response.json({app:'muse-video',version:'${version}',buildId:'${buildId}',
        workspace:headers['X-Muse-Workspace'],store:workspaceId(process.env.MUSE_VIDEO_ACCOUNTS)})
      if(path==='/api/state'){
        if(!posted)return Response.json({accounts:['不可外显'],jobs:[]})
        if(!states.length)throw Error('查询超过终态')
        const [status,active,stage,phase,child,tasks]=states.shift()
        const jobs=[{name:'other',status:'failed'},{name:'sample',status,title:'不可外显'}]
        if(child)jobs.push({name:'child',replaces:'sample',status:child})
        return Response.json({tasks,activeTasks:tasks?.map(t=>t.name),active:active===true?'sample':active||null,jobs,phase,stage,alias:'不可外显'})
      }
      if(posted||path!=='${command==='resume'?'/api/control':'/api/jobs/deliver'}')throw Error('错误提交路径')
      if(path==='/api/control'&&JSON.parse(body).action!=='resume')throw Error('续查发包')
      posted=true
      if(${legacy})return Response.json({error:'没有这个入口'},{status:404})
      return Response.json({name:'sample',status:'unconfirmed'})
    }
  `)
  try {
    return await promisify(execFile)(process.execPath,[resolve('tools/workbench.mjs'),...args],{
      cwd:tmp.path,windowsHide:true,timeout:10_000,env:{...process.env,MUSE_VIDEO_PORT:'1',
        MUSE_VIDEO_ACCOUNTS:join(tmp.path,'accounts'),NODE_OPTIONS:'--import='+pathToFileURL(init).href}
    })
  } catch (error) {
    if (typeof error.code!=='number') throw error
    return error
  }
}

test('提交只在 stderr 显示当前任务的进度，长等待提示且不重复收件',async()=>{
  const {stdout,stderr}=await exercise('submit',[
    ['unconfirmed',true],['received',true],...Array(17).fill(['no_video',true]),
    ['no_video',true,'download'],['downloaded',false]
  ])
  assert.match(stderr,/正在提交.*核对收件.*已收件.*等待附件.*30 秒.*正在下载.*原片已下载/s)
  assert.equal(stderr.match(/已收件/g).length,1)
  assert.doesNotMatch(stderr,/不可外显|失败/)
  assert.equal(JSON.parse(stdout.split('\n')[0]).status,'downloaded')
  assert.doesNotMatch(stdout,/正在提交|已收件|等待附件/)
})

test('快速回片不虚构中间状态，未见收件时停止不误报，续查不提交',async()=>{
  const fast=await exercise('submit',[['downloaded',false]])
  assert.match(fast.stderr,/已收件.*原片已下载/s)
  assert.doesNotMatch(fast.stderr,/已有回复/)
  const lost=await exercise('resume',[['unconfirmed',true,'check','retrying'],['paused',false]])
  assert.equal(lost.code,1)
  assert.match(lost.stderr,/续查.*重连.*暂停.*勿重复提交/s)
  assert.doesNotMatch(lost.stderr,/正在提交|已收件|不可外显/)
  const ended=await exercise('resume',[['no_video',true],['unknown',false]])
  assert.equal(ended.code,2)
  assert.match(ended.stderr,/已收件.*等待附件.*结果未知.*勿重复提交/s)
})

test('仅用免费额度走独立入口，旧服务拒绝时不降级，错误值不提交',async()=>{
  const done=[['downloaded',false]]
  for(const freeOnly of [true,false]){
    const result=await exercise('submit',done,{freeOnly})
    assert.match(result.stderr,/原片已下载/)
  }
  const old=await exercise('submit',done,{freeOnly:true,legacy:true})
  assert.equal(old.code,1)
  assert.match(old.stderr,/没有这个入口|请.*升级/)
  assert.doesNotMatch(old.stderr,/已收件/)
  const bad=await exercise('submit',done,{freeOnly:'true'})
  assert.equal(bad.code,1)
  assert.match(bad.stderr,/freeOnly 必须为 true 或 false/)
  assert.doesNotMatch(bad.stderr,/正在提交/)
})

test('新版回执先落盘而后台仍在交接，提交命令等待真实取片并返回新版任务名',async()=>{
  const result=await exercise('submit',[
    ['verifying',true,'generate','ready'],
    ['failed',true,'submit','ready','unchecked'],
    ['failed','child','generate','ready','received'],
    ['failed',false,null,'ready','downloaded']
  ])
  assert.match(result.stderr,/核查原会话.*新开版本.*原片已下载/s)
  const end=JSON.parse(result.stdout)
  assert.equal(end.status,'downloaded')
  assert.equal(end.name,'child')
})

test('第二条并行任务只读取自己的重连阶段，一直等到自己的附件',async()=>{
  const result=await exercise('resume',[
    ['received','other','generate','ready',null,[{name:'other'},{name:'sample',phase:'retrying',stage:'download',issue:'视频传输中断'}]],
    ['downloaded','other','generate','ready',null,[{name:'other'}]]
  ])
  assert.match(result.stderr,/视频传输中断.*原片已下载/s)
  assert.equal(JSON.parse(result.stdout).status,'downloaded')
})
