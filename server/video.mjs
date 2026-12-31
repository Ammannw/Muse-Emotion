import { replyStatus, retryReasonFor } from './creation/outcome.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { capturePrompt } from './evidence.mjs'
import { downloadVideo } from './download.mjs'
import { VideoError, local } from './video-error.mjs'

export { VideoError }

export const accountKey = id => createHash('sha256').update(id).digest('hex')

export async function historySince(fleet, id, sessionId, baseline, limit) {
  let before
  let maxSeq
  const events = []
  for (;;) {
    const page = await fleet.protocolChatHistory(id, sessionId, limit, before, 'live')
    if (page?.sessionId !== sessionId) throw new VideoError('会话变化，请核对后重查')
    if (!Array.isArray(page.events) || page.events.some(e=>!Number.isInteger(e?.seq)))
      throw new VideoError('会话记录不完整，请核对原会话')
    if (before === undefined) maxSeq = page.maxSeq
    events.unshift(...page.events)
    if (!page.hasMore) break
    if (!Number.isInteger(page.oldestSeq) || (before !== undefined && page.oldestSeq >= before))
      throw new VideoError('会话记录翻页异常，请核对原会话')
    if (page.oldestSeq <= baseline + 1) break
    before = page.oldestSeq
  }
  return { events:events.sort((a,b)=>a.seq-b.seq), maxSeq }
}

export async function startVideoSession(fleet, id, title) {
  const before = await fleet.protocolSessions(id, 'live')
  const sessionId = await fleet.protocol.ensureGroupSession(id, title)
  if (!sessionId || before.sessions.some(s => s.sessionId === sessionId))
    throw new VideoError('未得到独立新会话，停止发包')
  const history = await historySince(fleet, id, sessionId, 0, 5)
  if (history.events.some(e => e.role === 'user' || e.role === 'assistant') || !Number.isInteger(history.maxSeq))
    throw new VideoError('新会话已有消息或记录异常，停止发包')
  return { sessionId, baseline: history.maxSeq }
}

// 留下回执后，哪怕发送报错也只允许回查。并发调用以排他写入的结果为准。
export async function submit(fleet, id, dir, plan, archive) {
  const receipt = join(dir, 'receipt.json')
  if (existsSync(receipt)) throw new VideoError('已有回执，只能用 fetch 续查，避免重复生成')
  const { alias, title, prompt, inputs } = plan
  const script = local('读取提示词失败，请核对文件', () => readFileSync(prompt, 'utf8').trim())
  if (!script || !Array.isArray(inputs)) throw new VideoError('缺少提示词或素材清单')
  const marker = 'MV-' + randomUUID()
  const state = {
    alias, title: title || '视频 · ' + marker, prompt, inputs: [], marker,
    ...(plan.deliveryRoot && {deliveryRoot:plan.deliveryRoot}), ...(plan.replaces && {replaces:plan.replaces}),
    accountKey: accountKey(id), started: new Date().toISOString(), replyFormat: plan.replyFormat ?? 'legacy',
  }
  const attachmentIds = []
  for (const { path, name, mime } of inputs) {
    const bytes = local('读取素材失败，请核对文件', () => readFileSync(path))
    let upload
    try { upload = await fleet.uploads.saveBuffer(name, mime, bytes) }
    catch (cause) { throw new VideoError('素材暂存失败，请检查文件和本地空间', { cause }) }
    attachmentIds.push(upload.id)
    state.inputs.push({ path, name, mime, size: bytes.length,
      ...(mime.startsWith('video/') && {digest:createHash('sha256').update(bytes).digest('hex')}) })
  }
  Object.assign(state, await startVideoSession(fleet, id, state.title))
  // 先完整写好回执，在作品登记前排他发布。登记失败时仅撤销自己尚未发送的回执。
  const temp=receipt+'.'+marker
  let owned=false
  const reserve=()=>local('无法写入回执，已停止发包，请检查目录或已有回执',()=>{
    mkdirSync(dir,{recursive:true})
    try {
      writeFileSync(temp,JSON.stringify(state,null,2),{flag:'wx',flush:true})
      linkSync(temp,receipt)
      owned=true
    }finally{if(existsSync(temp))unlinkSync(temp)}
  })
  try {
    if(archive)archive(reserve)
    else reserve()
    if(!owned)throw new VideoError('回执未登记，已停止发包')
  }catch(error){
    if(owned)unlinkSync(receipt)
    throw error
  }
  const text = '制作编号 ' + marker + '（编号不入画，相同编号只制作一次）。\n' + script
  const result = await fleet.sendProtocolChat(id, { text, attachmentIds, sessionId: state.sessionId })
  if (!result.sent || (result.sessionId && result.sessionId !== state.sessionId))
    throw new VideoError('发送状态待核实，请用 fetch 查询')
  return state
}

