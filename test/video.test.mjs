import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { accountKey, check, inspect, submit, VideoError } from '../server/video.mjs'
import { prepare,context } from '../server/guide.mjs'
import { stageForm } from '../server/runs.mjs'

const account = 'local-fake'
const state = { marker: 'MV-test', sessionId: 'new', baseline: 0, inputs: [] }
const request = { seq: 1, role: 'user', text: state.marker, files: [] }
const reply = { seq: 2, role: 'assistant', isFinalReply: true, files: [] }
const reader = (...events) => ({
  protocolChatHistory: async () => ({ sessionId: 'new', events }),
})
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'muse-video-'))
  t.after(() => rmSync(dir, { recursive: true }))
  const prompt = join(dir, 'prompt.txt')
  writeFileSync(prompt, '抬头')
  const plan = { alias: '测试', prompt, inputs: [{ path: prompt, mime: 'text/plain', name: 'ref.txt' }] }
  const fleet = {
    protocolSessions: async () => ({ sessions: [] }),
    protocol: { ensureGroupSession: async () => state.sessionId },
    protocolChatHistory: async () => ({ sessionId: 'new', events: [], maxSeq: 0 }),
    uploads: { saveBuffer: async () => ({ id: 'saved' }) },
  }
  return { dir, plan, fleet, receipt: () => JSON.parse(readFileSync(join(dir, 'receipt.json'), 'utf8')) }
}

test('先保存独立会话回执，发包持续断线也不会重新提交', async t => {
  const { dir, plan, fleet, receipt } = fixture(t)
  let sends = 0
  fleet.sendProtocolChat = async (id, { sessionId, text, attachmentIds }) => {
    sends++
    assert.equal(id, account)
    const proof = receipt()
    assert.equal(proof.sessionId, sessionId)
    assert.equal(proof.inputs[0].size, Buffer.byteLength('抬头'))
    assert.ok(text.includes(proof.marker))
    assert.deepEqual(attachmentIds, ['saved'])
    throw Error('offline')
  }
  await assert.rejects(submit(fleet, account, dir, plan), /offline/)
  assert.equal(receipt().accountKey, accountKey(account))
  await assert.rejects(submit(fleet, account, dir, plan), /已有回执/)
  await assert.rejects(check({}, 'another', receipt(), dir), VideoError)
  assert.equal(sends, 1)
})

test('并发重复点击只有一个回执能触发发送，发送成功返回回执', async t => {
  const { dir, plan, fleet, receipt } = fixture(t)
  let sends = 0
  fleet.sendProtocolChat = async () => { sends++; return { sent: true } }
  const results = await Promise.allSettled([submit(fleet, account, dir, plan), submit(fleet, account, dir, plan)])
  assert.equal(sends, 1)
  assert.deepEqual(results.find(r => r.status === 'fulfilled').value, receipt())
  assert.ok(results.find(r => r.status === 'rejected').reason instanceof VideoError)
  assert.equal(plan.inputs[0].size, undefined)
})

test('素材读取错误、附件对不上、会话错位均应交给人核查', async t => {
  const { dir, plan } = fixture(t)
  plan.inputs[0].path = join(dir, 'missing')
  await assert.rejects(submit({}, account, dir, plan), VideoError)
  await assert.rejects(check(reader({ ...request, files: [{ name: 'other' }] }), account, state, dir), VideoError)
  await assert.rejects(check(reader(request), account, { ...state, sessionId: 'other' }, dir), VideoError)
})

test('只读核对明确结论，未知、拒绝与额度耗尽分开，普通回复不下判断', async () => {
  for (const [text, status] of [
    ['生成工具返回 503、结果无法确认', 'unknown'],
    ['outcome_unknown', 'unknown'],
    ['生成工具返回 `integrity_check_failed`（500，The video could not be made），为终止错误', 'failed'],
    ['视频生成额度已用尽。', 'exhausted'],
    ['请注意额度消耗', 'no_video'],
    ['生成中', 'no_video'],
    ['已按编号只提交一次生成，不会重试或重新提交；任何错误、超时或结果未知都会立即停止并报告。\n\n成片回来后我会核对规格。','no_video'],
    ['遇到 503 或 outcome_unknown 就停止，目前已提交。','no_video'],
    ['如果工具返回 503，我会停止。','no_video'],
    ['如果返回 503，我会停止。','no_video'],
    ['若生成工具返回 integrity_check_failed，将停止。','no_video'],
    ['视频工具没有返回 HTTP 503。','no_video'],
    ['没有出现 503，正在生成。','no_video'],
    ['已提交。现在生成结果未知，未重试。','unknown'],
    ['如遇异常我会停止。视频工具返回 HTTP 503。','unknown'],
    ['如果出现 integrity_check_failed 就停止。','no_video'],
    ['不确定视频生成额度已用尽。', 'no_video'],
    ['503，无法判断视频生成额度已用尽。', 'unknown'],
  ]) {
    const fleet = reader(request, { ...reply, text })
    assert.deepEqual(await check(fleet, account, state, '.'), { status }, text)
  }
  const fleet = reader(request, { ...reply, text: 'outcome_unknown' })
  assert.equal(await inspect(fleet, account, state, '.'), 'no_video')
})

