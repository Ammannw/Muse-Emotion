import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { accountDir, runtime, python } from './paths.mjs'
import { AccountBridges, assertGatewayReady } from './connection/bridges.mjs'

// 组件和依赖都从同一份 Studio 解析。只在实际使用时加载登录窗口和凭据模块。
export function studioComponents(root=join(runtime,'studio')) {
  const home=resolve(root)
  const load=createRequire(join(home,'apps/server/package.json'))
  return {
    home,
    get Fleet(){return load('./dist/core/fleet.js').Fleet},
    get BridgePool(){return load('./dist/drivers/muse/bridge.js').BridgePool},
    get acquireDirLock(){return load('./dist/core/lock.js').acquireDirLock},
    get protocol(){return load('./dist/drivers/muse/protocol.js')},
    get proxy(){return load('./dist/drivers/muse/proxy.js')},
    get cookies(){return load('./dist/drivers/muse/cookies.js')},
    get browser(){return load('./dist/drivers/muse/browser.js')},
    get vault(){return load('./dist/vault/index.js')},
    get shared(){return load('@muse/shared')},
    get chromium(){return load('playwright-core').chromium}
  }
}

const bundled=studioComponents()
const bindings=new WeakMap()
export const studioFor=fleet=>bindings.get(fleet)??bundled

// 打包时核对实际会用到的上游导出，无需打开账号库、浏览器或网关。
export function verifyStudio(root) {
  const api=studioComponents(root)
  const required={
    'Fleet':api.Fleet, 'BridgePool':api.BridgePool, 'acquireDirLock':api.acquireDirLock,
    'museCookieVaultKey':api.protocol.museCookieVaultKey,
    'accountProxyVaultKey':api.proxy.accountProxyVaultKey, 'normalizeProxyUrl':api.proxy.normalizeProxyUrl,
    'sanitizeProxyDisplay':api.proxy.sanitizeProxyDisplay, 'parsePlaywrightProxy':api.proxy.parsePlaywrightProxy,
    'discoverSystemBrowser':api.browser.discoverSystemBrowser, 'normalizeMuseCookies':api.cookies.normalizeMuseCookies,
    'sanitizeChildEnv':api.vault.sanitizeChildEnv, 'AccountProxyMode.safeParse':api.shared.AccountProxyMode?.safeParse,
    'chromium.launch':api.chromium?.launch
  }
  for(const [name,fn] of Object.entries(required))
    if(typeof fn!=='function')throw Error('Studio 组件接口缺失，请检查构建版本（'+name+'）')
}

export function credentialKeys(fleet,id) {
  const {protocol,proxy}=studioFor(fleet)
  return {cookie:protocol.museCookieVaultKey(id),proxy:proxy.accountProxyVaultKey(id)}
}

export function markDisconnected(fleet, id, needsLogin = false) {
  return fleet.db.write(() => fleet.db.run(
    'UPDATE account_state SET connection=? WHERE accountId=?',
    needsLogin ? 'auth_required' : 'unavailable', id), true)
}

export function renameAccount(fleet,id,alias) {
  return fleet.db.write(() => fleet.db.run('UPDATE accounts SET name=? WHERE accountId=?', alias, id), true)
}

export async function openStudio(root, { parallel = false } = {}) {
  const api = root ? studioComponents(root) : bundled
  const {home}=api
  const dir = root ? join(home,'data') : accountDir
  if (root && !existsSync(join(dir, 'fleet.db')))
    throw Object.assign(Error('未找到 Muse Studio 账号库'), { code: 'STUDIO_MISSING' })
  const { Fleet, BridgePool, acquireDirLock } = api
  const resources = new AsyncDisposableStack()
  try {
    const lock = acquireDirLock(dir)
    resources.defer(() => lock.release())
    const bridge = new AccountBridges(() => new BridgePool({
      pythonBin: python,
      scriptPath: fileURLToPath(new URL('../tools/session_bridge.py', import.meta.url)),
    }), parallel)
    const fleet = new Fleet({ dir, seed: false, background: false, bridge })
    // 只有随工作台部署的协议进程具备分段读取能力。普通 Studio 的 peerCall 不等于支持。
    fleet.videoRequest = (id, method, params) =>
      fleet.protocol.peerCall(id, method, params, method === 'video.open' ? 90_000 : 15_000)
    bindings.set(fleet,api)
    bridge.identity = id => fleet.db.one('SELECT remoteIdentity FROM protocol_accounts WHERE accountId=?',id)?.remoteIdentity
    // Fleet.start 会恢复其他任务，Fleet.close 会终止现有群聊。只管理本实例的资源。
    resources.defer(() => fleet.db.close())
    resources.defer(() => fleet.hub.close())
    resources.defer(() => fleet.mock.close())
    resources.defer(() => fleet.prefs.vault.close?.())
    resources.defer(() => fleet.protocol.close())
    resources.defer(() => fleet.dispatch.close())
    await fleet.prefs.load()
    await fleet.proxyPrefs.load()

    function accounts() {
      if (resources.disposed) throw Error('Studio 已关闭')
      return fleet.accounts().filter(a => a.driver === 'protocol')
    }
    async function probe(slot, timeoutMs) {
      // 当前 Studio 构建的 peerCall 封装账号凭据和代理，直接调用只读网关。
      // vm.health 不读取会话缓存，不发送聊天，也不自动启动 Studio 的账号巡检。
      const result = await fleet.protocol.peerCall(slot.id, 'vm.health', {}, timeoutMs)
      if (bridge.current(slot.id) !== slot) throw Error('连接已更换')
      assertGatewayReady(result)
    }
    let closing
    return {
      fleet, dir, home,
      accounts: () => accounts().map(a => ({ alias: a.name, id: a.accountId })),
      accountInfo: () => accounts().map(a => ({
        alias:a.name,needsLogin:a.connection==='auth_required',
        proxyMode:fleet.db.one('SELECT proxyMode FROM protocol_accounts WHERE accountId=?',a.accountId)?.proxyMode || 'inherit'
      })),
      async warm(id) {
        const account = accounts().find(a => a.accountId === id)
        if (!account) throw Error('找不到该 Muse 账号')
        if (account.connection === 'auth_required')
          throw Object.assign(Error('请重新登录此账号'), { code: 'AUTH_EXPIRED' })
        const slot = bridge.select(id)
        try {
          await probe(slot, 35_000)
        } catch (error) {
          if (bridge.slots.get(id) === slot) await bridge.closeAccount(id)
          throw error
        }
      },
      quota: id => fleet.protocol.peerCall(id, 'quota.read', {cacheDir:dir}, 30_000),
      async ping(id) { await probe(bridge.current(id), 15_000) },
      drop: id => bridge.closeAccount(id),
      close: () => closing ??= resources.disposeAsync(),
    }
  } catch (error) {
    await resources.disposeAsync()
    if (/数据目录已被另一 Muse 实例占用|数据目录锁定竞争失败/.test(error.message))
      throw Object.assign(Error('Muse Studio 数据目录正在使用'), { code: 'STUDIO_BUSY' })
    throw error
  }
}
