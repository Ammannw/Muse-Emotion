import { authExpired } from './connection/bridges.mjs'
import { openStudio, markDisconnected } from './studio-adapter.mjs'
import { independentEdit } from './connection/policy.mjs'
import { manage } from './accounts.mjs'
import { proxySnapshot } from './accounts/network.mjs'
import { VideoError } from './video.mjs'
export { proxyEndpoint } from './connection/bridges.mjs'
export { openStudio }

// 制作、添加账号和后台服务共同持有同一个账号库，最后一个使用者退出时释放。
// 一个工作台可以按任务占用多个账号桥接，但同一账号仍只保留一条连接。
export async function openWorkbench(root, open = openStudio, {retain=false, parallel=true}={}) {
  let list, info, defaults
  let opening, closing = Promise.resolve(), users = 0
  let studioInstance
  const leases = new Map()
  const pending = new Set()

  async function acquire() {
    users++
    opening ??= closing.then(() => open(root, { parallel }))
    try {
      const studio = await opening
      studioInstance = studio
      return studio
    } catch (error) {
      if (--users === 0) opening = undefined
      throw error
    }
  }

  async function release(studio) {
    if (--users > 0) return
    opening = undefined
    studioInstance = undefined
    closing = studio.close()
    await closing
  }

  function currentStudio() {
    return leases.values().next().value || studioInstance
  }

  async function capture(studio) {
    const network = await proxySnapshot(studio)
    // 底层校验完成前已创建临时记录。不能让它参与调度或被切号选中。
    const visible = ({alias}) => !pending.has(alias)
    list = studio.accounts().filter(visible)
    info = studio.accountInfo().filter(visible).map(item => ({...item,...network.accounts.get(item.alias)}))
    defaults = network.defaults
  }

  async function disconnect(id) {
    const studio = leases.get(id)
    if (!studio) return
    try { await studio.drop(id) }
    finally {
      leases.delete(id)
      await release(studio)
    }
  }

  async function expire(id) {
    const studio = currentStudio()
    if (!studio) return
    await markDisconnected(studio.fleet, id, true)
    await capture(studio)
  }

  async function refresh() {
    if (leases.size) return
    const catalog = await acquire()
    try { await capture(catalog) }
    finally { await release(catalog) }
  }

  // 后台服务持有账号库直到最后一个入口离开，网络连接按账号租约回收。
  const owner = retain ? await acquire() : null
  try { await refresh() }
  catch(error) {
    if(owner) await release(owner)
    throw error
  }

  return {
    refresh,
    expire,
    accounts: () => list,
    accountInfo: () => info,
    defaultProxy: () => defaults,
    async manage(input) {
      const adding = input.action === 'add'
      const alias = typeof input.alias === 'string' && input.alias.trim()
      const activeAliases = new Set(list.filter(a => leases.has(a.id)).map(a => a.alias))
      if ((leases.size || pending.size) && !independentEdit(input,activeAliases.has(alias) ? alias : undefined))
        throw new VideoError('账号仍在使用')
      if (alias && pending.has(alias)) throw new VideoError('正在添加这个账号')
      if (adding && alias && list.some(item => item.alias === alias)) throw new VideoError('这个别名已存在，请更换别名或重新登录原账号')
      if (adding && alias) pending.add(alias)
      let studio
      try {
        studio = await acquire()
        return await manage(studio,input)
      } finally {
        if (adding && alias) pending.delete(alias)
        if (studio) {
          try { await capture(studio) } finally { await release(studio) }
        }
      }
    },
    get fleet() { return currentStudio()?.fleet },
    async warm(id) {
      if (leases.has(id)) return
      const studio = await acquire()
      leases.set(id, studio)
      try {
        await capture(studio)
        await studio.warm(id)
      } catch (e) {
        try { if (authExpired(e)) await expire(id) }
        finally { await disconnect(id) }
        throw e
      }
    },
    async quota(id) {
      const studio = await acquire()
      try { return await studio.quota(id) }
      finally { await release(studio) }
    },
    ping: id => {
      const studio = leases.get(id)
      if (!studio) throw new VideoError('账号未连接或正在切换')
      return studio.ping(id)
    },
    drop: id => disconnect(id),
    async close() {
      try {
        for (const id of [...leases.keys()]) await disconnect(id)
      } finally {
        if(owner) await release(owner)
      }
    },
  }
}
