import {test} from 'node:test'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempDisposableSync,writeFileSync,readFileSync} from 'node:fs'
import {Desk} from '../server/desk.mjs'
import {detail} from '../server/projects.mjs'
import {jobs} from '../server/runs.mjs'
import {serve} from '../server/http.mjs'

function setup(t,n=3){
  const tmp=mkdtempDisposableSync(join(tmpdir(),'me-delivery-'))
  const root=join(tmp.path,'runs'),prompt=join(tmp.path,'prompt.txt')
  writeFileSync(prompt,'=== 视频提示词 ===\nhello')
  const sends=[],sessions=[],trail=[]
  const accounts=Array.from({length:n},(_,i)=>({id:String(i),alias:'演示'+i}))
  const driver={
    accounts:()=>accounts,async close(){},async warm(id){trail.push(id)},async drop(){},
    async quota(){return {planType:'FREE',usedPercent:20}},
    fleet:{
      protocolSessions:async()=>({sessions:sessions.map((s,i)=>({sessionId:'s'+i}))}),
      protocol:{ensureGroupSession:async()=>{sessions.push([]);return 's'+(sessions.length-1)}},
      protocolChatHistory:async(id,sessionId)=>({sessionId,events:sessions[Number(sessionId.slice(1))],maxSeq:sessions[Number(sessionId.slice(1))].length}),
      async sendProtocolChat(id,{text}){
        sends.push(id)
        sessions.at(-1).push({seq:1,role:'user',text,files:[]})
        return {sent:true}
      },
      async protocolMedia(){return {buffer:Buffer.from('0000ftypfake')}}
    }
  }
  const desk=new Desk(driver,root,{poll:90000})
  const plan={title:'原创',inputs:[],prompt,request:'试拍',creative:'hello',mode:'agent',replyFormat:'status-line',freeOnly:true,delivery:true}
  const reply=(label,files=[])=>sessions.at(-1).push({role:'assistant',isFinalReply:true,seq:sessions.at(-1).length+1,text:'制作状态：'+label,files})
  t.after(async()=>{await desk.close();tmp.remove()})
  return {root,desk,plan,driver,sends,reply,sessions,trail}
}
test('服务繁忙后先回查，迟到原片优先，不生成第二次',async t=>{
  const {desk,plan,sends,reply}=setup(t)
  await desk.send('first',plan)
  reply('服务繁忙')
  assert.equal((await desk.tick('poll')).status,'verifying')
  reply('已完成',[{name:'out.mp4',mime:'video/mp4',path:'out'}])
  assert.equal((await desk.tick('poll')).status,'downloaded')
  assert.deepEqual(sends,['0'])
})
test('明确繁忙且无片后换号，保留原稿和作品关系。重复繁忙中止，不遍历所有账号',async t=>{
  const {desk,plan,sends,reply,root}=setup(t)
  await desk.send('first',plan)
  reply('服务繁忙')
  await desk.tick('poll')
  const v2=await desk.tick('poll')
  assert.equal(v2.status,'unconfirmed')
  assert.deepEqual(sends,['0','1'])
  const d=detail(root,v2.name)
  assert.equal(d.version.parent,'first')
  assert.equal(d.version.number,'V02')
  assert.equal(d.version.deliveryRoot,'first')
  assert.equal(d.prompt,readFileSync(plan.prompt,'utf8'))
  reply('服务繁忙')
  assert.equal((await desk.tick('poll')).status,'failed')
  assert.equal(desk.state().active,null)
  assert.equal(sends.length,2)
  await assert.rejects(desk.recover('first'))
  assert.equal(sends.length,2)
})
test('只读续查不会补发，继续制作先核查旧会话，多个并发请求最多启一个新版',async t=>{
  const {desk,plan,sends,reply,root}=setup(t)
  await desk.send('first',{...plan,delivery:false})
  reply('服务繁忙')
  assert.equal((await desk.resume('first')).status,'failed')
  assert.equal((await desk.resume('first')).status,'failed')
  assert.equal(detail(root,'first').canRecover,true)
  const chat=await desk.session('first')
  assert.equal(chat.matched,true)
  assert.match(chat.messages.at(-1).text,/服务繁忙/)
  assert.deepEqual(sends,['0'])
  const outcomes=await Promise.allSettled([desk.recover('first'),desk.recover('first')])
  assert.equal(outcomes.filter(x=>x.status==='fulfilled').length,1)
  assert.deepEqual(sends,['0','1'])
  assert.equal(detail(root,'first').canRecover,false)
  await assert.rejects(desk.session('first'),/任务|跟踪/)
})
test('结果不明、普通失败和附加消息都不能触发跨号重发',async t=>{
  const {desk,plan,sends,reply,sessions}=setup(t)
  for(const [i,why] of ['结果未知','明确失败','服务繁忙'].entries()){
    await desk.send('job'+i,plan);reply(why)
    if(i===2)sessions.at(-1).push({role:'user',seq:3,text:'其他消息',files:[]})
    await desk.tick('poll')
    assert.equal(desk.state().active,null)
    await assert.rejects(desk.recover('job'+i))
  }
  assert.equal(sends.length,3)
})
test('明确耗尽只用未试账号；手工选定不自动切换',async t=>{
  const {desk,plan,reply,sends}=setup(t,2)
  await desk.send('first',plan)
  reply('额度用尽');await desk.tick('poll');await desk.tick('poll')
  assert.deepEqual(sends,['0','1'])
  reply('额度用尽');await desk.tick('poll');await desk.tick('poll')
  assert.equal(desk.state().active,null)
  assert.equal(sends.length,2)
  await desk.send('locked',{...plan,alias:'演示0'})
  reply('额度用尽');await desk.tick('poll')
  assert.equal(desk.state().active,null)
  assert.equal(sends.length,3)
  assert.equal(sends.at(-1),'0')
})

