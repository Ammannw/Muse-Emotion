import {win32} from 'node:path'
import {accountKey, historySince, matchTurn, VideoError} from './video.mjs'
import {retryReasonFor} from './creation/outcome.mjs'

// 只投影聊天可见字段。附件链接、完整路径、网页卡片和内部事件不回传到客户端。
function visibleText(value,state) {
  return value
    .replaceAll('制作编号 '+state.marker+'（编号不入画，相同编号只制作一次）。','')
    .replaceAll(state.marker,'[制作编号]')
    .replace(/<(think|thinking|reasoning|analysis)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi,'')
    .replace(/(?:\b(?:authorization|(?:set-)?cookie|password|api[_-]?key|(?:access[_-]?|refresh[_-]?)?token|secret|(?:account|message|session)[_-]?id)\b|密码|令牌|密钥)["']?\s*[:=：][^\r\n]*/gi,'[登录信息已隐藏]')
    .replace(/\bBearer\s+\S+/gi,'[登录信息已隐藏]')
    .replace(/\b[a-z][\w+.-]*:\/\/[^\s<>"'）]+/gi,'[链接已隐藏]')
    .replace(/[\w.+-]+@[\w.-]+\.[\w-]+/g,'[邮箱已隐藏]')
    .replace(/(?:[a-z]:[\\/]|\\\\|(?<![\w/])\/(?=[\w.-]+\/))[^\r\n"'<>]+/gi,'[路径已隐藏]')
    .trim()
}

function message(event,state) {
  const files=event.files.map(({name,mime,byteLen})=>({
    name:visibleText(win32.basename(name.split(/[?#]/,1)[0]),state),
    mime:/^[\w+.-]+\/[\w+.-]+$/.test(mime)?mime:null,
    byteLen:Number.isSafeInteger(byteLen)&&byteLen>=0?byteLen:null
  }))
  return {role:event.role,text:visibleText(event.text||'',state),files}
}

function uncertain(warning) {
  return {matched:false,hasVideo:false,messages:[],warning}
}

export async function productionSession(fleet,id,state) {
  if (!id || state?.accountKey!==accountKey(id)) throw new VideoError('无法核对原账号，请检查制作回执')
  if (typeof state.sessionId!=='string'||!state.sessionId || typeof state.marker!=='string'||!state.marker.trim() || !Number.isInteger(state.baseline))
    throw new VideoError('回执缺少会话或制作编号，不能确认本轮记录')
  if (!Array.isArray(state.inputs)) throw new VideoError('回执缺少附件清单，请核对原任务')
  const {events}=await historySince(fleet,id,state.sessionId,state.baseline,100)
  let turn
  try { turn=matchTurn(events,state) }
  catch (error) {
    if (error instanceof VideoError) return uncertain(error.message)
    throw error
  }
  if (!turn) {
    const recent=events.filter(e=>e.seq>state.baseline && ['user','assistant'].includes(e.role))
    if (!recent.length) return uncertain('原会话还没有新消息，尚不能确认收件')
    if (recent.some(e=>e.role==='user' && !e.text?.trim() && e.files?.length))
      return uncertain('原会话有附件回显，但缺少正文和制作编号，请核对后再处理')
    return uncertain('原会话有其他消息，尚未匹配本次制作编号')
  }
  const messages=[turn.request,...turn.replies.filter(e=>
    !e.eventName || e.eventName==='message.assistant' || e.eventName==='delta.presentation' || e.isCommentary
  )].map(e=>message(e,state)).filter(e=>e.text || e.files.length)
  const retryReason=retryReasonFor(turn,events)
  const next=events.some(e=>e.role==='user' && e.seq>turn.request.seq)
  return {matched:true,hasVideo:!!turn.file,messages,...(retryReason&&{retryReason}),
    ...(next && {warning:'会话后续还有其他消息，仅显示本次制作。'})}
}
