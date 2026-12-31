import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as turn } from 'node:timers/promises'
import { ProductionPool } from '../server/production-pool.mjs'
import { accountKey } from '../server/video.mjs'

function driver() {
  const accounts=[{id:'a',alias:'甲'},{id:'b',alias:'乙'},{id:'c',alias:'丙'}]
  const sessions=new Map(accounts.map(({id})=>[id,new Map()]))
  const connected=new Set()
  const fleet={
    uploads:{saveBuffer:async(name,mime,bytes)=>({id:name})},
    protocolSessions:async id=>({sessions:[...sessions.get(id).keys()].map(sessionId=>({sessionId}))}),
    protocol:{
      ensureGroupSession:async(id,title)=>{const sessionId=title+'-'+Date.now()+'-'+Math.random();sessions.get(id).set(sessionId,[]);return sessionId},
    },
    protocolChatHistory:async(id,sessionId)=>({sessionId,events:sessions.get(id).get(sessionId),maxSeq:sessions.get(id).get(sessionId).length}),
    sendProtocolChat:async(id,{sessionId,text})=>{
      const events=sessions.get(id).get(sessionId)
      events.push({role:'user',seq:1,text,files:[]})
      return {sent:true,sessionId}
    },
  }
  return {
    accounts:()=>accounts,
    accountInfo:()=>accounts.map(({alias})=>({alias,proxyMode:'inherit'})),
    defaultProxy:()=>({}),
    warm:async id=>{connected.add(id)},
    drop:async id=>{connected.delete(id)},
    ping:async()=>{},
    quota:async()=>undefined,
    close:async()=>{connected.clear()},
    fleet,
    connected,
  }
}

test('任务池按并行上限分配不同账号，暂停后可续查并释放槽位', async t => {
  const temp=mkdtempDisposableSync(join(tmpdir(),'muse-pool-'))
  const root=temp.path
  const d=driver()
  const pool=new ProductionPool(d,root,{heartbeat:60_000,poll:60_000,retry:60_000})
  t.after(async()=>{await pool.close();temp.remove()})
  await pool.configure({maxParallel:2})
  const prompt=join(root,'prompt.txt')
  writeFileSync(prompt,'test')
  const plan=(alias='')=>({alias,title:'test',prompt,inputs:[]})
  await Promise.all([pool.send('one',plan()),pool.send('two',plan())])
  assert.deepEqual(pool.state().activeTasks.sort(),['one','two'])
  assert.deepEqual(pool.state().accountInfo.filter(a=>a.busy).map(a=>a.alias).sort(),pool.state().tasks.map(t=>t.alias).sort())
  const selected=pool.activeEntries().map(([,desk])=>desk.selected.id)
  assert.equal(new Set(selected).size,2)
  await assert.rejects(pool.send('three',plan()),/最大并行制作数/)
  await pool.pause('one')
  assert.deepEqual(pool.state().activeTasks,['two'])
  await pool.resume('one',true)
  assert.deepEqual(pool.state().activeTasks.sort(),['one','two'])
  assert.equal(d.connected.size,2)
  assert.equal(accountKey(selected[0]).length,64)
  await pool.pause('one')
  await pool.pause('two')
  await assert.rejects(Promise.all([pool.send('fixed-1',plan('甲')),pool.send('fixed-2',plan('甲'))]),/另一条任务/)
  await turn()
})

test('暂停后立即归还账号，恢复仍受并行数和原账号互斥约束',async t=>{
  const temp=mkdtempDisposableSync(join(tmpdir(),'muse-pool-'))
  const pool=new ProductionPool(driver(),temp.path)
  t.after(async()=>{await pool.close();temp.remove()})
  const prompt=join(temp.path,'prompt.txt')
  writeFileSync(prompt,'test')
  const plan=alias=>({alias,title:'test',prompt,inputs:[]})
  await pool.send('first',plan('甲'))
  await pool.pause('first')
  await pool.send('second',plan('甲'))
  await assert.rejects(pool.resume('first',true),/最大并行/)
  await pool.configure({maxParallel:2})
  await assert.rejects(pool.resume('first',true),/另一条任务/)
  await pool.send('third',plan('乙'))
  assert.deepEqual(pool.state().activeTasks.sort(),['second','third'])
  await pool.pause('second')
  await pool.pause('third')
  await pool.configure({maxParallel:1})
  const both=await Promise.allSettled([pool.resume('first',true),pool.resume('third',true)])
  assert.equal(both.filter(x=>x.status==='fulfilled').length,1)
  assert.equal(pool.state().activeTasks.length,1)
})

test('制作中可用另一个账号讨论草稿，既不打断原任务也不借用占用的账号',async t=>{
  const temp=mkdtempDisposableSync(join(tmpdir(),'muse-discuss-'))
  const d=driver(),pool=new ProductionPool(d,temp.path)
  t.after(async()=>{await pool.close();temp.remove()})
  const prompt=join(temp.path,'prompt.txt')
  writeFileSync(prompt,'test')
  await pool.configure({maxParallel:2})
  await pool.send('first',{alias:'甲',title:'test',prompt,inputs:[]})
  const discuss=alias=>pool.discuss({alias,action:'send',step:0},async(_,a)=>({status:'replied',alias:a.alias}))
  await assert.rejects(discuss('甲'),/另一条任务/)
  assert.equal((await discuss('乙')).alias,'乙')
  assert.deepEqual(pool.state().activeTasks,['first'])
  assert.deepEqual([...d.connected],['a'])
})

test('制作满额仍可用空闲账号讨论，禁止争用含讨论在内的在用账号',async t=>{
  const temp=mkdtempDisposableSync(join(tmpdir(),'me-full-discuss-'))
  const d=driver(),pool=new ProductionPool(d,temp.path)
  t.after(async()=>{await pool.close();temp.remove()})
  const prompt=join(temp.path,'prompt.txt')
  writeFileSync(prompt,'test')
  const send=(name,alias)=>pool.send(name,{alias,title:name,prompt,inputs:[]})
  const discuss=(alias,fn=async(_,a)=>a.alias)=>pool.discuss({alias,action:'send',step:0},fn)
  await send('first','甲')
  assert.equal(await discuss('乙'),'乙')
  await assert.rejects(send('blocked','乙'),/最大并行/)
  await pool.configure({maxParallel:2})
  await send('second','乙')
  await assert.rejects(discuss('乙'),/另一条任务/)
  const done=Promise.withResolvers(),started=Promise.withResolvers()
  const held=discuss('丙',async()=>{started.resolve();await done.promise;return '丙'})
  try{
    await Promise.race([started.promise,held])
    await assert.rejects(discuss('丙'),/另一条任务/)
    assert.deepEqual(pool.state().activeTasks,['first','second'])
  }finally{done.resolve();await held}
  assert.equal(await discuss('丙'),'丙')
  assert.deepEqual([...d.connected],['a','b'])
})
