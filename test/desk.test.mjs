import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempDisposableSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Desk } from '../server/desk.mjs'
import { jobs } from '../server/runs.mjs'

function setup(t) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'muse-desk-'))
  const prompt = join(dir.path, 'prompt.txt')
  writeFileSync(prompt, '测试视频')
  const log = [], events = []
  let open
  const driver = {
    accounts: () => [{ id: 'a', alias: '甲' }, { id: 'b', alias: '乙' }],
    async warm(id) { assert.equal(open, undefined); log.push('warm ' + id); open = id },
    async drop(id) { log.push('drop ' + id); open = undefined },
    async ping(id) { assert.equal(open, id); log.push('ping ' + id) },
    async close() { log.push('closed') },
    fleet: {
      protocolSessions: async () => ({ sessions: [] }),
      protocol: { ensureGroupSession: async () => 'fresh' },
      async protocolChatHistory(id, sid) {
        assert.equal(id, open)
        return { events, sessionId: sid, maxSeq: events.length }
      },
      async sendProtocolChat(id, input) {
        log.push('send ' + id)
        events.push({ role: 'user', files: [], seq: 1, text: input.text })
        return { sent: true, sessionId: 'fresh' }
      },
      async protocolMedia() { return { buffer: Buffer.from('0000ftypdata') } }
    }
  }
  const desk = new Desk(driver, dir.path)
  t.after(async () => { await desk.close(); dir.remove() })
  return { driver, desk, log, events, plan: { prompt, inputs: [], alias: '甲' }, root: dir.path }
}

test('并发预热合并，切号前释放旧连接，心跳复用同一号', async t => {
  const { desk, log } = setup(t)
  await Promise.all([desk.connect('甲'), desk.connect('甲')])
  await desk.tick('ping')
  await desk.connect('乙')
  assert.deepEqual(log, ['warm a', 'ping a', 'drop a', 'warm b'])
  await desk.disconnect()
  assert.equal(desk.state().phase, 'idle')
})

test('跟踪时可添加账号，等待登录不阻塞原号收片，关闭时取消未完成的登录',async t=>{
  const {desk,driver,events,plan,log}=setup(t)
  const waiting=Promise.withResolvers()
  driver.manage=async input=>{
    assert.equal(input.action,'add')
    waiting.resolve()
    return new Promise((_,reject)=>input.signal.addEventListener('abort',()=>reject(Error('已取消登录'))))
  }
  await desk.send('job',plan)
  const adding=desk.manage({action:'add',alias:'新账号'})
  await Promise.race([waiting.promise,adding])
  await desk.tick('ping')
  events.push({ role:'assistant',seq:2,files:[],text:'503 outcome_unknown' })
  assert.equal((await desk.tick('poll')).status,'unknown')
  assert.equal(desk.state().alias,'甲')
  await assert.rejects(desk.manage({action:'remove',alias:'甲'}),/断开/)
  const cancellation=assert.rejects(adding,/取消登录/)
  await desk.close()
  await cancellation
  assert.deepEqual(log,['warm a','send a','ping a','closed'])
})

test('正在等待原会话回查时，添加新账号仍能立即打开登录窗口',async t=>{
  const {desk,driver,plan}=setup(t)
  await desk.send('active',plan)
  const waiting=Promise.withResolvers(),finish=Promise.withResolvers()
  const history=driver.fleet.protocolChatHistory
  driver.fleet.protocolChatHistory=async(...args)=>{
    waiting.resolve()
    await finish.promise
    return history(...args)
  }
  let opened=false
  const accounts=driver.accounts()
  driver.accounts=()=>accounts
  driver.manage=async({alias})=>{opened=true;accounts.push({id:'c',alias});return {alias}}
  const poll=desk.tick('poll')
  await waiting.promise
  const addition=desk.manage({action:'add',alias:'丙'})
  try {
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal(opened,true)
  } finally {finish.resolve();await Promise.all([poll,addition])}
})

