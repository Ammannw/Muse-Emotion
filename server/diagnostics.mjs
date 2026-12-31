import { appendFileSync, lstatSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { VideoError } from './video-error.mjs'
import { authExpired, network } from './connection/bridges.mjs'

// 只登记静态操作类别。路径参数、请求内容和错误原文不写入文件。底层错误码保留，
// 便于区分超时、网关断开、登录失效和桥接进程退出。
const scenes = {
  general: ['工作台','操作失败，请查看历史诊断'],
  disconnect: ['后台断开','工作台服务已断开，请重新打开工作台并续查原任务'],
  startup: ['后台启动','工作台启动失败，请检查运行组件和工作区'],
  shutdown: ['后台退出','工作台退出时发生错误，请检查本地工作区'],
  connection: ['后台连接','后台连接失败，请查看历史诊断'],
  tracking: ['后台查询','后台查询失败，请核对任务状态后续查'],
  state: ['工作台状态','读取工作台状态失败，请检查本地设置和任务记录'],
  accounts: ['账号管理','账号操作失败，请检查工作台组件和登录状态'],
  control: ['连接与任务','操作失败，请检查连接和任务状态'],
  diagnostics: ['历史诊断','读取历史诊断失败，请检查本地记录'],
  projects: ['作品','读取作品失败，请检查本地作品档案'],
  notes: ['作品记录','更新作品记录失败，请检查本地作品档案'],
  styles: ['风格设置','读写风格设置失败，请检查本地设置'],
  input: ['素材','读取素材失败，请检查本地文件'],
  'creation-preview': ['创作方案','预览创作方案失败，请检查素材和风格设置'],
  drafts: ['草稿','草稿读写失败，请检查本地存储'],
  discussion: ['讨论','讨论失败，请检查会话状态'],
  jobs: ['提交视频','提交视频时出错，请先核对任务回执，避免重复提交'],
  import: ['导入','导入视频失败，请检查素材和本地空间'],
  review: ['审片','审片失败，请检查原片和本地空间'],
  video: ['原片','读取原片失败，请检查本地视频文件'],
  clip: ['剪辑','读取剪辑信息失败，请检查原片'],
  preview: ['预览','预览失败，请检查原片和剪辑设置'],
  export: ['导出','导出失败，请检查原片、剪辑设置和本地空间'],
  gif: ['动图','读取动图失败，请检查本地导出文件'],
  adopt: ['成品','设为成品失败，请检查导出文件和作品档案']
}
const routes = new Map([
  ['jobs/free','jobs'], ['jobs/deliver','jobs'], ['production-session','tracking'], ['accounts/recheck','accounts'], ['character','input'], ['characters','input'], ['sheet','review']
])
function sceneFor(url) {
  const path = url.split('?',1)[0]
  if (path.startsWith('/api/video/')) return 'video'
  const name = path.startsWith('/api/') ? path.slice(5) : ''
  return routes.get(name) ?? (Object.hasOwn(scenes,name) ? name : 'general')
}

const reasons = {
  space: ['空间不足','本地空间不足'],
  access: ['读写受限','本地文件无法读写'],
  missing: ['文件缺失','找不到所需的本地文件或组件'],
  busy: ['文件被占用','请关闭占用文件的程序后重试'],
  format: ['数据格式异常','请检查数据格式'],
  url: ['地址无效','请检查请求地址'],
  connection: ['连接异常','连接中断'],
  notFound: ['云端未找到','Muse 未找到对应记录或附件'],
  unknown: ['意外错误']
}
function reason(error) {
  switch (error?.code) {
    case 'ENOSPC': return 'space'
    case 'EACCES': case 'EPERM': case 'EROFS': return 'access'
    case 'ENOENT': case 'ERR_MODULE_NOT_FOUND': return 'missing'
    case 'EBUSY': return 'busy'
  }
  if (error instanceof SyntaxError) return 'format'
  if (error instanceof URIError) return 'url'
  return 'unknown'
}

function safeField(value, max=80) {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return /^[A-Za-z0-9_.:-]{1,80}$/.test(text) ? text.slice(0,max) : undefined
}

// 只接收桥接器的定型状态后缀。账户、任务只保留可在不同记录间对照的摘要。
export function traceRef(value) {
  if(typeof value==='string' && value)return createHash('sha256').update(value).digest('hex').slice(0,16)
}

export function diagnosticFields(input){
  const result={}
  for(const key of ['taskRef','accountRef','nextAccountRef']){
    if(typeof input[key]==='string'&&/^[a-f0-9]{16}$/.test(input[key]))result[key]=input[key]
  }
  if(typeof input.connected==='boolean')result.connected=input.connected
  if(Number.isInteger(input.httpStatus)&&input.httpStatus>=100&&input.httpStatus<=599)result.httpStatus=input.httpStatus
  if(['cache','failed','verifying','sent','unconfirmed','paused','received','stopped'].includes(input.outcome))result.outcome=input.outcome
  return result
}

export function failureMetadata(error, context={}) {
  const cause = error instanceof VideoError ? error.cause : error
  const httpStatus=cause?.httpStatus??Number(/\(status=(\d{3})\)$/.exec(cause?.message)?.[1])
  const metadata=diagnosticFields({...context,httpStatus,
    taskRef:traceRef(context.task),accountRef:traceRef(context.accountId)})
  const code = safeField(cause?.code ?? error?.code)
  const name = safeField(cause?.name ?? error?.name)
  const operation = safeField(context.operation)
  const stage = safeField(context.stage)
  if (code) metadata.code = code
  if (name) metadata.errorName = name
  if (operation) metadata.operation = operation
  if (stage) metadata.stage = stage
  if (Number.isSafeInteger(context.retryAttempt) && context.retryAttempt >= 0)
    metadata.retryAttempt = context.retryAttempt
  return metadata
}

function expected(error) {
  if(error?.code==='GATEWAY_ERROR' && (error.httpStatus===404||/\(status=404\)$/.test(error.message)))
    return 'Muse 网关找不到请求的记录或附件（404）'
  if (error?.code === 'GATEWAY_ERROR') return 'Muse 网关未完成请求，请核对原账号和会话后重试'
  if (error?.code === 'DOWNLOAD_IDLE') return '下载超时，60 秒未收到新数据'
  if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR') return '操作已取消'
  if (error && authExpired(error)) return '登录已失效，请在账号页重新登录'
  if (network.has(error?.code)) return '连接中断，请检查网络或代理'
  switch (error?.code) {
    case 'ACCOUNT_MISMATCH': return '登录身份与原账号不一致，请换回原账号或添加新账号'
    case 'RATE_LIMITED': return '请求频繁，请稍后重试'
    case 'STUDIO_MISSING': return '请在账号页添加账号'
    case 'STUDIO_BUSY': return '账号库正在使用，请结束其他工作台的连接后重试'
  }
}

export function explanation(error) {
  if (error instanceof VideoError) return error.message
  return expected(error) ?? reasons[reason(error)][1] ?? scenes.general[1]
}

const maxBytes = 64 * 1024
const current = 'diagnostics.jsonl', previous = 'diagnostics.previous.jsonl'
function logSize(file) {
  const stat = lstatSync(file,{throwIfNoEntry:false})
  if (!stat) return 0
  if (!stat.isFile()) throw Error('诊断记录必须是普通文件')
  return stat.size
}

function messageFor(scene,kind) {
  const [label, fallback] = scenes[scene]
  const detail = reasons[kind][1]
  return detail ? label+'失败，'+detail : fallback
}

// 同一异常经连接层上抛到 HTTP 时，沿用已经记录的现场和提示。
const recorded=new WeakMap()
export function reportFailure(root,scene,error,context={}) {
  if (typeof scene!=='string' || !Object.hasOwn(scenes,scene)) scene = 'general'
  const business = error instanceof VideoError
  const cause = business ? error.cause : error
  if (business && !cause) return error.message
  const known = expected(cause)
  const tracking=scene==='tracking' && context.operation
  if (known && !tracking && !network.has(cause?.code) && cause?.code!=='GATEWAY_ERROR') return business ? error.message : known
  const metadata=failureMetadata(error,context)
  const kind=metadata.httpStatus===404?'notFound':known?'connection':reason(cause)
  const message = business ? error.message : known ?? messageFor(scene,kind)
  try {
    mkdirSync(root,{recursive:true})
    const file = join(root,current)
    const line = JSON.stringify({at:new Date().toISOString(),scene,kind,...metadata})+'\n'
    if (logSize(file)+Buffer.byteLength(line)>maxBytes) renameSync(file,join(root,previous))
    appendFileSync(file,line,{mode:0o600})
    if(context.operation && error instanceof Error)recorded.set(error,message)
    return message
  } catch {
    return message+'（本地诊断记录写入失败，请检查 runs 目录）'
  }
}

export function httpFailure(root,url,error) {
  const status = error instanceof VideoError ? 409 :
    error instanceof SyntaxError || error instanceof URIError ? 400 :
    error?.code==='ENOENT' ? 404 : 503
  const previous=recorded.get(error)
  recorded.delete(error)
  return {
    status,
    error: previous ?? reportFailure(root,sceneFor(url),error),
    code: ['STUDIO_MISSING','MEDIA_REQUIRED'].includes(error?.code) ? error.code : undefined
  }
}

// 日志可能被手工修改或中途截断。重新构造摘要，不直接回传文件里的任何文案。
export function recentFailures(root) {
  const rows = []
  let damaged = false
  for (const file of [join(root,current),join(root,previous)]) {
    try {
      const size = logSize(file)
      if (!size) continue
      if (size>maxBytes) { damaged = true; continue }
      for (const line of readFileSync(file,'utf8').split('\n').reverse()) {
        if (!line.trim()) continue
        try {
          const item=JSON.parse(line)
          const {at,scene,kind,code,errorName,operation,stage,retryAttempt} = item
          if (typeof at!=='string' || new Date(at).toISOString()!==at ||
            typeof scene!=='string' || !Object.hasOwn(scenes,scene) ||
            typeof kind!=='string' || !Object.hasOwn(reasons,kind)) {
            damaged = true
            continue
          }
          const row = {at,scene:scenes[scene][0],kind:reasons[kind][0],message:messageFor(scene,kind),...diagnosticFields(item)}
          if (safeField(code)) {
            row.code=code
            if(kind==='connection'||kind==='notFound')row.message=expected(row) ?? row.message
          }
          if (safeField(errorName)) row.errorName = errorName
          if (safeField(operation)) row.operation = operation
          if (safeField(stage)) row.stage = stage
          if (Number.isSafeInteger(retryAttempt) && retryAttempt >= 0) row.retryAttempt = retryAttempt
          rows.push(row)
        } catch { damaged = true }
      }
    } catch { damaged = true }
  }
  const latest = rows.slice(0,20)
  if (damaged) latest.push({at:null,scene:'本地诊断',kind:'记录异常',message:'部分诊断记录损坏或无法读取，请检查 runs 目录'})
  return latest
}

// 单任务诊断只读本次目录。旧记录没有操作码时仍保留时间和阶段。
export function taskDiagnostics(dir){
  const issues=[],warnings=[],routing=[]
  let lines
  try{lines=readFileSync(join(dir,'issues.jsonl'),'utf8').split(/\r?\n/)}
  catch(error){
    if(error.code==='ENOENT')return {issues,warnings}
    throw new VideoError('无法读取此任务的故障记录',{cause:error})
  }
  for(const [index,line] of lines.entries()){
    if(!line.trim())continue
    try{
      const item=JSON.parse(line)
      if(!safeField(item.stage)||new Date(item.at).toISOString()!==item.at)throw Error('invalid')
      const {at,stage,code,operation,retryAttempt}=item
      if(stage==='routing'){
        if(!['busy','exhausted','auth'].includes(item.reason)||!diagnosticFields(item).outcome)throw Error('invalid routing')
        routing.push({at,reason:item.reason,...diagnosticFields(item)})
        continue
      }
      issues.push({at,stage,...diagnosticFields(item),code:safeField(code),operation:safeField(operation),
        retryAttempt:Number.isSafeInteger(retryAttempt)?retryAttempt:undefined})
    }catch{warnings.push('第 '+(index+1)+' 行故障记录格式异常')}
  }
  return {issues,warnings,...(routing.length&&{routing})}
}
