import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { accountKey, historySince, startVideoSession, VideoError } from '../video.mjs'
import { workspace, writeAtomic } from '../projects.mjs'
import { directory } from '../runs.mjs'
import { guidance, styles, template } from './styles.mjs'

const active=new Set()
const stopped=new Set(['failed','cancelled','aborted'])

function read(file) {
  if(!existsSync(file))return null
  try {
    const value=JSON.parse(readFileSync(file,'utf8'))
    if(!value.sessionId||!value.accountKey||!value.turns?.length)throw Error('invalid discussion')
    return value
  } catch(cause){throw new VideoError('无法读取草稿记录，请核对 drafts 下的讨论文件',{cause})}
}

function view(name,record) {
  if(!record)return {name,status:'empty',turns:[]}
  return {name,alias:record.alias,key:record.accountKey,status:record.status,
    turns:record.turns.map(({text,reply,style})=>({text,reply,...(style&&{style})}))}
}

// 讨论不传附件、文件名、账号信息和制作模板。收到的文字仅供阅读与编辑。
function message(root,input,marker) {
  const settings=styles(root)
  const direction=guidance(settings,input.style)
  const roles=input.roles||[]
  if(!Array.isArray(roles)||roles.some(role=>typeof role!=='string'))throw new VideoError('请核对素材用途')
  return [template(settings,'discuss'),direction,roles.length&&'待用素材用途\n'+roles.join('、'),
    '本轮想法\n'+JSON.stringify(input.text.trim()),'草稿编号 '+marker+'。仅返回文字，不执行操作。'].filter(Boolean).join('\n\n')
}

async function check(fleet,id,record,file) {
  const turn=record.turns.at(-1)
  const {events}=await historySince(fleet,id,record.sessionId,turn.baseline,100)
  const users=events.filter(e=>e.role==='user'&&e.seq>turn.baseline)
  if(!users.length)return
  if(users.length!==1||!users[0].text?.includes(turn.marker))throw new VideoError('草稿会话中有其他消息，请核对原会话')
  const responses=events.filter(e=>e.seq>users[0].seq&&e.role==='assistant'&&!e.isProactivePush)
  const reply=responses.find(e=>e.files?.length)||
    responses.find(e=>!e.isCommentary&&(e.isFinalReply||stopped.has(e.status)))
  if(!reply)return
  if(stopped.has(reply.status)||!reply.text?.trim()||reply.files?.length){
    record.status='failed'
    turn.reply='本轮未得到可用的纯文字方案，请检查 Muse 原会话。'
  } else {
    record.status='replied'
    turn.reply=reply.text.trim()
  }
  record.baseline=reply.seq
  writeAtomic(file,record)
}

export async function discuss(root,input,withAccount) {
  const {name,action,step}=input||{}
  const file=join(directory(join(workspace(root),'drafts'),name),'discussion.json')
  let record=read(file)
  if(action==='read')return view(name,record)
  if(active.has(file))throw new VideoError('本轮讨论正在处理，稍后请续查')
  const count=record?.turns.length||0
  if(action==='send'){
    if(typeof input.text!=='string'||!input.text.trim())throw new VideoError('请填写想法')
    if(step===count-1&&record?.turns.at(-1).text===input.text.trim())return view(name,record)
    if(step!==count)throw new VideoError('草稿已更新，请先查看最新讨论')
    if(record?.status==='pending')throw new VideoError('上一轮讨论仍在等待回复，请先续查')
    if(input.accountKey&&(record?record.accountKey!==input.accountKey:!input.alias))
      throw new VideoError('草稿账号不符，请核对原讨论')
  } else if(action==='check'){
    if(record?.status!=='pending')return view(name,record)
  } else throw new VideoError('未知草稿操作')

  const marker='D-'+randomUUID()
  const text=action==='send'?message(root,input,marker):null
  const selection={name,action,step:action==='send'?count:count-1,
    accountKey:record?.accountKey||input.accountKey,alias:record?.alias||input.alias||''}
  active.add(file)
  try {
    return await withAccount(selection,async(fleet,{id,alias})=>{
      if((selection.accountKey&&selection.accountKey!==accountKey(id))||(!record&&selection.alias&&selection.alias!==alias))
        throw new VideoError('讨论账号已变化，请核对原账号后重新选择')
      if(action==='check')await check(fleet,id,record,file)
      else {
        if(!record){
          const session=await startVideoSession(fleet,id,'创意讨论 · '+new Date().toLocaleString('zh-CN'))
          record={...session,accountKey:accountKey(id),turns:[]}
        }
        record.alias=alias
        record.status='pending'
        record.turns.push({marker,baseline:record.baseline,text:input.text.trim(),style:input.style})
        // 持久化之后才尝试发送一次，包括传输超时在内的所有待查状态都能原地恢复。
        writeAtomic(file,record)
        const result=await fleet.sendProtocolChat(id,{sessionId:record.sessionId,text})
        if(!result.sent||(result.sessionId&&result.sessionId!==record.sessionId))
          throw new VideoError('草稿发送状态待查，请续查原讨论')
      }
      return view(name,record)
    })
  } finally{active.delete(file)}
}