test('建会话失败不会占用待发送的作品版本或制作编号', async t=>{
  const { desk,driver,root,plan,log }=setup(t)
  const original=driver.fleet.protocol.ensureGroupSession
  driver.fleet.protocol.ensureGroupSession=async()=>{throw Object.assign(Error(),{code:'TIMEOUT'})}
  await assert.rejects(desk.send('first',plan))
  assert.equal(jobs(root).length,0)
  driver.fleet.protocol.ensureGroupSession=original
  await desk.send('first',plan)
  assert.equal(log.filter(item=>item.startsWith('send')).length,1)
})

test('甲跟踪中，乙重登等待不阻塞回查，掉线重连仍保护原号，乙的回执不能提前接管',async t=>{
  const {desk,driver,events,log,plan}=setup(t)
  const waiting=Promise.withResolvers(),finish=Promise.withResolvers()
  driver.manage=async({alias})=>{waiting.resolve();await finish.promise;return {alias}}
  await desk.send('previous',{...plan,alias:'乙'})
  await desk.pause('previous')
  events.length=0
  await desk.send('active',plan)
  const pending=desk.manage({action:'login',alias:'乙'})
  try {
    await Promise.race([waiting.promise,pending])
    assert.equal((await desk.tick('poll')).status,'received')
    driver.ping=async()=>{throw Object.assign(Error('timeout'),{code:'TIMEOUT'})}
    await desk.tick('ping')
    assert.equal(desk.state().phase,'retrying')
    await assert.rejects(desk.manage({action:'login',alias:'甲'}),/断开|跟踪/)
    await desk.tick('retry')
    assert.equal(desk.state().active,'active')
    events.push({role:'assistant',seq:2,files:[],text:'503 outcome_unknown'})
    assert.equal((await desk.tick('poll')).status,'unknown')
    await assert.rejects(desk.resume('previous'),/登录/)
    assert.equal(desk.state().active,null)
    assert.equal(desk.state().alias,'甲')
    assert.deepEqual(log,['warm b','send b','drop b','warm a','send a','drop a','warm a'])
  } finally {finish.resolve()}
  await pending
})

test('发包中和查询中都不能切号或插入第二条，掉线后只读原会话取片', async t => {
  const { desk, driver, events, log, plan, root } = setup(t)
  const task = desk.send('test', plan)
  await assert.rejects(desk.send('second', plan))
  await task
  await assert.rejects(desk.connect('乙'))
  await assert.rejects(desk.disconnect())
  driver.ping = async () => { throw Object.assign(Error('private'), { code: 'TIMEOUT' }) }
  await desk.tick('ping')
  assert.equal(desk.state().phase, 'retrying')
  await desk.tick('retry')
  events.push({ role: 'assistant', files: [{ name: 'ok.mp4', path: 'ok' }], seq: 2 })
  await desk.tick('poll')
  assert.equal(desk.state().active, null)
  assert.ok(existsSync(join(root, 'test', 'original.mp4')))
  assert.deepEqual(log, ['warm a', 'send a', 'drop a', 'warm a'])
  await assert.rejects(desk.send('test', plan), /回执/)
})

test('发出后响应丢失不重投，结果未知保留回执，可暂停、续查且不改号', async t => {
  const { desk, driver, log, events, plan } = setup(t)
  const send = driver.fleet.sendProtocolChat
  driver.fleet.sendProtocolChat = async (...args) => { await send(...args); throw Error('送达不明') }
  await desk.send('test', plan)
  await desk.pause('test')
  await desk.connect('乙')
  events.push({ role: 'assistant', files: [], seq: 2, text: '503 outcome_unknown' })
  assert.equal((await desk.resume('test')).status, 'unknown')
  assert.equal(desk.state().active, null)
  assert.equal(log.filter(s => s.startsWith('send')).length, 1)
  assert.equal(desk.state().alias, '甲')
})

