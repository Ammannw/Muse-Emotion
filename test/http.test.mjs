import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempDisposableSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { serve } from '../server/http.mjs'

test('本地真实 HTTP 从表单到回片，重连不重复提交，刷新不泄露回执，分段请求可用', async t => {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'muse-http-'))
  let sends = 0, opens = 0, connected = false, closed = false, checking = 0
  const video = Buffer.from('0000ftypmock-file')
  const events = []
  const driver = {
    accounts: () => [{ alias: '小猫', id: 'should-not-be-public' }],
    async quota(){return {planType:'FREE',usedPercent:1}},
    async warm() { assert.equal(connected, false); opens++; connected = true },
    async drop() { connected = false },
    async close() { closed = true },
    async ping() { assert.ok(connected) },
    fleet: {
      uploads: { async saveBuffer(name, mime, b) {
        assert.equal(name, '猫.png')
        assert.equal(mime, 'image/png')
        assert.equal(b.toString(), 'fixture')
        return { id: 'image' }
      } },
      protocol: { ensureGroupSession: async () => 'private-session' },
      protocolSessions: async () => ({ sessions: [] }),
      async protocolChatHistory(id, sessionId) {
        if (sends && !checking++) throw Object.assign(Error('private-error'), { code: 'NETWORK_ERROR' })
        return { sessionId, events, maxSeq: events.length }
      },
      async sendProtocolChat(id, input) {
        assert.deepEqual(input.attachmentIds, ['image'])
        assert.equal(id, 'should-not-be-public')
        sends++
        events.push({ role: 'user', seq: 1, text: input.text, files: [{ name: '猫.png', byteLen: 7 }] },
          { role: 'assistant', seq: 2, files: [{ mime: 'video/mp4', name: 'result.mp4', path: 'file' }] })
        return { sent: true }
      },
      async protocolMedia() { return { buffer: video } }
    }
  }
  const app = await serve({ root: dir.path, open: async () => driver, timing: { poll: 25, retry: 10 } })
  t.after(async () => { await app.close(); dir.remove(); assert.ok(closed) })
  const get = path => fetch(app.url + path)
  const send = (body, extra) => fetch(app.url + '/api/jobs', { method: 'POST', headers: { 'X-Muse-Video': '1', ...extra }, body })
  const form = new FormData()
  form.set('title', '猫')
  form.set('prompt', 'private-prompt')
  form.append('files', new Blob(['fixture'], { type: 'image/png' }), '猫.png')
  assert.equal((await send(form, { origin: 'https://example.org' })).status, 403)
  form.set('name', '../oops')
  assert.equal((await send(form)).status, 409)
  assert.equal(readdirSync(dir.path).length, 0)
  form.set('name', 'demo')
  const first = await send(form)
  assert.equal(first.status, 202, await first.text())
  assert.equal((await send(form)).status, 409)
  let state
  for (let n = 0; n < 100; n++) {
    await delay(20)
    state = await (await get('/api/state')).json()
    assert.doesNotMatch(JSON.stringify(state), /should-not-be-public|private-|MV-/)
    if (!state.active) break
  }
  assert.equal(state.jobs[0].status, 'downloaded')
  assert.equal(sends, 1)
  assert.equal(opens, 2)
  assert.equal((await send(form)).status, 409)
  assert.deepEqual(readFileSync(join(dir.path, 'demo', 'original.mp4')), video)
  const sub = await fetch(app.url + '/api/video/demo', { headers: { Range: 'bytes=4-7' } })
  assert.equal(sub.status, 206)
  assert.equal(await sub.text(), 'ftyp')
  assert.equal((await get('/api/video/demo%2F..')).status, 409)
  assert.equal((await get('/api/video/demo/receipt.json')).status, 409)
})

test('实际发送前提示核验，取消不产回执，核对后只发一次，重复确认不会重投',async t=>{
  const {mediaTools}=await import('../server/environment.mjs')
  t.mock.method(mediaTools,'locate',async()=>null)
  const dir=mkdtempDisposableSync(join(tmpdir(),'me-preflight-'))
  let sent=0,warm=0
  const app=await serve({root:dir.path,prewarm:false,open:async()=>({
    accounts:()=>[{id:'x',alias:'甲'}],async warm(){warm++},async drop(){},async close(){},async ping(){},
    async quota(){return {planType:'FREE',usedPercent:0}},
    fleet:{uploads:{saveBuffer:async()=>({id:'m'})},protocolSessions:async()=>({sessions:[]}),
      protocol:{ensureGroupSession:async()=>'test'},protocolChatHistory:async()=>({sessionId:'test',events:[],maxSeq:0}),
      async sendProtocolChat(){sent++;return {sent:true}}}
  })})
  t.after(async()=>{await app.close();dir.remove()})
  const form=new FormData()
  form.set('name','preflight');form.set('prompt','时长：2.93 秒')
  form.append('files',new Blob(['fixture'],{type:'video/mp4'}),'ref.mp4')
  const post=()=>fetch(app.url+'/api/jobs/deliver',{method:'POST',headers:{'X-Muse-Video':'1'},body:form})
  const first=await post()
  assert.equal(first.status,409)
  const {error:referenceWarning,code}=await first.json()
  assert.equal(code,'REFERENCE_CHECK')
  assert.match(referenceWarning,/缺少媒体工具.*96 帧/)
  assert.doesNotMatch(referenceWarning,/2\.93|输出/)
  assert.equal(warm,0);assert.equal(sent,0)
  assert.ok(!readdirSync(dir.path).includes('preflight'))
  form.set('referenceChecked','已失效的核对提示')
  form.set('prompt','生成约 3 秒')
  const changed=await (await post()).json()
  assert.equal(changed.code,"REFERENCE_CHECK")
  assert.equal(changed.error,referenceWarning,'更改稿件秒数不应影响素材核验')
  assert.equal(sent,0)
  form.set('referenceChecked',changed.error)
  const ok=await post()
  assert.equal(ok.status,202,await ok.text())
  assert.equal((await post()).status,409)
  assert.equal(sent,1)
})

