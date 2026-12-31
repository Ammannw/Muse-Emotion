import { AsyncLocalStorage } from 'node:async_hooks'

export const network = new Set(['VM_UNAVAILABLE', 'TIMEOUT', 'DOWNLOAD_IDLE', 'DOWNLOAD_INTERRUPTED', 'NETWORK_ERROR', 'BRIDGE_UNAVAILABLE',
  'BRIDGE_CLOSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE'])
export const authExpired = error => error.code === 'AUTH_EXPIRED' || error.code === 'AUTH_REQUIRED'

// 连接和登录都需要核对工作区本身的结果。上游请求成功时仍可能返回不可用的工作区。
export function assertGatewayReady(result) {
  if (!result?.ok || result.health?.ok === false)
    throw Object.assign(Error('Muse 网关健康检查未通过'), { code: 'VM_UNAVAILABLE' })
}

// 原生 importCookie 在 account.verify 成功返回后立即写库，不接收取消参数。
// 仅在本次登录调用链内传递信号，避免将它放入发往协议进程的参数。
const loginSignal = new AsyncLocalStorage()
export function withLoginSignal(signal, fn) {
  return loginSignal.run(signal, fn)
}

// 域名解析策略在最终出网处统一。临时查额、桌面与制作服务共享同一默认值。
export function proxyEndpoint(endpoint, remoteDns = (process.env.MUSE_VIDEO_PROXY_DNS ?? '1') === '1') {
  return remoteDns ? endpoint.replace(/^socks5:\/\//i, 'socks5h://') : endpoint
}

// Studio 的 closeAccount 忽略关闭失败。换号时等专用池的进程退出，
// 再给下一号创建新池。预热、心跳、发包和取片都经过此处。
export class AccountBridges {
  constructor(createPool, parallel) {
    this.createPool = createPool
    this.parallel = parallel
    this.slots = new Map()
  }

  select(id) {
    if (!this.slots.has(id)) {
      if (!this.parallel && this.slots.size) throw Error('请先断开原账号')
      this.slots.set(id, { id, pool: this.createPool() })
    }
    return this.current(id)
  }

  current(id) {
    const slot=this.slots.get(id)
    if (!slot || slot.closing)
      throw Error('账号未连接或正在切换')
    return slot
  }

  async call(endpoint, method, params, timeoutMs) {
    const url = proxyEndpoint(endpoint)
    // 非在线账号的额度只读一次。沿用该账号登录后保存的代理，不加入长连接池。
    if (method === 'quota.read' && !this.slots.has(params.accountId)) {
      const pool = this.createPool()
      try { return await pool.call(url, method, params, timeoutMs) }
      finally { await pool.closeAll() }
    }
    if (method !== 'account.verify') {
      try { return await this.current(params.accountId).pool.call(url, method, params, timeoutMs) }
      catch(error){
        if(error instanceof Error && ['chat.history','chat.send','session.start','sessions.list'].includes(method))
          error.operation=method
        throw error
      }
    }

    // 校验使用一次性进程，不占用制作连接。原身份比对在写入登录资料之前完成。
    const signal = loginSignal.getStore()
    signal?.throwIfAborted()
    const pool = this.createPool()
    let closing, result
    const close = () => { closing ??= pool.closeAll() }
    signal?.addEventListener('abort', close, { once:true })
    try {
      result = await pool.call(url, method, params, timeoutMs)
      if (result?.ok) {
        const old = this.identity(params.accountId)
        if (old && old !== result.remoteIdentity)
          throw Object.assign(Error('登录身份与原账号不一致'),{code:'ACCOUNT_MISMATCH'})
        assertGatewayReady(result)
      }
    } finally {
      close()
      signal?.removeEventListener('abort', close)
      await closing
    }
    // 包含网关回包到校验进程退出的窗口。越过这里才允许原生驱动更新代理和凭据。
    signal?.throwIfAborted()
    return result
  }

  async closeAccount(id) {
    const slot = this.slots.get(id)
    if (!slot) return
    slot.closing ??= slot.pool.closeAll()
    await slot.closing
    if (this.slots.get(id) === slot) this.slots.delete(id)
  }

  closeAll() { return Promise.all(Array.from(this.slots.keys(), id => this.closeAccount(id))) }
}