test('自动模式仅在提交前换号，指定账号不静默回退', async t => {
  const { desk, driver, log, plan } = setup(t)
  const warm = driver.warm
  driver.warm = async id => {
    if (id === 'a') throw Object.assign(Error('无效登录'), { code: 'AUTH_EXPIRED' })
    return warm(id)
  }
  await assert.rejects(desk.send('pinned', plan))
  assert.deepEqual(log, [])
  await desk.send('auto', { ...plan, alias: '' })
  assert.deepEqual(log, ['warm b', 'send b'])
})

test('首次连接失败自动恢复，连续回查失败时健康心跳不能重置退避', async t => {
  const { driver, desk, plan } = setup(t)
  const warm = driver.warm
  const fail = async () => { throw Object.assign(Error('网络'), { code: 'NETWORK_ERROR' }) }
  driver.warm = fail
  assert.equal((await desk.connect('甲')).phase, 'retrying')
  driver.warm = warm
  await desk.tick('retry')
  await desk.send('job', plan)
  await desk.pause('job')
  await desk.disconnect()
  driver.warm = fail
  assert.equal((await desk.resume('job')).status, 'unconfirmed')
  driver.warm = warm
  driver.fleet.protocolChatHistory = fail
  await desk.tick('retry')
  await desk.tick('retry')
  assert.ok(desk.state().retryAt - Date.now() > 3000)
  assert.equal(desk.state().active, 'job')
})

test('检测到原片不符时不把任务列表和 CLI 结果标为成功', async t => {
  const { desk, root, events, plan } = setup(t)
  await desk.send('job', plan)
  events.push({ role: 'assistant', files: [{ name: 'ok.mp4', path: 'ok' }], seq: 2 })
  writeFileSync(join(root, 'job', 'original.mp4'), 'other')
  assert.equal((await desk.resume('job')).status, 'review')
  assert.equal(jobs(root)[0].status, 'review')
})

test('传输时暂停保留断点，后台续查自动恢复，不重发或切号',async t=>{
  const {desk,root,driver,events,plan,log}=setup(t)
  const video=Buffer.from('0000ftypdemo')
  await desk.send('transfer',plan)
  events.push({role:'assistant',seq:2,files:[{name:'clip.mp4',path:'clip',byteLen:video.length}]})
  const started=Promise.withResolvers(),wake=Promise.withResolvers()
  const offsets=[]
  driver.fleet.videoRequest=async (id,method,{offset})=>{
    assert.equal(id,'a')
    if(method==='video.pull'){
      started.resolve()
      await wake.promise
      return {data:'',end:false}
    }
    offsets.push(offset)
    return {status:206,etag:'"stable"',range:'bytes '+offset+'-11/12',
      data:(offset?video.subarray(offset):video.subarray(0,8)).toString('base64'),end:!!offset}
  }
  const first=desk.tick('poll')
  await started.promise
  assert.deepEqual(desk.state().transfer,{bytes:8,total:12})
  const paused=desk.pause('transfer')
  wake.resolve()
  await first
  assert.equal((await paused).status,'paused')
  assert.equal(jobs(root)[0].hasVideo,false)
  await desk.resume('transfer',true)
  await desk.tick('poll')
  assert.deepEqual(offsets,[0,8])
  assert.equal(jobs(root)[0].status,'downloaded')
  assert.deepEqual(log.filter(s=>s.startsWith('send')),['send a'])
})

test('下载停滞和网络中断分别记录，重连仍跟踪同一原会话',async t=>{
  const {desk,driver,root,events,plan}=setup(t)
  await desk.send('stall',plan)
  events.push({role:'assistant',seq:2,files:[{name:'clip.mp4',path:'clip'}]})
  let code='DOWNLOAD_IDLE'
  driver.fleet.videoRequest=async()=>{throw Object.assign(Error('private'),{code})}
  await desk.tick('poll')
  assert.match(jobs(root)[0].message,/下载超时/)
  code='NETWORK_ERROR'
  await desk.tick('retry')
  assert.match(jobs(root)[0].message,/下载连接中断/)
  assert.equal(desk.state().active,'stall')
  assert.equal(desk.state().phase,'retrying')
})