test('发包前连接中断在 HTTP 和连接层合计只记一次，保留操作名',async t=>{
  const {recentFailures}=await import('../server/diagnostics.mjs')
  const dir=mkdtempDisposableSync(join(tmpdir(),'me-connect-'))
  const app=await serve({root:dir.path,prewarm:false,open:async()=>({
    accounts:()=>[{id:'x',alias:'甲'}],async warm(){throw Object.assign(Error('private'),{code:'TIMEOUT'})},
    async quota(){return {planType:'FREE',usedPercent:0}},async drop(){},async close(){}
  })})
  t.after(async()=>{await app.close();dir.remove()})
  const form=new FormData()
  form.set('alias','甲');form.set('prompt','test')
  const res=await fetch(app.url+'/api/jobs',{method:'POST',headers:{'X-Muse-Video':'1'},body:form})
  assert.equal(res.status,503)
  assert.deepEqual(recentFailures(dir.path).map(x=>[x.code,x.operation]),[['TIMEOUT','gateway.connect']])
})

test('外部清单通过真实命令核对时长，首次拦在本机，确认后只发送一次',async t=>{
  const {mediaTools}=await import('../server/environment.mjs')
  const {writeFileSync,existsSync}=await import('node:fs')
  const {execFile}=await import('node:child_process')
  const {promisify}=await import('node:util')
  const {fileURLToPath}=await import('node:url')
  const {accountDir}=await import('../server/paths.mjs')
  t.mock.method(mediaTools,'locate',async()=>null)
  const dir=mkdtempDisposableSync(join(tmpdir(),'me-cli-check-'))
  const root=join(dir.path,'runs')
  let sent=0
  const events=[]
  const app=await serve({root,prewarm:false,open:async()=>({
    accounts:()=>[{id:'x',alias:'甲'}],async warm(){},async drop(){},async close(){},async ping(){},
    async quota(){return {planType:'FREE',usedPercent:0}},
    fleet:{uploads:{saveBuffer:async()=>({id:'m'})},protocolSessions:async()=>({sessions:[]}),
      protocol:{ensureGroupSession:async()=>'test'},protocolChatHistory:async()=>({sessionId:'test',events,maxSeq:events.length}),
      async sendProtocolChat(id,{text}){
        sent++
        events.push({seq:1,role:'user',text,files:[{name:'ref.mp4',byteLen:7}]},
          {seq:2,role:'assistant',text:'参数校验不通过，未进入实际生成。',isFinalReply:true,files:[]})
        return {sent:true}
      }}
  }),timing:{poll:15}})
  t.after(async()=>{await app.close();dir.remove()})
  const plan={title:'核验',request:'动作',prompt:'prompt.txt',inputs:[{path:'ref.mp4',name:'ref.mp4',role:'动作参考',mime:'video/mp4'}]}
  writeFileSync(join(dir.path,'prompt.txt'),'生成约 2.93 秒')
  writeFileSync(join(dir.path,'ref.mp4'),'fixture')
  const invoke=async()=>{
    writeFileSync(join(dir.path,'manifest.json'),JSON.stringify(plan))
    const cmd=fileURLToPath(new URL('../tools/muse_job.mjs',import.meta.url))
    try {return await promisify(execFile)(process.execPath,[cmd,'submit','runs/cli','manifest.json'],{
      cwd:dir.path,windowsHide:true,timeout:12000,env:{...process.env,MUSE_VIDEO_ACCOUNTS:accountDir,MUSE_VIDEO_PORT:new URL(app.url).port}
    })}catch(e){return e}
  }
  const first=await invoke()
  assert.match(first.stderr,/尚未发送给 Muse.*缺少媒体工具.*referenceChecked/)
  assert.doesNotMatch(first.stderr,/2\.93|稿件要求输出/)
  assert.equal(existsSync(join(root,'cli/receipt.json')),false)
  assert.equal(sent,0)
  plan.referenceChecked=JSON.parse(first.stderr.match(/\{"referenceChecked":.*?\}/)[0]).referenceChecked
  const last=await invoke()
  assert.equal(last.code,2,last.stderr)
  assert.equal(JSON.parse(last.stdout).status,'failed')
  assert.equal(sent,1)
})
