import { authExpired } from './connection/bridges.mjs'
import { openStudio, markDisconnected } from './studio-adapter.mjs'
import { independentEdit } from './connection/policy.mjs'
import { manage } from './accounts.mjs'
import { proxySnapshot } from './accounts/network.mjs'
import { VideoError } from './video.mjs'
export { proxyEndpoint } from './connection/bridges.mjs'
export { openStudio }

// 制作、添加账号和后台服务共同持有同一个账号库，最后一个使用者退出时释放。
export async function openWorkbench(root, open = openStudio, {retain=false}={}) {
  let current, currentId, list, info, defaults
  let opening, closing = Promise.resolve(), users = 0
  const pending = new Set()
  async function acquire() {
    users++
    opening ??= closing.then(() => open(root))
    try { return await opening }
    catch (error) {
      if (--users === 0) opening = undefined
      throw error
    }
  }
  async function release(studio) {
    if (--users > 0) return
    opening = undefined
    closing = studio.close()
    await closing
  }
  async function capture(studio) {
    const network = await proxySnapshot(studio)
    // 底层校验完成前已创建临时记录。不能让它参与调度或被切号选中。
    const visible = ({alias}) => !pending.has(alias)
    list = studio.accounts().filter(visible)
    info = studio.accountInfo().filter(visible).map(item => ({...item,...network.accounts.get(item.alias)}))
    defaults = network.defaults
  }
  async function disconnect() {
    if (!current) return
    const studio = current
    current = undefined
    currentId = undefined
    await release(studio)
  }
  async function expire(id) {
    await markDisconnected(current.fleet, id, true)
    await capture(current)
  }
  async function refresh() {
    if (current) return
    const catalog = await acquire()
    try { await capture(catalog) }
    finally { await release(catalog) }
  }
  // 后台服务持有账号库直到最后一个入口离开，网络连接仍按策略回收。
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
      const activeAlias = current && list.find(a=>a.id===currentId)?.alias
      if ((current || pending.size) && !independentEdit(input,activeAlias)) throw new VideoError('账号仍在使用')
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
    get fleet() { return current?.fleet },
    async warm(id) {
      current ??= await acquire()
      currentId = id
      try {
        await capture(current)
        await current.warm(id)
      } catch (e) {
        try { if (authExpired(e)) await expire(id) }
        finally { await disconnect() }
        throw e
      }
    },
    // 新登录的账号可以尚未预热。查询持有自己的库引用，不占用或切换制作账号。
    async quota(id) {
      const studio = await acquire()
      try { return await studio.quota(id) }
      finally { await release(studio) }
    },
    ping: id => current.ping(id),
    async drop(id) {
      try { if (current) await current.drop(id) }
      finally { await disconnect() }
    },
    async close() {
      try {await disconnect()}
      finally {if(owner)await release(owner)}
    },
  }
}
