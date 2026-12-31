// 只把本轮明确结论当终态。按时间倒序查找，后发的提示词说明不会覆盖已有失败结论。
// MP4 匹配仍在调用方优先处理，允许原会话稍后补回成片。
const results=new Map([
  ['服务繁忙','failed'],['明确失败','failed'],['结果未知','unknown'],['额度用尽','exhausted']
])
const statusLine=/^制作状态[：:] *([^\r\n]+)$/m

// 没有状态行的外部稿也可能收到最终校验结果。只认明确的本轮拒绝，不把风险提示当失败。
function rejected(text){
  const body=text.replace(/[*_]/g,'').trim()
  // 限定为本轮结果句，排除引用、历史叙述、条件句与仍在进行的回复。
  const clauses=body.split(/[。！？；，,;!\n]/).map(s=>s.trim().replace(/^(?:\d+[.、]\s*)?(?:失败原因|原因)[：:]\s*/,''))
  const current=/^(?:本次|本轮|当前)?(?:制作失败|未产出|未生成|没有|无|参数校验|未进入(?:实际)?生成)/
  if(!current.test(clauses[0]) || /(?:正在生成|仍在生成|已重新提交)/.test(body))return false
  const rejectedInput=clauses.some(s=>/^(?:本次|本轮|当前)?参数校验(?:阶段)?(?:被拒绝?|失败|未通过|不通过|未能通过)(?:$|[：:（(\s])/.test(s))
  const noOutput=clauses.some(s=>/^(?:本次|本轮|当前)?(?:(?:未产出|未生成|没有|无)\s*(?:MP4|视频|成片)|未进入(?:实际)?生成)(?:$|[：:（(\s])/i.test(s))
  return noOutput && (rejectedInput || /^制作失败/.test(body) && /reference video \d+ is [\d.]+ s long, \d+ frames at 24 fps/i.test(body))
}

// 自动再制作的证据比状态展示严格。新一轮、迟到视频、进度或含糊结论都先交给人核对。
export function retryReasonFor({request,replies,file},events) {
  if (file || events.some(e=>e.role==='user' && e.seq>request.seq)) return
  if (replies.some(e=>e.files?.some(f=>f.kind==='video'||/^video\//i.test(f.mime)))) return
  const final=replies.findLast(e=>e.text?.trim())
  if (!final || final.isCommentary || final.isFinalReply===false ||
      (final.eventName && final.eventName!=='message.assistant')) return
  const body=final.text.trim()
  if(rejected(body))return
  const label=conclusion(body)
  if (label==='服务繁忙') return 'busy'
  if (label==='额度用尽') return 'exhausted'
}

const progressing=text=>/(?:^|[。！？；，,;!\n])\s*(?:本次|本轮|当前|现在|视频|任务)?(?:已重新提交|仍在(?:制作|生成)|正在(?:制作|生成)|生成中)/.test(text)
function conclusion(body){
  const lines=Array.from(body.matchAll(new RegExp(statusLine,'gm')))
  if(lines.length!==1||progressing(body))return
  const prefix=body.slice(0,lines[0].index)
  if((prefix.match(/^ *(?:\x60{3,}|~{3,})/gm)?.length??0)%2 ||
     /(?:示例|例如|举例|示范|格式如下|举个例子)[^。\n]*\s*$/u.test(prefix))return
  return lines[0][1].trim()
}

export function replyStatus(replies,stage,format='legacy') {
  if (!replies.length) return 'received'
  for (let i=replies.length-1;i>=0;i--) {
    const reply=replies[i]
    if(!reply.text?.trim())continue
    const text=reply.text.trim()
    if(progressing(text))return 'no_video'
    if(reply.isCommentary||reply.isFinalReply===false||(reply.eventName&&reply.eventName!=='message.assistant'))continue
    if(rejected(text)){
      const motion=/(?<!\d)96\s*(?:帧|frames)/i.test(text)
      stage('generate',motion?'Muse 参数校验未通过，本次工具提到 96 帧，请按制作会话中的实际要求调整素材，勿原样重投':'Muse 参数校验未通过，请查看制作会话并修正输入，勿原样重投')
      return 'failed'
    }
    const label=conclusion(text)
    if(!label&&statusLine.test(text))return 'no_video'
    const status=results.get(label)
    if(status) {
      stage('generate','Muse 返回'+label+'，未收到 MP4')
      return status
    }
    // 只有没有状态行约定的历史回执及外部稿，才需要兼容自然语言报告。
    if(format!=='legacy')continue
    if (/^制作失败[，。]/.test(text) && text.includes('Video generation is busy right now.')) {
      stage('generate','Muse 视频服务繁忙，本次制作失败，未收到 MP4')
      return 'failed'
    }
    const old=legacyReply(text,stage)
    if(old)return old
  }
  return 'no_video'
}

function legacyReply(text,stage) {
  // Muse 在收件确认中会复述「任何错误、超时或结果未知都会停止」。
  // 只把明确的本轮结果或工具返回值当作结束事件，正文提及错误词时继续查附件。
  for (const line of text.replace(/[`*]/g,'').split(/[。；;！？\n]/)) {
    const sentence=line.trim()
    const report = /^(?:(?:本次|当前)?(?:(?:视频)?(?:生成)?工具|接口)?(?:返回|报错|错误码|状态为))?[：:=\s]*(?:HTTP\s*)?(outcome_unknown|503|integrity_check_failed)\b/i.exec(sentence)
    const outcome = /^(?:现在|当前|目前|本次)?(?:视频)?(?:生成)?(结果(?:无法确认|未知|不确定)|已终止)/.exec(sentence)
    const match = report || outcome
    if (!match || /^(?:时|则|就|将|会|都)/.test(sentence.slice(match.index+match[0].length).trim())) continue
    stage('generate','Muse 回复中的状态为 '+match[1]+'，未收到 MP4')
    return /integrity_check_failed|已终止/i.test(match[1]) ? 'failed' : 'unknown'
  }
  if (/^(?:视频(?:生成)?额度已(?:用尽|耗尽)|video generation quota exhausted)[。.！!]?$/i.test(text))
    return 'exhausted'
  return null
}
