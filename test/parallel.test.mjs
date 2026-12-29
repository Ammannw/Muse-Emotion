import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempDisposableSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as turn } from 'node:timers/promises'
import { Desk } from '../server/desk.mjs'
import { AccountBridges } from '../server/connection/bridges.mjs'
import { QuotaBook } from '../server/quota/index.mjs'
import { accountKey, check } from '../server/video.mjs'
import { receipt } from '../server/runs.mjs'
import { catalog } from '../server/projects.mjs'

const accounts = [{id:'a',alias:'甲'},{id:'b',alias:'乙'}]
const timeout = () => Object.assign(Error('模拟连接中断'),{code:'TIMEOUT'})
const read = path => JSON.parse(readFileSync(path,'utf8'))

// 故意给两账号使用同名、同路径、同大小的附件，仅内容不同。
// 附加标准 MP4 free box，保留真实解码能力并为每个输出标记不同字节。
function result(sample,name,round) {
  const box = Buffer.from('0000free'+name)
  box.writeUInt32BE(box.length)
  const output = Buffer.concat([sample,box])
  const script = Buffer.from('scenario '+name)
  const files = [
    {name:'clip.mp4',mime:'video/mp4',path:'workspace/'+round+'/clip.mp4',byteLen:output.length},
    {name:'submitted_prompt.txt',mime:'text/plain',path:'workspace/'+round+'/submitted_prompt.txt',byteLen:script.length}
  ]
  return {output,script,files}
}

function simulator() {
  const lanes = new Map(accounts.map(({id})=>[id,{sessions:new Map(),reads:0}]))
  let open=0, closed=0, overlap=0, peak=0
  const bridges = new AccountBridges(()=>{
    let owner
    open++
    return {
      async closeAll() { await turn(); closed++ },
      async call(endpoint,method,{accountId:id,body}) {
        owner ??= id
        assert.equal(owner,id)
        peak=Math.max(peak,++overlap)
        await turn()
        overlap--
        const lane=lanes.get(id)
        const job=lane.current
        switch(method) {
          case 'vm.health': return {ok:true}
          case 'quota.read': return {planType:'FREE',usedPercent:++lane.reads+(id==='a'?0:30),extraBalance:0}
          case 'list': return {sessions:Array.from(lane.sessions.keys(),sessionId=>({sessionId}))}
          case 'new':
            assert.equal(body,job.name)
            lane.sessions.set(job.name,job)
            return job.name
          case 'send':
            job.sends++
            assert.equal(body.sessionId,job.name)
            job.events.push({role:'user',seq:1,text:body.text,files:[]})
            if (job.loseAck) throw timeout()
            return {sent:true,sessionId:job.name}
          case 'history': {
            const {events}=lane.sessions.get(body)
            if(job.dropHistory){job.dropHistory=false;throw timeout()}
            return {events,sessionId:job.wrongSession||body,maxSeq:events.length}
          }
          case 'media': {
            const index=job.files.findIndex(f=>f.path===body)
            assert.notEqual(index,-1)
            if(job.dropMedia){job.dropMedia=false;throw timeout()}
            return {buffer:index===0?job.output:job.script}
          }
          default: throw Error('意外的模拟请求 '+method)
        }
      }
    }
  },true)
  const call=(accountId,method,body)=>bridges.call('',method,{accountId,body})
  const driver={
    accounts:()=>accounts,
    warm(id){bridges.select(id);return call(id,'vm.health')},
    ping:id=>call(id,'vm.health'),quota:id=>call(id,'quota.read'),
    drop:id=>bridges.closeAccount(id),close:()=>bridges.closeAll(),
    fleet:{
      protocolSessions:id=>call(id,'list'),
      protocol:{ensureGroupSession:(id,title)=>call(id,'new',title)},
      protocolChatHistory:(id,sid)=>call(id,'history',sid),
      sendProtocolChat:(id,body)=>call(id,'send',body),
      protocolMedia:(id,path)=>call(id,'media',path)
    }
  }
  return {driver,bridges,lanes,stats:()=>({open,closed,peak})}
}

