import {diagnosticFields} from './diagnostics.mjs'
import {rm} from 'node:fs/promises'
import {writeUpload} from './ingest.mjs'
import { rmdirSync,appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { VideoError } from './video.mjs'

export const pending = new Set(['unconfirmed', 'received', 'no_video', 'verifying'])
const read = path => JSON.parse(readFileSync(path, 'utf8'))

export function directory(root, name) {
  if (typeof name !== 'string' || !name || /[\\/:*?"<>|\x00-\x1f]|[. ]$/.test(name) || name === '..')
    throw new VideoError('任务目录名无效')
  const dir = join(root, name)
  if (existsSync(dir) && !lstatSync(dir).isDirectory()) throw new VideoError('任务目录不可用')
  return dir
}

export function receipt(dir) {
  try {
    const data = read(join(dir, 'receipt.json'))
    if (!data.marker || !data.sessionId || !Number.isInteger(data.baseline)) throw new Error('incomplete')
    return data
  } catch (cause) { throw new VideoError('回执不完整，请核对原会话', { cause }) }
}

export function progress(dir, status, stage, message, retryReason) {
  const dest = join(dir, 'watch.json')
  const tmp = dest + '.' + randomUUID()
  const watcher = pending.has(status) ? process.pid : undefined
  writeFileSync(tmp, JSON.stringify({ status, stage, message, retryReason, watcher, at: new Date().toISOString() }), { flag: 'wx' })
  renameSync(tmp, dest)
}

// 独立运行的 inspect 看不到提交者的内存状态。信号 0 仅检查进程是否存在。
// 旧回执缺少进程信息时保持上次查询结果，避免把没有证据解释为暂停。
function watcherAlive(pid, active) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return null
  if (pid===process.pid && active!==undefined) return false
  try { process.kill(pid, 0); return true }
  catch (e) {
    if (e.code==='ESRCH') return false
    if (e.code==='EPERM') return null
    throw e
  }
}

// 记录故障阶段及可公开的说明。错误码和重试次数用于排障，禁止写入上游原文、
// 会话标识、账号资料或本机路径。
export function incident(dir, stage, reason, details={}) {
  const item = { at: new Date().toISOString(), stage, reason, ...diagnosticFields(details) }
  for (const key of ['code','operation']) {
    const value = details[key]
    if (typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(value)) item[key] = value
  }
  if (Number.isSafeInteger(details.retryAttempt) && details.retryAttempt >= 0)
    item.retryAttempt = details.retryAttempt
  try {
    mkdirSync(dir, { recursive: true })
    appendFileSync(join(dir, 'issues.jsonl'), JSON.stringify(item) + '\n')
  } catch (cause) {
    throw new VideoError('无法写入故障记录，请检查 runs 目录', { cause })
  }
}

// 只从当前项目的真实回执整理列表。旧任务不会在打开页面时自动访问 Muse。
export function jobs(root, active, observe) {
  observe?.file(root)
  if (!existsSync(root)) return []
  const activeSet = active instanceof Set ? active : Array.isArray(active) ? new Set(active) :
    active == null ? undefined : new Set([active])
  const rows = []
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const name = entry.name
    const dir = join(root, name)
    const file=join(dir,'receipt.json')
    observe?.file(file)
    if (!existsSync(file)) continue
    try {
      const r = read(file)
      if (!r.marker && !r.started) continue // 旧资料归档
      if (!r.marker || !r.sessionId || !Number.isInteger(r.baseline)) throw new VideoError('回执不完整')
      const path = join(dir, 'watch.json')
      observe?.file(path)
      const report = existsSync(path) ? read(path) : {}
      const media = join(dir, 'original.mp4')
      observe?.file(media)
      const hasVideo = existsSync(media) && lstatSync(media).isFile() && lstatSync(media).size > 0
      let status = report.status || 'unchecked'
      const isActive = activeSet?.has(name) ?? false
      const tracking = isActive ? true : pending.has(status) ? watcherAlive(report.watcher,activeSet) : false
      if (!isActive && pending.has(status))
        observe?.check(()=>watcherAlive(report.watcher,activeSet)===tracking)
      if (!report.status && hasVideo) status = 'downloaded'
      else if (!hasVideo && status === 'downloaded') status = 'missing'
      else if (tracking===false && pending.has(status)) {
        status = 'paused'
        report.message=['本机跟踪已中断，请从原任务续查，勿重复提交',report.message].filter(Boolean).join(' · ')
      }
      else if (!report.status) {
        const final=join(dir, 'final-check.json')
        observe?.file(final)
        if (existsSync(final) && read(final).error==='outcome_unknown') status='unknown'
      }
      rows.push({ name, deliveryRoot:r.deliveryRoot, replaces:r.replaces, retryReason:report.retryReason, title: r.title || name, alias: r.alias, started: r.started,
        status, stage: report.stage, message: report.message, hasVideo, tracking, checked:report.at })
    } catch {
      rows.push({ name, title: name, status: 'invalid', message: '本地记录无法读取' })
    }
  }
  return rows.sort((a, b) => Number(activeSet?.has(b.name) ?? false) - Number(activeSet?.has(a.name) ?? false) ||
    String(b.started || '').localeCompare(String(a.started || '')))
}

// 浏览器与 CLI 只传文件内容。文件名用于上传，不作为本机路径。
export async function stageForm(root, form) {
  const prompt = String(form.get('prompt') || '').trim()
  const name = form.get('name') || new Date().toISOString().slice(0, 10) + '-' + randomUUID()
  const dir = directory(root, name)
  const title = String(form.get('title') || '').trim() || '视频 ' + new Date().toLocaleString('zh-CN')
  const alias = String(form.get('alias') || '').trim()
  if (!prompt) throw new VideoError('请填写提示词')
  const files = form.getAll('files')
  for (const f of files) {
    if (!(f instanceof File) || !f.size || !f.name || /[\\/\x00-\x1f]/.test(f.name) ||
        !/^(image|video)\//.test(f.type)) throw new VideoError('请检查图片或视频格式')
  }
  if (existsSync(join(dir, 'receipt.json'))) throw new VideoError('已有回执，请续查原任务')
  const input = join(dir, 'input', randomUUID())
  mkdirSync(input, { recursive: true })
  const plan = { alias, title, prompt: join(input, 'prompt.txt'), inputs: [] }
  async function rollback(){
    if(existsSync(join(dir,'receipt.json')))return
    await rm(input,{recursive:true,force:true})
    for(const parent of [join(dir,'input'),dir]){
      try {rmdirSync(parent)}
      catch(error){if(!['ENOTEMPTY','ENOENT','EEXIST'].includes(error.code))throw error}
    }
  }
  try {
    writeFileSync(plan.prompt,prompt,{flag:'wx'})
    for(const f of files){
      const path=join(input,String(plan.inputs.length+1))
      await writeUpload(f,path)
      plan.inputs.push({name:f.name,mime:f.type,path})
    }
    return {name,plan,rollback}
  } catch(error){await rollback();throw error}
}