test('会话回查超时保留底层错误码并给出阶段提示', async t => {
  const {desk,driver,root,plan}=setup(t)
  await desk.send('history-timeout',plan)
  driver.fleet.protocolChatHistory=async()=>{throw Object.assign(Error('private'),{code:'TIMEOUT'})}
  await desk.tick('poll')
  const row=jobs(root).find(item=>item.name==='history-timeout')
  assert.match(row.message,/会话回查超时/)
  const issues=readFileSync(join(root,'history-timeout','issues.jsonl'),'utf8')
  assert.equal(issues.trim().split('\n').length,1)
  assert.match(issues,/'stage':'check'|"stage":"check"/)
  assert.match(issues,/"code":"TIMEOUT"/)
  assert.match(issues,/"operation":"chat.history"/)
})

test('传输进程报错后从断点自动取完，原单只提交一次',async t=>{
  const {desk,driver,root,events,plan,log}=setup(t)
  await desk.send('auto-resume',plan)
  events.push({role:'assistant',seq:2,files:[{name:'v.mp4',path:'v',byteLen:12}]})
  const offsets=[]
  driver.fleet.videoRequest=async(id,method,{offset})=>{
    if(method==='video.pull')throw Object.assign(Error('lost'),{code:'BRIDGE_ERROR'})
    offsets.push(offset)
    return {status:206,range:'bytes '+offset+'-11/12',etag:'"same"',
      data:Buffer.from(offset?'demo':'0000ftyp').toString('base64'),end:offset===8}
  }
  await desk.tick('poll')
  assert.equal(desk.state().phase,'retrying')
  assert.equal(jobs(root)[0].hasVideo,false)
  await desk.tick('retry')
  assert.equal(jobs(root)[0].status,'downloaded')
  assert.deepEqual(offsets,[0,8])
  assert.deepEqual(log.filter(s=>s.startsWith('send')),['send a'])
})

test('自动模式遇到结果未知保留原号，明确报视频额度耗尽仅预热下一号', async t => {
  const { desk, plan, events, log } = setup(t)
  await desk.send('job', { ...plan, alias: '' })
  events.push({ role: 'assistant', seq: 2, files: [], text: '503 outcome_unknown' })
  const result = await desk.tick('poll')
  assert.equal(result.status, 'unknown')
  assert.match(result.message,/503/)
  assert.equal(desk.state().alias, '甲')
  assert.deepEqual(log, ['warm a', 'send a'])
  events.length = 0
  await desk.send('another', { ...plan, alias: '' })
  events.push({ role: 'assistant', seq: 2, files: [], text: '视频生成额度已用尽' })
  assert.equal((await desk.tick('poll')).status, 'exhausted')
  assert.deepEqual(log, ['warm a', 'send a', 'send a', 'drop a', 'warm b'])
  assert.equal(desk.state().active, null)
})

test('参数拒绝结束跟踪，保留原回执且不自动重投，迟到附件仍可续查',async t=>{
  const {desk,events,log,plan,root}=setup(t)
  await desk.send('rejected',{...plan,replyFormat:'status-line'})
  const text='制作失败，未产出 MP4。按制作单立即停止。\n1. **失败原因**：参数校验阶段被拒，未进入实际生成。工具按 24fps 折算为 89 帧，低于 96 帧下限。'
  events.push({role:'assistant',seq:2,files:[],text,isFinalReply:false})
  await desk.tick('poll')
  assert.equal(desk.state().active,'rejected')
  events[1].isFinalReply=true
  await desk.tick('poll')
  assert.equal(desk.state().active,null)
  const row=jobs(root)[0]
  assert.equal(row.status,'failed')
  assert.match(row.message,/校验.*本次工具.*96 帧.*勿原样重投/)
  assert.equal(row.retryReason,false)
  events.push({role:'assistant',seq:3,files:[{kind:'video',mime:'video/mp4',name:'out.mp4',path:'out.mp4'}]})
  assert.equal((await desk.resume('rejected')).status,'downloaded')
  assert.equal(log.filter(x=>x.startsWith('send')).length,1)
})

