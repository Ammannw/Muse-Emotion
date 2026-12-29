import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { VideoError } from './video.mjs'
import { privateLogin } from './accounts/private-login.mjs'
import { withLoginSignal } from './connection/bridges.mjs'
import { changePreset, defaultProxy, resolveProxy, loginNetwork } from './accounts/network.mjs'
import { credentialKeys, markDisconnected, renameAccount, studioFor } from './studio-adapter.mjs'

export { defaultProxy, markDisconnected }

function nameOf(value) {
  if (typeof value !== 'string' || !value.trim()) throw new VideoError('请填写账号别名')
  return value.trim()
}

async function removeLocal({ fleet, dir }, id) {
  await fleet.removeAccount(id)
  // 原生清理允许忽略文件占用。发现残留时明确告知，不把它当作移除成功。
  for (const key of Object.values(credentialKeys(fleet,id))) {
    const base = join(dir, 'vault', key)
    if (existsSync(base + '.vault') || existsSync(base + '.dpapi'))
      throw new VideoError('账号已移除，但本地加密凭据清理失败，请检查文件占用')
  }
  if (fleet.protocol.browser.hasProfile(id))
    throw new VideoError('账号已移除，但登录窗口资料清理失败，请检查浏览器占用')
}

async function login(studio, id, input) {
  const { fleet } = studio
  const {signal} = input
  if (signal?.aborted) throw new VideoError('已取消登录')
  const {update, url} = await loginNetwork(fleet, id, input)
  const open = studio.privateLogin ?? privateLogin
  const verify = (cookie,expiresAt,stop) => withLoginSignal(stop ?? signal, () =>
    fleet.protocol.importCookie(id, {cookie, proxy:update}, 'browser', expiresAt))
  await open(url, signal, verify, {login:input.login,api:studioFor(fleet)})
  if (signal?.aborted && input.action === 'add') throw new VideoError('已取消登录')
  await markDisconnected(fleet, id)
}

async function change(studio, input) {
  const { fleet } = studio
  if (input?.action === 'saveProxyPreset' || input?.action === 'removeProxyPreset') return changePreset(fleet,input)
  if (input?.action === 'defaultProxy') {
    // 代理地址可能带认证字段，统一交由原生加密库保存。
    const {mode, proxyUrl} = await resolveProxy(fleet,input)
    if (mode !== 'direct' && mode !== 'static') throw new VideoError('请选择直连或指定默认代理地址')
    await fleet.proxyPrefs.save({mode, staticProxyUrl:proxyUrl})
    return {message:'默认代理已更新',defaultProxy:defaultProxy(fleet)}
  }
  if (!['login','add','rename','proxy','remove'].includes(input?.action)) throw new VideoError('不支持的账号操作')
  if (Object.hasOwn(input,'cookie') || (input.method !== undefined && input.method !== 'browser'))
    throw new VideoError('请使用工作台打开的无痕窗口登录')
  const alias = nameOf(input?.alias)
  const list = studio.accounts()
  const account = list.find(a => a.alias === alias)
  if (input.action === 'add') {
    if (account) throw new VideoError('这个别名已存在，请更换别名或重新登录原账号')
    const { accountId } = await fleet.create({ name: alias, tags: [], driver: 'protocol' })
    try { await login(studio, accountId, input) }
    catch (error) {
      await removeLocal(studio, accountId)
      throw error
    }
    return { alias, message: '账号已添加' }
  }
  if (!account) throw new VideoError('找不到该账号，请刷新账号列表')
  const { id } = account
  switch (input.action) {
    case 'login':
      await login(studio, id, input)
      return { alias, message: '登录已更新' }
    case 'rename': {
      const next = nameOf(input.newAlias)
      if (list.some(a => a.id !== id && a.alias === next)) throw new VideoError('这个别名已存在')
      await renameAccount(fleet,id,next)
      return { alias: next, message: '别名已更新' }
    }
    case 'proxy':
      await fleet.updateAccountProxy(id, await resolveProxy(fleet,input))
      return { alias, message: '代理已更新' }
    case 'remove':
      await removeLocal(studio, id)
      return { alias, message: '已从本机移除账号' }
  }
}

// 底层错误可能含路径、代理口令或网关返回内容。
export async function manage(studio, input) {
  try { return await change(studio, input) }
  catch (error) {
    if (error instanceof VideoError) throw error
    if (input?.signal?.aborted && (error.name === 'AbortError' || error.code === 'BRIDGE_CLOSED'))
      throw new VideoError('已取消登录')
    if (error.code === 'ACCOUNT_MISMATCH') throw new VideoError('登录身份与原账号不一致，请核对账号')
    if (input?.action === 'login' || input?.action === 'add')
      throw new VideoError('登录失败，请检查登录信息、网络和代理')
    throw new VideoError('账号操作失败，请检查账号库和代理设置')
  }
}
