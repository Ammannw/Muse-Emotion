import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempDisposableSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {Desk} from '../server/desk.mjs'
import {accountKey} from '../server/video.mjs'

function rig(t) {
  const files=mkdtempDisposableSync(join(tmpdir(),'muse-usage-'))
  const root=join(files.path,'runs')
  const prompt=join(files.path,'prompt.txt')
  writeFileSync(prompt,'sample')
  const log=[], events=[]
  const quota={a:10,b:1}
  const driver={
    accounts:()=>[{id:'a',alias:'甲'},{id:'b',alias:'乙'}],
    async warm(id){log.push('warm '+id)}, async ping(){}, async close(){}, async drop(id){log.push('drop '+id)},
    async quota(id){log.push('quota '+id);return {planType:'FREE',usedPercent:quota[id],extraBalance:0}},
    fleet:{
      protocolSessions:async()=>({sessions:[]}),
      protocol:{ensureGroupSession:async()=> 'session'},
      protocolChatHistory:async(id,sessionId)=>({events,sessionId,maxSeq:events.length}),
      async sendProtocolChat(id,input){
        log.push('send '+id)
        events.push({role:'user',seq:1,text:input.text,files:[]})
        return {sent:true}
      }
    }
  }
  const desk=new Desk(driver,root)
  t.after(async()=>{await desk.close();files.remove()})
  return {desk,driver,root,quota,log,events,plan:{prompt,inputs:[]}}
}

test('确认后别名被其他账号接管时，制作和首轮讨论都在联网前停止',async t=>{
  const {desk,driver,log,plan}=rig(t)
  const account={alias:'甲',accountKey:accountKey('a')}
  driver.accounts=()=>[{id:'x',alias:'甲'},{id:'a',alias:'丙'}]
  await assert.rejects(desk.send('changed',{...plan,...account}),/已更名或替换/)
  await assert.rejects(desk.discuss({...account,action:'send',step:0},async()=>{log.push('send')}),/已更名或替换/)
  assert.deepEqual(log,[])
})
test('连接成功查一次，账号列表、心跳、等待和续查不轮询额度，使用前后各读一次',async t=>{
  const {desk,events,log,plan}=rig(t)
  await desk.connect('甲')
  await desk.tick('ping')
  assert.deepEqual(log,['warm a','quota a'])
  await desk.send('one',plan)
  desk.state()
  await desk.tick('poll')
  await desk.pause('one')
  await desk.resume('one')
  assert.deepEqual(log,['warm a','quota a','quota a','send a'])
  events.push({role:'assistant',seq:2,text:'503 outcome_unknown',files:[]})
  await desk.tick('poll')
  await desk.resume('one')
  assert.deepEqual(log,['warm a','quota a','quota a','send a','quota a'])
  assert.equal(desk.state().accountInfo[0].quota.remainingPercent,90)
})
test('切号读取新号，重复连接与心跳只用缓存，预热读取一次',async t=>{
  const {desk,log,quota}=rig(t)
  await desk.connect('甲')
  await desk.connect('甲')
  quota.b=30
  const state=await desk.connect('乙')
  assert.deepEqual(state.accountInfo.map(a=>a.quota.remainingPercent),[90,70])
  await desk.tick('ping')
  await desk.disconnect()
  await desk.configure({autoWarm:true})
  await desk.start()
  assert.deepEqual(log,['warm a','quota a','drop a','warm b','quota b','drop b','warm a','quota a'])
})
test('讨论首发、待查和回复分别计量，换轮按原账号，策略重开仍在',async t=>{
  const {desk,log,driver,root}=rig(t)
  const selected={action:'send',name:'draft',step:0,alias:'乙'}
  await desk.discuss(selected,async()=>({status:'pending'}))
  const next={...selected,action:'check',accountKey:accountKey('b')}
  await desk.discuss(next,async()=>({status:'pending'}))
  await desk.discuss(next,async()=>({status:'replied'}))
  assert.deepEqual(log,['warm b','quota b','quota b'])
  await desk.configure({strategy:'sequence',idleMinutes:5,autoWarm:true})
  const again=new Desk(driver,root)
  assert.equal(again.state().policy.strategy,'sequence')
  await again.start()
  assert.equal(again.state().alias,'乙')
  await again.close()
})
test('已明确耗尽的账号自动让位，指定账号不换号，查询任务不能被空闲回收',async t=>{
  const {desk,quota,log,plan}=rig(t)
  quota.a=100
  await assert.rejects(desk.send('pin',{...plan,alias:'甲'}),/额度/)
  await desk.send('auto',plan)
  assert.deepEqual(log.filter(x=>x.startsWith('send')),['send b'])
  desk.idleAt=Date.now()-1
  await desk.tick()
  assert.equal(desk.state().active,'auto')
  await desk.pause('auto')
  desk.idleAt=Date.now()-1
  await desk.tick('ping')
  assert.equal(desk.state().alias,null)
})
test('切换账号前重排刚核实的余量，防止取过期缓存的第一名',async t=>{
  const {desk,quota,plan,log}=rig(t)
  await desk.discuss({action:'send',alias:'乙'},async()=>({status:'replied'}))
  await desk.discuss({action:'send',alias:'甲'},async()=>({status:'replied'}))
  quota.b=90
  await desk.send('auto',plan)
  assert.deepEqual(log.filter(x=>x.startsWith('send')),['send a'])
})

