import { existsSync, linkSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'

const filename = 'submitted_prompt.txt'
const unverified = reason => ({ status: 'unverified', reason })

function publish(path, content, replace = false) {
  const tmp = path + '.' + randomUUID() + '.part'
  try {
    writeFileSync(tmp, content, { flag: 'wx', flush: true })
    if (replace) renameSync(tmp, path)
    else linkSync(tmp, path)
  } finally { if (existsSync(tmp)) unlinkSync(tmp) }
}

// Muse CLI 的 media_path 会解码一次。校验解码后的工作区路径，不接受域名或任意外链。
function workspaceFile(path) {
  if (typeof path !== 'string') return false
  let decoded
  try { decoded = decodeURIComponent(path) } catch { return false }
  if (!/^(?:sandbox:\/\/|\/media\/raw\/|\/?)workspace\//.test(path)) return false
  const parts = decoded.slice(decoded.indexOf('workspace/') + 'workspace/'.length).split('/')
  return parts.at(-1) === filename && parts.every(s =>
    s && s !== '.' && s !== '..' && !/[\\%:?#\x00-\x1f]/.test(s))
}

async function retrieve(fleet, id, { request, replies }, dest) {
  const files = replies.flatMap(r => r.files).filter(f =>
    f.name === filename || f.path?.endsWith('/' + filename))
  if (!files.length) return unverified('本轮没有提交提示词附件')
  const { path } = files[0]
  if (!workspaceFile(path) || files.some(f => f.path !== path) ||
      request.files.some(f => f.path === path || f.name === filename))
    return unverified('无法确认唯一的工作区提示词附件')

  let data
  try {
    data = await fleet.protocolMedia(id, path, 'text/plain')
    // Studio 的媒体缓存按账号和路径索引。不同任务可能使用同一文件名。
    if (data.cached) {
      const fresh = await fleet.protocol.peerCall(id, 'media.fetch', { path, mime: 'text/plain' }, 45_000)
      data = { ...fresh, buffer: Buffer.from(fresh.base64, 'base64') }
    }
  } catch { return unverified('无法读取本轮提示词附件') }
  const { buffer, size } = data
  if (!Buffer.isBuffer(buffer) || (size != null && size !== buffer.length) ||
      files.some(f => f.byteLen != null && f.byteLen !== buffer.length))
    return unverified('提示词附件字节数不符')
  let text
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(buffer) }
  catch { return unverified('提示词附件不是有效的 UTF-8 文本') }
  if (!text.trim() || text.includes('\0')) return unverified('提示词附件为空或包含二进制内容')
  publish(dest, buffer)
  return { status: 'captured', reason: '已取回本轮 Muse 回复的提交稿附件，模型实际用词仍以制作记录为准', bytes: buffer.length }
}

// 取证失败不能把已下载的原片变成失败任务。保留既存提交稿及历史核验记录。
export async function capturePrompt(fleet, id, turn, dir) {
  const dest = join(dir, filename)
  const report = join(dir, 'evidence.json')
  try {
    if (existsSync(dest)) return
    const prior = existsSync(report)
    if (prior && JSON.parse(readFileSync(report, 'utf8')).status !== 'unverified') return
    const result = await retrieve(fleet, id, turn, dest)
    publish(report, JSON.stringify({ ...result, checked: new Date().toISOString() }, null, 2), prior)
  } catch {
    return '提交提示词取证未完成，请核对本地文件和记录'
  }
}
