import { randomUUID } from 'node:crypto'
import { VideoError } from '../video.mjs'
import { explanation } from '../desk.mjs'

// 每个本机服务独立管理等待中的一次性操作。只传进度，认证资料留在账号服务内。
export class AccountRequests {
  #checks = new Map()

  recheck(id) {
    const resume = this.#checks.get(id)
    if (!resume) throw new VideoError('这次检查已结束，请查看当前登录进度')
    this.#checks.delete(id)
    resume()
    return {ok:true}
  }

  async #wait(send,message,signal) {
    signal.throwIfAborted()
    const id = randomUUID()
    const wait = Promise.withResolvers()
    const cancel = () => wait.reject(signal.reason)
    this.#checks.set(id,wait.resolve)
    signal.addEventListener('abort',cancel,{once:true})
    try {
      send({phase:'pending',message,retry:id})
      await wait.promise
      signal.throwIfAborted()
    } finally {
      signal.removeEventListener('abort',cancel)
      this.#checks.delete(id)
    }
  }

  async handle(req,res,data,desk,json) {
    const signingIn = data?.action==='login'||data?.action==='add'
    const controller = new AbortController()
    if (res.destroyed) return
    res.once('close',()=>controller.abort())
    const input = {...data, signal:controller.signal, login:undefined}
    if (!signingIn || !req.headers.accept?.includes('application/x-ndjson'))
      return json(res,200,await desk.manage(input))

    const send = event => {
      if (res.destroyed) return
      if (!res.headersSent) res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8'})
      res.write(JSON.stringify(event)+'\n')
    }
    input.login = {
      progress:(phase,message)=>send({phase,message}),
      waitForCheck:(message,signal)=>this.#wait(send,message,signal)
    }
    try {
      const {message} = await desk.manage(input)
      send({done:true,message})
    } catch (error) {
      if (!res.headersSent) throw error
      send({error:explanation(error)})
    }
    res.end()
  }
}