test('制作端约定随新回执保存，条件和普通文字继续查，明确结论停止，迟到附件仍优先',async t=>{
  for (const mode of ['direct','agent']){
    const {dir,fleet,receipt}=fixture(t)
    const root=join(dir,'runs')
    const form=new FormData()
    form.set('mode',mode)
    form.set('prompt',mode==='direct'?'挥手':context(root).template)
    const plan=await prepare(root,form,(await stageForm(root,form)).plan)
    fleet.sendProtocolChat=async(_,input)=>{
      assert.match(input.text,/制作状态：结论/)
      return {sent:true}
    }
    await submit(fleet,account,dir,plan)
    const saved=receipt()
    assert.equal(saved.replyFormat,'status-line')
    const sent={...request,text:saved.marker}
    for(const [text,status] of [
      ['如果工具返回 503，我会停止。','no_video'],
      ['上一条消息引用了错误原文。视频工具返回 HTTP 503。','no_video'],
      ['生成中。若停止会回复制作状态：明确失败','no_video'],
      ['视频生成额度已用尽','no_video'],
      ['已停止。\n制作状态：额度用尽','exhausted'],
      ['制作状态：服务繁忙','failed'],
      ['制作状态：明确失败','failed'],
      ['制作状态：结果未知','unknown'],
    ]){
      const updates=[]
      const result=await check(reader(sent,{...reply,text}),account,saved,dir,(...args)=>updates.push(args))
      assert.equal(result.status,status,text)
      assert.equal(updates.length,status==='no_video'?0:1)
    }
    const stop={...reply,text:'制作状态：明确失败'}
    assert.equal((await check(reader(sent,{...stop,isFinalReply:false}),account,saved,dir)).status,'no_video')
    const late={...reply,seq:3,files:[video]}
    const ready={...reader(sent,stop,late),protocolMedia:async()=>({buffer:Buffer.from('0000ftypabc')})}
    assert.equal((await check(ready,account,saved,dir)).status,'downloaded')
  }
})

test('未使用制作模板的外部稿保留历史判定，不把条件句当作工具报告',async t=>{
  const {dir,fleet,receipt}=fixture(t)
  const root=join(dir,'runs')
  const form=new FormData()
  form.set('mode','agent')
  form.set('prompt','旧稿。若失败请提供工具原文。')
  const plan=await prepare(root,form,(await stageForm(root,form)).plan)
  fleet.sendProtocolChat=async()=>({sent:true})
  await submit(fleet,account,dir,plan)
  const saved=receipt()
  assert.equal(saved.replyFormat,'legacy')
  const sent={...request,text:saved.marker}
  for(const [text,status] of [
    ['如果工具返回 503，我会停止。','no_video'],
    ['工具返回 503。','unknown'],
    ['生成工具返回 integrity_check_failed。','failed'],
    ['视频生成额度已耗尽。','exhausted'],
  ])assert.equal((await check(reader(sent,{...reply,text}),account,saved,dir)).status,status)
})

test('只读跨页查回旧回执，迟到的附件优先，重复查询不覆盖不同内容', async t => {
  const { dir } = fixture(t)
  let buffer = Buffer.from('0000ftypabc')
  const file = { path: 'out', name: 'out.mp4', byteLen: buffer.length }
  const fleet = {
    protocolChatHistory: async (id, sessionId, limit, before, mode) => {
      assert.equal(mode, 'live')
      if (before === 2) return { sessionId, events: [request] }
      return { sessionId, hasMore: true, oldestSeq: 2, events: [
        { ...reply, text: 'outcome_unknown' }, { ...reply, seq: 3, files: [file], isFinalReply: false },
      ] }
    },
    protocolMedia: async () => ({ buffer }),
  }
  assert.equal((await check(fleet, account, state, dir)).status, 'downloaded')
  const output = join(dir, 'original.mp4')
  assert.deepEqual(readFileSync(output), buffer)
  buffer = Buffer.from('0000ftypdef')
  await assert.rejects(check(fleet, account, state, dir), VideoError)
  assert.equal(readFileSync(output, 'utf8'), '0000ftypabc')
})

