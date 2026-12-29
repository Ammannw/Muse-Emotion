import { setTimeout as wait } from 'node:timers/promises'
import { VideoError } from '../video.mjs'
import { authExpired, network } from '../connection/bridges.mjs'
import { browserNetwork } from './network.mjs'
import { studioFor } from '../studio-adapter.mjs'

const home = 'https://muse.ai/'
function pendingReason(error) {
  if (authExpired(error)) return '请在无痕窗口完成官网验证，再重新检查。'
  if (error.code === 'VM_UNAVAILABLE') return '工作区暂不可用，请查看登录窗口是否需要验证。'
  if (error.code === 'GATEWAY_ERROR') return 'Muse 网关暂时无法核验，请稍后重新检查。'
  if (error.code === 'RATE_LIMITED') return 'Muse 请求频繁，请稍后重新检查'
  if (network.has(error.code)) return '连接中断，请检查网络后重试'
}

async function visit(page, stop) {
  const cancel = Promise.withResolvers()
  const abort = () => cancel.reject(stop.reason)
  stop.throwIfAborted()
  stop.addEventListener('abort',abort,{once:true})
  try {
    const response = await Promise.race([page.goto(home,{waitUntil:'domcontentloaded'}),cancel.promise])
    if (response && !response.ok())
      return '登录页暂不可用，请在原窗口刷新后完成登录'
    return '请在无痕窗口完成官网验证'
  } catch (error) {
    stop.throwIfAborted()
    if (error.name==='TimeoutError' || error.message?.includes('net::ERR_'))
      return '登录页未能加载，请检查网络后在原窗口刷新'
    throw new VideoError('无法打开 Muse 登录页，请检查网络或代理',{cause:error})
  } finally {
    stop.removeEventListener('abort',abort)
  }
}

// 只在本次独立窗口内等待官网登录。凭据出现代表可以开始核验，不代表身份已经确认。
async function waitForLogin(context, stop, api) {
  while (true) {
    stop.throwIfAborted()
    const cookies = (await context.cookies(home)).filter(c =>
      c.name && c.value && ['muse.ai','.muse.ai'].includes(c.domain))
    if (cookies.some(c => c.name === 'hatch_sess'))
      return api.cookies.normalizeMuseCookies(JSON.stringify(cookies))
    await wait(1000,undefined,{signal:stop})
  }
}

export async function privateLogin(url, signal, verify, {
  login, api=studioFor(), executablePath = api.browser.discoverSystemBrowser()?.executablePath,
  launch = options=>api.chromium.launch(options)
} = {}) {
  if (!executablePath) throw new VideoError('未找到可用的 Edge 或 Chrome 浏览器')
  if (signal?.aborted) throw new VideoError('已取消登录')
  const route = browserNetwork(url,api)
  login?.progress('opening','正在打开无痕窗口…')
  const browser = await launch({executablePath,headless:false,env:api.vault.sanitizeChildEnv(),...route})
  const closed = new AbortController()
  const stop = AbortSignal.any([closed.signal,signal].filter(Boolean))
  browser.once('disconnected',()=>closed.abort())
  try {
    stop.throwIfAborted()
    const context = await browser.newContext({viewport:null})
    const page = await context.newPage()
    page.once('close',()=>closed.abort())
    const message = await visit(page,stop)
    login?.progress('waiting',message)
    for (;;) {
      const {header,expiresAt} = await waitForLogin(context,stop,api)
      stop.throwIfAborted()
      login?.progress('verifying','正在核对账号身份…')
      try { return await verify(header,expiresAt,stop) }
      catch (error) {
        stop.throwIfAborted()
        const message = pendingReason(error)
        if (!message) throw error
        if (!login) throw new VideoError(message)
        // 由用户在原窗口完成必要操作。即使登录信息未变，也可以再次核验。
        await login.waitForCheck(message,stop)
        login.progress('waiting','请在无痕窗口完成官网验证')
      }
    }
  } catch (error) {
    if (stop.aborted) throw new VideoError('已取消登录')
    throw error
  } finally {
    await browser.close()
  }
}