// 只认本轮用户消息之后、下一轮用户消息之前的回片。歧义交给人核对。
export function readTurn(events, state) {
  const users = events.filter(e => e.role === 'user' && e.seq > state.baseline && typeof e.text==='string' && e.text.includes(state.marker))
  if (users.length > 1) throw new VideoError('同一编号出现多次，需核对会话')
  if (!users.length) return null
  const request = users[0]
  const next = events.find(e => e.role === 'user' && e.seq > request.seq)
  const replies = events.filter(e => e.role === 'assistant' && e.seq > request.seq && (!next || e.seq < next.seq) && !e.isProactivePush)
  for (const row of [request,...replies]) {
    if (!Array.isArray(row.files) || row.files.some(f=>typeof f?.name!=='string') ||
        (row.text!=null && typeof row.text!=='string')) throw new VideoError('本轮会话或附件记录不完整，请核对原会话')
  }
  if (state.inputs) {
    const files = [...request.files]
    for (const f of state.inputs) {
      const i = files.findIndex(r => r.name === f.name && r.byteLen === f.size)
      if (i < 0) throw new VideoError('已看到消息，附件名称或大小与发包记录不符')
      files.splice(i, 1)
    }
    if (files.length) throw new VideoError('已看到消息，附件数量与发包记录不符')
  }
  const paths=new Map()
  let warning
  for(const e of replies)for(const f of e.files){
    if(f.mime!=='video/mp4'&&!/\.mp4$/i.test(f.name))continue
    if(typeof f.path!=='string'||!f.path.trim()){
      warning='附件缺少取片地址，请核对制作会话'
      continue
    }
    if(request.files.some(r=>r.path===f.path)){
      warning='附件疑似回传了母版，请核对'
      continue
    }
    const key=createHash('sha256').update(JSON.stringify([state.marker,f.path,f.name,f.byteLen])).digest('hex')
    paths.set(f.path,{key,file:f})
  }
  const candidates=[...paths.values()]
  if(candidates.length>1)warning='有多个候选视频，请核对后选择'
  return {request,replies,candidates,warning,file:warning?undefined:candidates[0]?.file}
}

// 缓存只供显式查看或指定附件取回。自动回查始终走在线历史。
export function cachedTurn(db,id,state){
  if(!id||state.accountKey!==accountKey(id)||typeof state.sessionId!=='string'||!state.sessionId||
     typeof state.marker!=='string'||!state.marker.trim()||
     !Number.isInteger(state.baseline)||!Array.isArray(state.inputs))
    throw new VideoError('无法从回执核对本地缓存')
  if(!db)throw new VideoError('当前没有可读取的本地会话缓存')
  const row=local('无法读取本地会话缓存',()=>db.one(
    'SELECT eventsJson,updatedAt FROM protocol_chat_cache WHERE accountId=? AND sessionId=?',id,state.sessionId))
  if(!row)throw new VideoError('本机没有该任务的会话缓存')
  const events=local('本地会话缓存损坏',()=>JSON.parse(row.eventsJson)?.events)
  if(!Array.isArray(events)||events.some(e=>!Number.isSafeInteger(e?.seq))||!Number.isFinite(Date.parse(row.updatedAt)))
    throw new VideoError('本地会话缓存不完整')
  const turn=readTurn(events.sort((a,b)=>a.seq-b.seq),state)
  if(!turn)throw new VideoError('缓存未匹配本次制作编号')
  return {...turn,cachedAt:new Date(row.updatedAt).toISOString()}
}

export function matchTurn(events,state,candidate){
  return selectAttachment(readTurn(events,state),candidate)
}

function selectAttachment(turn,candidate){
  if(candidate!==undefined){
    const choice=turn?.candidates.find(c=>c.key===candidate)
    if(!choice)throw new VideoError('候选附件已变化，请刷新制作会话后再选择')
    return {...turn,file:choice.file}
  }
  if(turn?.warning)throw new VideoError(turn.warning)
  return turn
}

export async function check(fleet, id, state, dir, stage = () => {}, transfer) {
  if (state.accountKey !== undefined && state.accountKey !== accountKey(id))
    throw new VideoError('当前账号与发包回执不符')
  if (!state.sessionId || !state.marker || !Number.isInteger(state.baseline))
    throw new VideoError('回执缺少会话或制作编号，不能确认本轮结果')
  const choice=transfer?.candidate
  const cached=typeof choice==='string' && choice.startsWith('cache:')
  const {events}=cached?{}:await historySince(fleet,id,state.sessionId,state.baseline,100)
  const turn=cached?selectAttachment(cachedTurn(fleet.db,id,state),choice.slice(6)):matchTurn(events,state,choice)
  if (!turn) return { status: 'unconfirmed' }
  const { replies, file } = turn
  if (!file) {
    const status=replyStatus(replies,stage,state.replyFormat)
    const retryReason=retryReasonFor(turn,events)
    return retryReason ? {status,retryReason} : {status}
  }
  stage('download')
  await downloadVideo(fleet,id,state,file,dir,transfer)
  const evidenceWarning = await capturePrompt(fleet, id, turn, dir)
  return evidenceWarning ? { status: 'downloaded', evidenceWarning } : { status: 'downloaded' }
}

// 兼容旧命令的状态字符串，不把上游对话正文写入终端或服务日志。
export async function inspect(fleet, id, state, dir) {
  const { status } = await check(fleet, id, state, dir)
  return ['unknown', 'failed', 'exhausted'].includes(status) ? 'no_video' : status
}