test('发包前网络异常只计一次',async t=>{
  const {desk,driver,root,plan}=setup(t)
  const timeout=async()=>{throw Object.assign(Error('private'),{code:'TIMEOUT'})}
  driver.warm=timeout
  await assert.rejects(desk.send('before',plan))
  const lines=['','before'].map(d=>join(root,d,'issues.jsonl')).filter(existsSync)
    .flatMap(f=>readFileSync(f,'utf8').trim().split('\n').map(JSON.parse))
  assert.equal(lines.length,1)
  assert.equal(lines[0].operation,'gateway.connect')
})

test('心跳超时按实际操作登记，重连计数与详细提示可在诊断界面读取',async t=>{
  const {desk,driver,root,plan}=setup(t)
  const {recentFailures}=await import('../server/diagnostics.mjs')
  await desk.send('pulse',plan)
  driver.ping=async()=>{throw Object.assign(Error('secret'),{code:'TIMEOUT'})}
  await desk.tick('ping')
  const [row]=recentFailures(root)
  assert.equal(row.operation,'gateway.ping')
  assert.equal(row.code,'TIMEOUT')
  assert.equal(row.retryAttempt,0)
  assert.doesNotMatch(JSON.stringify(row),/secret/)
  assert.equal(desk.state().phase,'retrying')
})

test('本轮拒绝语序或标点改变时释放任务，不把假设、历史、引用和进度当成终态',async t=>{
  const {desk,events,plan,root,log}=setup(t)
  await desk.send('declined',{...plan,replyFormat:'status-line',delivery:true})
  for(const text of ['如果参数校验未通过，本次未产出 MP4。','上次参数校验失败，未产出 MP4。本次正在生成。','> 参数校验失败，未进入实际生成，本次未产出 MP4。','制作失败，未产出 MP4。若参数校验失败，请先检查。']){
    events.push({role:'assistant',seq:events.length+1,text,isFinalReply:true,files:[]})
    await desk.tick('poll')
    assert.equal(desk.state().active,'declined',text)
  }
  for(const text of ['参数校验失败，未进入实际生成，本次未产出 MP4。','制作失败，未产出 MP4。参数校验不通过，未进入实际生成。','本次参数校验未通过，未进入实际生成。']){
    events.splice(1,events.length-1,{role:'assistant',seq:2,text,isFinalReply:true,files:[]})
    if(desk.state().active)await desk.tick('poll')
    else await desk.resume('declined')
    assert.equal(jobs(root)[0].status,'failed',text)
    assert.equal(desk.state().active,null)
    assert.equal(jobs(root)[0].retryReason,false)
  }
  assert.equal(log.filter(x=>x.startsWith('send')).length,1)
})

test('跟踪期间登录过期仍保留诊断明细，不会按网络故障重投',async t=>{
  const {desk,driver,root,plan}=setup(t)
  const {recentFailures}=await import('../server/diagnostics.mjs')
  await desk.send('expired',plan)
  driver.fleet.protocolChatHistory=async()=>{throw Object.assign(Error('private'),{code:'AUTH_EXPIRED'})}
  await desk.tick('poll')
  assert.equal(jobs(root)[0].status,'paused')
  assert.deepEqual(recentFailures(root).map(r=>[r.code,r.operation]),[['AUTH_EXPIRED','chat.history']])
})