test('双账号共池十轮交错回片，断线不重发，错会话和错附件不落片，空闲独立回收',async t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'muse-parallel-'))
  const root=join(tmp.path,'runs'), settings=join(tmp.path,'settings')
  const book=new QuotaBook(settings)
  const {driver,bridges,lanes,stats}=simulator()
  const desks=accounts.map(()=>new Desk(driver,root,{book,retry:30000}))
  t.after(async()=>{await Promise.all(desks.map(d=>d.close()));tmp.remove()})
  const path=join(tmp.path,'sample.mp4')
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=size=32x32:rate=5:duration=0.4',
    '-c:v','libx264',path],{windowsHide:true})
  const sample=readFileSync(path)
  const markers=new Set()
  for(let round=1;round<=10;round++) {
    const first=round%2, last=1-first
    const pair=accounts.map(({id,alias},i)=>{
      const name=id+'-'+round
      const prompt=join(tmp.path,name+'.txt')
      writeFileSync(prompt,name)
      const dir=join(root,name)
      const job={id,alias,name,dir,desk:desks[i],sends:0,events:[],loseAck:round===1&&i===last,
        ...result(sample,name,round),plan:{alias,prompt,title:name,inputs:[]}}
      lanes.get(id).current=job
      return job
    })
    const fast=pair[first], slow=pair[last]
    const deliver=job=>job.events.push({role:'assistant',seq:job.events.length+1,files:job.files})
    await Promise.all(pair.map(j=>j.desk.send(j.name,j.plan)))
    for (const j of pair) {
      const r=receipt(j.dir)
      assert.equal(r.accountKey,accountKey(j.id))
      assert.equal(r.sessionId,j.name)
      assert.ok(j.events[0].text.includes(r.marker))
      markers.add(r.marker)
    }
    if(round===1)assert.equal(slow.desk.state().phase,'retrying')
    if(round===10)
      await assert.rejects(check(driver.fleet,fast.id,receipt(slow.dir),slow.dir),/当前账号与发包回执不符/)
    if(round===2)slow.dropHistory=true
    await Promise.all(desks.map(d=>d.tick('poll')))
    if(round===2) {
      assert.equal(slow.desk.state().phase,'retrying')
      assert.equal(fast.desk.state().phase,'ready')
      await slow.desk.tick('retry')
    }
    assert.equal(bridges.slots.size,2)
    deliver(fast)
    if(round===3){deliver(slow);slow.dropMedia=true}
    if(round===4)slow.wrongSession=fast.name
    if(round===5)slow.events[0].files.push({name:'unexpected.png',byteLen:12})
    if(round===6)slow.events.push({role:'assistant',seq:2,text:'503 outcome_unknown',files:[]})
    const [early,waiting]=await Promise.all([fast.desk.tick('poll'),slow.desk.tick('poll')])
    assert.equal(early.status,'downloaded')
    assert.equal(waiting.status,round===4||round===5?'review':round===6?'unknown':'received')
    assert.equal(existsSync(join(slow.dir,'original.mp4')),false)
    if(round===3)assert.equal(slow.desk.state().phase,'retrying')
    if(round===4)delete slow.wrongSession
    if(round===5)slow.events[0].files.length=0
    if(round===7) {
      for(const desk of desks)desk.idleAt=Date.now()-1
      await Promise.all(desks.map(d=>d.tick()))
      assert.deepEqual([...bridges.slots.keys()],[slow.id])
      assert.equal(slow.desk.state().active,slow.name)
    }
    if(round===8)await assert.rejects(slow.desk.send('busy',slow.plan),/跟踪/)
    if(round===9)await slow.desk.pause(slow.name)
    if(round!==3)deliver(slow)
    const late=slow.desk.state().active?await slow.desk.tick('poll'):await slow.desk.resume(slow.name)
    assert.equal(late.status,'downloaded')
    for (const j of pair) {
      assert.equal(lanes.get(j.id).reads,2*round)
      assert.deepEqual(readFileSync(join(j.dir,'original.mp4')),j.output)
      assert.deepEqual(readFileSync(join(j.dir,'submitted_prompt.txt')),j.script)
      assert.equal(read(join(j.dir,'media-info.json')).frames,2)
      assert.equal(read(join(j.dir,'watch.json')).status,'downloaded')
      await assert.rejects(j.desk.send(j.name,j.plan),/回执/)
      assert.equal(j.sends,1)
    }
  }
  assert.equal(markers.size,20)
  assert.equal(catalog(root).length,20)
  const saved=new QuotaBook(settings)
  assert.deepEqual(accounts.map(a=>saved.get(a.id).usedPercent),[20,50])
  for (const desk of desks)desk.idleAt=Date.now()-1
  await Promise.all(desks.map(d=>d.tick()))
  assert.equal(bridges.slots.size,0)
  assert.equal(stats().peak,2)
  assert.equal(stats().closed,stats().open)
})
