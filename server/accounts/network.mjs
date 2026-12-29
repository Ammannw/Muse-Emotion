import { randomUUID } from 'node:crypto'
import { VideoError } from '../video.mjs'
import { studioFor, credentialKeys } from '../studio-adapter.mjs'

const presetKey = 'workbench-proxy-presets'

// 出口是可复用的地址簿。应用时写入原生代理设置，改名、换址或删除不会改写已有连接。
async function presets(fleet) {
  try {
    const raw = await fleet.prefs.vault.get?.(presetKey)
    if (raw === undefined) return []
    const rows = JSON.parse(raw)
    const valid = value => typeof value === 'string' && value.trim()
    if (Array.isArray(rows) && rows.every(row => valid(row?.id) && valid(row.name) && valid(row.url))) return rows
  } catch {
    throw new VideoError('无法读取代理出口，请检查本机凭据库')
  }
  throw new VideoError('本机代理出口记录不完整')
}

function selected(rows, id) {
  const row = rows.find(item => item.id === id)
  if (!row) throw new VideoError('代理出口已不存在，请刷新后重试')
  return row
}

export async function changePreset(fleet, {action, presetId, name, url}) {
  const rows = await presets(fleet)
  if (action === 'removeProxyPreset') {
    const row = selected(rows, presetId)
    await fleet.prefs.vault.set(presetKey, JSON.stringify(rows.filter(item => item !== row)))
    return {message:'出口已删除'}
  }
  if (typeof name !== 'string' || !name.trim()) throw new VideoError('请填写节点名称')
  name = name.trim()
  if (/\S+:\S*@/.test(name)) throw new VideoError('请将代理地址填写到地址栏')
  const old = presetId === undefined ? undefined : selected(rows, presetId)
  if (rows.some(row => row !== old && row.name === name)) throw new VideoError('节点名称已存在')
  const address = old && (url === undefined || url === '') ? old.url : proxyUpdate({mode:'static',url},fleet).proxyUrl
  const existing = rows.find(row => row !== old && row.url === address)
  if (existing) throw new VideoError('此地址已保存为「'+existing.name+'」，请编辑该出口')
  if (old) Object.assign(old,{name,url:address})
  else rows.push({id:randomUUID(),name,url:address})
  await fleet.prefs.vault.set(presetKey,JSON.stringify(rows))
  return {message:old?'出口已更新':'出口已添加'}
}

export function defaultProxy(fleet) {
  const settings = fleet.proxyPrefs.value
  const mode = settings?.mode ?? 'direct'
  const display = mode === 'direct' ? '直连' : studioFor(fleet).proxy.sanitizeProxyDisplay(
    mode === 'clash' ? settings.clashProxyUrl : settings.staticProxyDisplay)
  return { mode, display }
}

export async function proxySnapshot(studio) {
  const {fleet} = studio
  const accounts = new Map()
  const defaults = {...defaultProxy(fleet),presets:[]}
  try {
    const rows = await presets(fleet)
    if (!rows.length) return {defaults,accounts}
    const {sanitizeProxyDisplay}=studioFor(fleet).proxy
    defaults.presets = rows.map(({id,name,url})=>({id,name,display:sanitizeProxyDisplay(url)}))
    // 相同端口可以有不同协议和认证信息，不能用脱敏后的地址识别节点。
    const byUrl = new Map(rows.map(row => [row.url,row]))
    if (defaults.mode !== 'direct') {
      const {proxyUrl} = await fleet.proxyPrefs.resolveEffective('inherit')
      defaults.presetId = byUrl.get(proxyUrl)?.id
    }
    const modes = new Map(studio.accountInfo().map(a=>[a.alias,a.proxyMode]))
    for (const {alias,id} of studio.accounts()) {
      const mode = modes.get(alias)
      if (mode !== 'static' && mode !== 'clash') continue
      const row = byUrl.get(await fleet.prefs.vault.get(credentialKeys(fleet,id).proxy))
      if (row) accounts.set(alias,{proxyName:row.name,presetId:row.id})
    }
  } catch(error) {
    // 名称匹配异常不能阻塞整个账号库，写出口时仍需完整读出原记录。
    defaults.presetIssue = error instanceof VideoError ? error.message : '无法核对代理出口，请检查本机凭据库'
  }
  return {defaults,accounts}
}

export function proxyUpdate({ mode, url },fleet) {
  const api=studioFor(fleet)
  if (!api.shared.AccountProxyMode.safeParse(mode).success) throw new VideoError('请选择代理方式')
  if (mode === 'direct' || mode === 'inherit') return { mode }
  if (typeof url !== 'string' || !url.trim()) throw new VideoError('请填写代理地址')
  try { return { mode, proxyUrl: api.proxy.normalizeProxyUrl(url).fullUrl } }
  catch { throw new VideoError('代理地址无效，请使用 HTTP、HTTPS 或 SOCKS5 地址') }
}

export async function resolveProxy(fleet, input) {
  if (typeof input.mode === 'string' && input.mode.startsWith('preset:')) {
    const {url} = selected(await presets(fleet),input.mode.slice('preset:'.length))
    return proxyUpdate({mode:'static',url},fleet)
  }
  return proxyUpdate(input,fleet)
}

// 只计算本次登录的网络计划。旧模式由账号库解析，验证成功前不改已有设置。
export async function loginNetwork(fleet, id, input) {
  const update = input.mode ? await resolveProxy(fleet,input) : undefined
  if (update?.proxyUrl) return {update, url:update.proxyUrl}
  const mode = update?.mode ?? (await fleet.protocolInfo(id)).proxyMode
  const { proxyUrl } = await fleet.proxyPrefs.resolveEffective(mode, id)
  return {update, url:proxyUrl}
}

export function browserNetwork(url,api=studioFor()) {
  if (!url) return {args:['--no-proxy-server']}
  const proxy = api.proxy.parsePlaywrightProxy(url)
  if (proxy.server.startsWith('socks5://') && (proxy.username || proxy.password))
    throw new VideoError('登录浏览器不支持带用户名或密码的 SOCKS5，请使用 HTTP、HTTPS 或无认证的 SOCKS5 地址')
  return {proxy}
}