const video = { name: 'out.mp4', path: 'sandbox://workspace/new/out.mp4' }
const attachment = { name: 'submitted_prompt.txt', path: 'sandbox://workspace/new/submitted_prompt.txt' }
const actual = Buffer.from('A tiny cat looks up.\n')
function evidenceFleet(events, read = async () => ({ buffer: actual })) {
  return {
    ...reader(request, ...events),
    protocolMedia: async (id, path, mime) => path === video.path
      ? { buffer: Buffer.from('0000ftypabc') } : read(id, path, mime),
  }
}
const evidence = dir => JSON.parse(readFileSync(join(dir, 'evidence.json'), 'utf8'))

test('同轮原片已入库才核验附件，按原始字节保存，重复查询保留已有证据', async t => {
  const { dir } = fixture(t)
  const path = join(dir, attachment.name)
  const fleet = evidenceFleet([{ ...reply, files: [video] }, { ...reply, seq: 3, files: [attachment] }],
    async (id, path, mime) => {
      assert.ok(existsSync(join(dir, 'original.mp4')))
      assert.deepEqual([id, path, mime], [account, attachment.path, 'text/plain'])
      return { buffer: actual }
    })
  await check(fleet, account, state, dir)
  assert.deepEqual(readFileSync(path), actual)
  const before = evidence(dir)
  assert.equal(before.status, 'captured')
  await check(evidenceFleet([{ ...reply, files: [video] }]), account, state, dir)
  assert.deepEqual(evidence(dir), before)
  assert.deepEqual(readFileSync(path), actual)
})

test('原片成功时，外链、路径越界、其他轮次及歧义附件均不触发下载', async t => {
  for (const events of [
    [{ ...reply, files: [video, { ...attachment, path: 'https://example.org/submitted_prompt.txt' }] }],
    [{ ...reply, files: [video, { ...attachment, path: 'sandbox://workspace/%2e%2e/submitted_prompt.txt' }] }],
    [{ ...reply, files: [video, attachment, { ...attachment, path: 'workspace/other/submitted_prompt.txt' }] }],
    [{ ...reply, files: [video] }, { ...request, text: '后续', seq: 3 }, { ...reply, files: [attachment], seq: 4 }],
  ]) {
    const { dir } = fixture(t)
    let reads = 0
    const fleet = evidenceFleet(events, async () => { reads++; return { buffer: actual } })
    assert.equal((await check(fleet, account, state, dir)).status, 'downloaded')
    assert.equal(reads, 0)
    assert.equal(evidence(dir).status, 'unverified')
    assert.ok(!existsSync(join(dir, attachment.name)))
  }
})

test('旧项目已有提交稿，回查不触及原先独立核验的文本', async t => {
  const { dir } = fixture(t)
  const dest = join(dir, attachment.name)
  writeFileSync(dest, '旧版已独立核验')
  let reads = 0
  const fleet = evidenceFleet([{ ...reply, files: [video, attachment] }], async () => {
    reads++
    return { buffer: actual }
  })
  assert.equal((await check(fleet, account, state, dir)).status, 'downloaded')
  assert.equal(reads, 0)
  assert.equal(readFileSync(dest, 'utf8'), '旧版已独立核验')
  assert.ok(!existsSync(join(dir, 'evidence.json')))
})

test('没有原片不取证，文本中断或损坏不影响原片，后续可从只读网关补回真实文本', async t => {
  const { dir } = fixture(t)
  const files = [attachment]
  let result
  const fleet = evidenceFleet([{ ...reply, files }], async () => {
    if (!result) throw Error('offline')
    return result
  })
  assert.equal((await check(fleet, account, state, dir)).status, 'no_video')
  assert.ok(!existsSync(join(dir, 'evidence.json')))
  files.push(video)
  for (result of [null, { buffer: Buffer.from([0xff]) }, { buffer: actual, size: actual.length + 1 }]) {
    assert.equal((await check(fleet, account, state, dir)).status, 'downloaded')
    assert.equal(evidence(dir).status, 'unverified')
    assert.ok(!existsSync(join(dir, attachment.name)))
  }
  result = { buffer: Buffer.from('上一版'), cached: true }
  fleet.protocol = { peerCall: async (id, method, { path }) => {
    assert.deepEqual([id, method, path], [account, 'media.fetch', attachment.path])
    return { base64: actual.toString('base64'), size: actual.length }
  } }
  await check(fleet, account, state, dir)
  assert.equal(evidence(dir).status, 'captured')
  assert.deepEqual(readFileSync(join(dir, attachment.name)), actual)
})