test('账号在开制作会话前失效时自动另选，同一版只发一次',async t=>{
  const {desk,driver,plan,sends,trail,root}=setup(t)
  const previous=driver.fleet.protocolSessions
  driver.expire=async id=>trail.push('expire '+id)
  driver.fleet.protocolSessions=async id=>{
    if(id==='0')throw Object.assign(Error('login'),{code:'AUTH_EXPIRED'})
    return previous(id)
  }
  const r=await desk.send('rotated',plan)
  assert.equal(r.name,'rotated')
  assert.equal(detail(root,r.name).project.versions.length,1)
  assert.deepEqual(sends,['1'])
  assert.deepEqual(trail,['0','expire 0','1'])
})
test('提交后断线保留原号，查会话不能打断重连',async t=>{
  const {desk,driver,plan,sends}=setup(t)
  driver.fleet.sendProtocolChat=async id=>{
    sends.push(id)
    throw Object.assign(Error('broken'),{code:'NETWORK_ERROR'})
  }
  await desk.send('uncertain',plan)
  assert.equal(desk.state().phase,'retrying')
  await assert.rejects(desk.session('uncertain'),/重连/)
  assert.equal(desk.state().phase,'retrying')
  assert.deepEqual(sends,['0'])
})


test('核查繁忙、换号预热和创建会话时暂停，旧版保留且不再发送',async t=>{
  for (const phase of ['history','warm','session']) {
    const {desk,plan,driver,root,sends,reply}=setup(t)
    await desk.send('old',plan)
    reply('服务繁忙')
    await desk.tick('poll')
    const reached=Promise.withResolvers(),wait=Promise.withResolvers()
    const target=phase==='warm'?driver:driver.fleet
    const key=phase==='warm'?'warm':phase==='session'?'protocolSessions':'protocolChatHistory'
    const before=target[key]
    target[key]=async(...args)=>{reached.resolve();await wait.promise;return before(...args)}
    const check=desk.tick('poll')
    await Promise.race([reached.promise,check])
    const pause=desk.pause('old')
    wait.resolve()
    const [,result]=await Promise.all([check,pause])
    assert.equal(result.status,'paused')
    assert.deepEqual(sends,['0'],phase)
    assert.equal(desk.state().active,null)
    assert.equal(detail(root,'old').project.versions.length,1)
    assert.equal(jobs(root)[0].status,'paused')
  }
})
test('核查进度不计故障，原版服务繁忙只计一次',async t=>{
  const {desk,root,reply,plan}=setup(t)
  const {diagnostics}=await import('../server/import.mjs')
  await desk.send('first',plan)
  reply('服务繁忙')
  await desk.tick('poll')
  assert.equal(diagnostics(root)[0].generate,0)
  await desk.tick('poll')
  assert.equal(diagnostics(root).find(g=>g.alias==='演示0').generate,1)
})
test('回执无法落盘不占用作品版本，修复目录后可用原任务名重试',async t=>{
  const {desk,root,plan,driver,sends}=setup(t)
  const {mkdirSync,rmdirSync}=await import('node:fs')
  const conflict=join(root,'original','receipt.json')
  const start=driver.fleet.protocol.ensureGroupSession
  driver.fleet.protocol.ensureGroupSession=async(...args)=>{mkdirSync(conflict,{recursive:true});return start(...args)}
  await assert.rejects(desk.send('original',plan),/回执/)
  assert.deepEqual(sends,[])
  rmdirSync(conflict)
  assert.throws(()=>detail(root,'original'),/不存在/)
  driver.fleet.protocol.ensureGroupSession=start
  await desk.send('original',plan)
  assert.equal(sends.length,1)
  assert.equal(detail(root,'original').version.number,'V01')
})