test('已提交但附件不符的终态也更新一次，续查不重复更新',async t=>{
  const {desk,plan,log,events}=rig(t)
  await desk.send('review',plan)
  events[0].files.push({name:'wrong.mp4',byteLen:2})
  const first=await desk.tick('poll')
  assert.equal(first.status,'review')
  assert.match(first.message,/附件/)
  assert.equal(log.filter(x=>x==='quota a').length,2)
  await desk.resume('review')
  assert.equal(log.filter(x=>x==='quota a').length,2)
})

test('仅免费制作在实际上传与新会话前核对本次基础套餐，不接受回退、额外余额或推算值',async t=>{
  const {desk,driver,log,plan}=rig(t)
  const fixed={...plan,alias:'甲',freeOnly:true}
  let uploads=0,sessions=0
  driver.fleet.protocolSessions=async()=>{sessions++;return {sessions:[]}}
  driver.fleet.uploads={async saveBuffer(){uploads++;return {id:'test'}}}
  fixed.inputs=[{path:plan.prompt,mime:'image/png',name:'reference.png'}]
  await desk.connect('甲')
  for(const result of [
    {planType:'FREE',usedPercent:100,extraBalance:10000},
    {planType:'FREE',usedPercent:15,resetAt:Date.now()-10},
    {planType:'FREE',extraBalance:10000},
    {planType:'PRO',usedPercent:0}, {usedPercent:10},null
  ]){
    driver.quota=async()=>result
    await assert.rejects(desk.send('free-guard',fixed),/免费/)
  }
  delete driver.quota
  await assert.rejects(desk.send('free-guard',fixed),/免费/)
  assert.equal(uploads,0)
  assert.equal(sessions,0)
  assert.ok(!log.includes('send a'))
  driver.quota=async()=>({planType:'FREE',usedPercent:22})
  await desk.send('free-guard',fixed)
  assert.equal(uploads,1)
  assert.equal(sessions,1)
  assert.equal(log.filter(x=>x==='send a').length,1)
})

test('仅免费自动制作跳过免费余量为零的账号，显式查额不切换长连接',async t=>{
  const {desk,driver,log,plan}=rig(t)
  await desk.connect('甲')
  driver.quota=async id=>({planType:'FREE',usedPercent:id==='a'?100:5,extraBalance:25})
  const check=await desk.checkQuota('乙')
  assert.equal(check.quota.remainingPercent,95)
  assert.equal(desk.state().alias,'甲')
  assert.deepEqual(log,['warm a','quota a'])
  await desk.send('free-auto',{...plan,freeOnly:true})
  assert.deepEqual(log.filter(x=>x.startsWith('send')),['send b'])
})