test('多条回话中明确失败不会被后附提示词覆盖，也不误报进度和条件句',async()=>{
  const busy='Video generation is busy right now. Try again in a few minutes.'
  const ack={...reply,text:'已只提交 1 次，若失败或结果未知会报告。'}
  const end={...reply,seq:3,text:'制作失败，已按约束停止，未重试。'+String.fromCharCode(10)+'工具错误原文：'+busy+'（500）。'}
  const file={...reply,seq:4,files:[{name:'submitted_prompt.txt',path:'workspace/prompt'}]}
  const tail={...reply,seq:5,text:'原始 MP4：无'}
  const messages=[]
  const match=await check(reader(request,ack,end,file,tail),account,state,'.',(_,msg)=>messages.push(msg))
  assert.equal(match.status,'failed')
  assert.match(messages[0],/繁忙/)
  for(const [text,expected] of [
    ['如果出现 '+busy+' 我会停止','no_video'],
    ['生成中，失败会报告。','no_video'],
    ['制作状态：服务繁忙','failed'],
    ['制作状态：结果未知','unknown'],
    ['制作状态：明确失败','failed'],
    ['制作状态：额度用尽','exhausted'],
    ['上次制作状态：额度用尽，本次正在生成','no_video'],
    ['outcome_unknown','unknown']
  ]){
    const next={...end,text}
    assert.equal((await check(reader(request,ack,next,file,tail),account,state,'.')).status,expected,text)
  }
  assert.equal((await check(reader(request,ack,{...end,isCommentary:true},tail),account,state,'.')).status,'no_video')
})


test('进度更新、矛盾状态和回复示例均不表示制作失败',async()=>{
  const busy={...reply,text:'制作状态：服务繁忙'}
  for(const rows of [
    [busy,{...reply,seq:3,text:'已重新提交，正在生成，请稍候'}],
    [busy,{...reply,seq:3,text:'仍在制作',isCommentary:true}],
    [{...busy,text:'示例如下\n~~~\n制作状态：服务繁忙\n~~~'}],
    [{...busy,text:'制作状态：服务繁忙\n制作状态：结果未知'}],
    [{...busy,text:'例如：\n制作状态：服务繁忙'}]
  ])assert.deepEqual(await check(reader(request,...rows),account,{...state,replyFormat:'status-line'},'.'),{status:'no_video'})
})
test('同名不同路径按内容核实，原件禁止入库，多个候选只取明确选择的一项',async t=>{
  const {productionSession}=await import('../server/production-session.mjs')
  const {dir}=fixture(t)
  const path=join(dir,'in.mp4')
  writeFileSync(path,'0000ftypaaa')
  const source={path:'input',name:'motion.mp4',mime:'video/mp4',byteLen:11}
  const candidate={...source,path:'output'}
  const rec={...state,accountKey:accountKey(account),inputs:[{path,name:source.name,mime:source.mime,size:11}]}
  const calls=[]
  const usingFiles=(files)=>({...reader({...request,files:[source]},{...reply,files,text:'请核对附件'}),protocolMedia:async(_,p)=>{
    calls.push(p);return {buffer:Buffer.from(p==='output'?'0000ftypbbb':'0000ftypaaa')}
  }})
  const multiple=usingFiles([candidate,{...candidate,path:'alt'}])
  const view=await productionSession(multiple,account,rec)
  assert.equal(view.messages.length,2)
  assert.equal(view.candidates.length,2)
  assert.ok(view.warning)
  assert.doesNotMatch(JSON.stringify(view),/output|accountKey|sessionId/)
  await assert.rejects(check(multiple,account,rec,dir),/多个/)
  const choice=view.candidates[0].key
  await assert.rejects(check(usingFiles([{...candidate,path:'changed'}]),account,rec,dir,undefined,{candidate:choice}),/变化/)
  assert.deepEqual(calls,[])
  await assert.rejects(check(usingFiles([{...candidate,path:'alt'}]),account,rec,dir),/原始动作参考/)
  assert.equal(existsSync(join(dir,'original.mp4')),false)
  await check(multiple,account,rec,dir,undefined,{candidate:choice})
  assert.deepEqual(calls,['alt','output'])
  assert.equal((await check(usingFiles([candidate]),account,rec,dir)).status,'downloaded')
  assert.equal(readFileSync(join(dir,'original.mp4'),'utf8'),'0000ftypbbb')
  const conflict=await productionSession(usingFiles([source]),account,rec)
  assert.equal(conflict.messages.length,2)
  assert.match(conflict.warning,/母版/)
  assert.equal(conflict.candidates.length,0)
})
