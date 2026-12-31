import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { accountKey, check, submit, VideoError } from './video.mjs'
import {cachedSession,productionSession} from './production-session.mjs'
import {retryPlan} from './retry-plan.mjs'
import { detail, register, writeAtomic } from './projects.mjs'
import { probe } from './encode.mjs'
import { directory, incident, pending, progress, receipt } from './runs.mjs'
import { Dispatch, independentEdit } from './connection/policy.mjs'
import { authExpired as auth, network } from './connection/bridges.mjs'
import { explanation, failureMetadata, reportFailure, traceRef } from './diagnostics.mjs'

export { explanation }

function operationFor(stage) {
  if (stage === 'download') return 'video.download'
  if (stage === 'check' || stage === 'confirm' || stage === 'generate') return 'chat.history'
  if (stage === 'submit') return 'chat.send'
  if (stage === 'connect') return 'gateway.connect'
  return 'gateway'
}

function interruptionMessage(stage, code) {
  if (auth(code ? { code } : {})) return '登录已失效，已暂停续查'
  if (stage === 'download') {
    if (code === 'DOWNLOAD_IDLE' || code === 'ETIMEDOUT' || code === 'TIMEOUT') return '视频下载超时'
    if (code === 'DOWNLOAD_INTERRUPTED') return '视频传输中断'
    return '视频下载连接中断'
  }
  if (stage === 'check' || stage === 'confirm' || stage === 'generate') {
    if (code === 'TIMEOUT' || code === 'ETIMEDOUT') return '会话回查超时'
    if (code === 'VM_UNAVAILABLE') return 'Muse 工作区暂不可用'
    if (code === 'BRIDGE_UNAVAILABLE' || code === 'BRIDGE_CLOSED') return '协议桥接进程中断'
    return '会话回查连接中断'
  }
  if (stage === 'submit') return '发送制作请求时连接中断'
  if (stage === 'connect') return '连接 Muse 时中断'
  return '工作台连接中断'
}

export function resolveAccount(accounts, { alias, accountKey: key }) {
  const matches = accounts.filter(a => key ? accountKey(a.id) === key : a.alias === alias)
  if (matches.length !== 1) throw new VideoError('找不到唯一的原账号，请核对账号列表')
  return matches[0]
}

// 同一个队列管理连接、提交、回查和退出。只在上一次操作结束后安排下一次计时。
export class Desk {
  constructor(driver, root, { heartbeat = 30_000, poll = 12_000, retry = 1000, book, sharedDriver = false } = {}) {
    this.driver = driver
    this.root = root
    this.logins = new Map()
    this.dispatch = new Dispatch(driver,root,book,this.logins)
    this.idleAt = Infinity
    this.heartbeat = heartbeat
    this.poll = poll
    this.retry = retry
    this.sharedDriver = sharedDriver
    this.tail = Promise.resolve()
    this.shutdown = new AbortController()
    this.phase = 'idle'
    this.failures = 0
    this.nextPing = this.nextPoll = Infinity
  }

  state() {
    return { phase: this.phase, alias: this.selected?.alias ?? null, issue: this.issue,
      lastSeen: this.lastSeen, retryAt: this.retryAt, active: this.task?.name ?? this.switching?.name ?? null,
      deliveryRoot: this.task?.delivery?.root ?? this.switching?.root,
      accounts: this.driver.accounts().map(a => a.alias), accountInfo:this.dispatch.describe(),
      defaultProxy:this.driver.defaultProxy?.(),
      policy:this.dispatch.settings, stage: this.stage, transfer:this.task?.transfer }
  }

  touch() {
    const {idleMinutes}=this.dispatch.settings
    this.idleAt=idleMinutes ? Date.now()+idleMinutes*60000 : Infinity
  }

  configure(input) {
    return this.exclusive(()=>{
      this.dispatch.configure(input)
      this.touch()
      return this.state()
    })
  }

  start() {
    if (!this.dispatch.settings.autoWarm || !this.driver.accounts().length) return
    return this.exclusive(async()=>{
      try { await this.choose() }
      catch(e){this.phase='error'; this.issue=reportFailure(this.root,'connection',e)}
    })
  }

  async manage(input) {
    if (!this.driver.manage) throw new VideoError('当前环境不支持账号管理')
    const signal = AbortSignal.any([input.signal, this.shutdown.signal].filter(Boolean))
    // 登录已落库后才查额度。查询错误单独报告，不能撤销登录或让用户重复添加。
    const apply = async () => {
      const result = await this.driver.manage({...input,signal})
      if (input.action !== 'add' && input.action !== 'login') return result
      const {id} = resolveAccount(this.driver.accounts(), {alias: result.alias ?? input.alias.trim()})
      input.login?.progress('quota','已登录，正在读取额度…')
      let quota
      try { quota = await this.dispatch.refresh(id) }
      catch (error) { return {...result, message:result.message+'，额度记录保存失败（'+explanation(error)+'）'} }
      return quota?.error ? {...result,message:result.message+'，'+quota.error} : result
    }
    const alias = typeof input.alias==='string' ? input.alias.trim() : ''
    const beginLogin = () => {
      const result=apply().finally(()=>this.logins.delete(alias))
      this.logins.set(alias,result)
      return result
    }
    if (input.action==='add') {
      if (this.closing) throw new VideoError('工作台正在关闭')
      if (this.editing) throw new VideoError('正在修改账号，请稍后添加')
      this.requireAvailable(alias)
      return beginLogin()
    }
    const {result} = await this.exclusive(async () => {
      this.requireAvailable(alias)
      if (input.action==='rename' && typeof input.newAlias==='string') this.requireAvailable(input.newAlias.trim())
      this.editing=true
      try {
        if (!independentEdit(input,this.selected?.alias)) {
          this.requireFree()
          if (this.connected || this.phase==='retrying') throw new VideoError('请先断开当前连接，再管理账号')
          if (this.logins.size) throw new VideoError('请先完成账号登录')
          await this.release()
        }
        // 队列只负责占用目标账号。等待用户验证和读取本人额度期间，原任务继续查询和重连。
        if (input.action==='login') return {result:beginLogin()}
        const removed=input.action==='remove' && this.driver.accounts().find(a=>a.alias===alias)
        const result=await apply()
        if(removed)this.dispatch.book.forget(removed.id)
        return {result}
      } finally {this.editing=false}
    })
    return result
  }

  requireAvailable(alias) {
    if (this.logins.has(alias)) throw new VideoError('此账号正在添加或重新登录，请稍后再试')
  }

  exclusive(fn) {
    if (this.closing) return Promise.reject(new VideoError('工作台正在关闭'))
    clearTimeout(this.timer)
    const operation = this.tail.then(async()=>{
      try { return await fn() }
      finally { if(this.onIdle && !this.task && !this.switching)await this.onIdle() }
    })
    // 错误通过 operation 返回调用方。队列本身必须允许后续操作。
    const settled = () => { if (this.tail === tail && !this.closing) this.schedule() }
    const tail = operation.then(settled, settled)
    this.tail = tail
    return operation
  }

  schedule() {
    const event = this.phase === 'retrying' ? this.retryAt :
      this.phase === 'ready' ? Math.min(this.nextPing, this.nextPoll) : Infinity
    const due=this.task || !Number.isFinite(event) ? event : Math.min(event,this.idleAt)
    if (!Number.isFinite(due)) return
    this.timer = setTimeout(() => {
      this.tick().catch(e => {
        this.phase = 'error'
        this.issue = reportFailure(this.root,this.task ? 'tracking' : 'connection',e)
        clearTimeout(this.timer)
        if(this.task){
          try { this.record('paused',this.issue,undefined,{recordIncident:false}) }
          catch(error){ this.issue=explanation(error) }
          this.onIdle?.().catch(error=>{this.issue=explanation(error)})
        }
      })
    }, Math.max(0, due - Date.now()))
    this.timer.unref()
  }

  seen(verified = true) {
    this.connected = true
    this.phase = 'ready'
    this.issue = this.retryAt = undefined
    this.lastSeen = Date.now()
    this.nextPing = this.lastSeen + this.heartbeat
    if (verified) this.failures = 0
  }

  requireFree() {
    if (this.task) throw new VideoError('有任务正在跟踪，请先暂停查询')
  }

  async drop() {
    if (this.connected) await this.driver.drop(this.selected.id)
    this.connected = false
  }

  async release() {
    await this.drop()
    this.selected = this.lastSeen = this.retryAt = this.issue = undefined
    this.phase = 'idle'
    this.nextPing = Infinity
  }

  async select(account, refreshQuota = false) {
    this.requireAvailable(account.alias)
    this.claim?.(account.id)
    if (this.selected?.id === account.id && this.phase === 'ready') return
    await this.release()
    this.selected = account
    this.phase = 'connecting'
    try {
      await this.driver.warm(account.id)
      this.seen(!this.task)
    } catch (e) {
      this.phase = 'error'
      this.issue = explanation(e)
      throw e
    }
    if (refreshQuota) await this.dispatch.refresh(account.id)
  }

  connect(alias) {
    return this.exclusive(async () => {
      this.requireFree()
      this.touch()
      try { await this.select(resolveAccount(this.driver.accounts(), { alias }), true) }
      catch (e) {
        if (!network.has(e.code)) throw e
        await this.lost(e)
      }
      return this.state()
    })
  }

  disconnect() {
    return this.exclusive(async () => {
      this.requireFree()
      await this.release()
      return this.state()
    })
  }

  checkQuota(alias) {
    return this.exclusive(async()=>{
      this.requireAvailable(alias)
      const {id}=resolveAccount(this.driver.accounts(),{alias})
      const quota=await this.dispatch.refresh(id)
      if (!quota) throw new VideoError('当前环境无法读取订阅额度')
      return {alias,quota}
    })
  }

  async choose(alias, exclude, using=false, key, freeOnly=false) {
    const pinned = alias || key ? resolveAccount(this.driver.accounts(), {alias,accountKey:key}) : null
    this.touch()
    // 预热单独查询。发送已有使用前检查，按原账号回查沿用该轮的额度记录。
    const prewarm = !using && !pinned
    if(!pinned && this.unavailable){
      const blocked=this.unavailable()
      if(exclude instanceof Set)for(const id of exclude)blocked.add(id)
      else if(exclude)blocked.add(exclude)
      exclude=blocked
    }
    return this.dispatch.select({pinned,exclude,using,freeOnly},a=>this.select(a,prewarm),e=>auth(e)||network.has(e.code))
  }

  verifySelection(alias,key) {
    const selected=resolveAccount(this.driver.accounts(),{accountKey:key})
    if(selected.alias!==alias)throw new VideoError('账号已更名或替换，请重新选择')
  }

  discuss({alias,accountKey:key,action,step},fn) {
    return this.exclusive(async()=>{
      this.requireFree()
      if(action==='send'&&step===0&&key)this.verifySelection(alias,key)
      const selected=await this.choose(alias,undefined,action==='send',key)
      try {
        const result=await fn(this.driver.fleet,selected)
        this.seen()
        if (result.status==='replied'||result.status==='failed') await this.dispatch.refresh(selected.id)
        return result
      } catch(e) {
        if (network.has(e.code)||auth(e)) await this.lost(e)
        throw e
      } finally { this.touch() }
    })
  }

  routing(dir,reason,outcome,from,to) {
    // 此日志可能写在已经发出之后，写入错误不能改变实际投递结果。
    try { incident(dir,'routing',reason,{outcome,accountRef:traceRef(from),nextAccountRef:traceRef(to)}) }
    catch(error) { this.issue=explanation(error) }
  }

  record(status, message, retryReason, { recordIncident = true, details } = {}) {
    const { name, dir } = this.task
    const stage = this.stage
    try {
      if (recordIncident && (message || ['unknown', 'failed', 'exhausted'].includes(status)))
        incident(dir, stage, message || status,details)
      progress(dir, status, stage, message, retryReason)
    }
    catch (cause) {
      this.issue = '无法保存查询进度，请检查 runs 目录后续查'
      this.phase = 'error'
      this.nextPoll = Infinity
      this.task = this.stage = undefined
      throw new VideoError(this.issue, { cause })
    }
    if (pending.has(status)) this.nextPoll = Date.now() + this.poll
    else {
      this.touch()
      this.nextPoll = Infinity
      this.task = this.stage = undefined
    }
    return { name, status, stage, message }
  }

  async lost(e, {dir,name,stage=this.stage || 'connect',operation=operationFor(stage)}={}) {
    const retryAttempt = this.failures
    operation=e.operation||operation
    const context={stage,operation,retryAttempt,task:this.task?.name??name,accountId:this.selected?.id,connected:this.connected,outcome:'failed'}
    const failure=failureMetadata(e,context)
    try {
      if (this.connected && auth(e)) await this.driver.expire?.(this.selected.id)
    } finally { await this.drop() }
    this.issue = reportFailure(this.root,this.task ? 'tracking' : 'connection',e,context)
    const problem = operation==='gateway.ping' && network.has(e.code) ? '心跳检查中断' :
      network.has(e.code)||auth(e) ? interruptionMessage(stage,e?.code) : this.issue
    if (!network.has(e.code)) {
      this.phase = 'error'
      if (this.task) {
        try { incident(this.task.dir,stage,problem,failure) }
        catch(error){ this.issue+=' · '+explanation(error) }
        return this.record('paused', this.issue, undefined, {recordIncident:false})
      }
      return
    }
    this.phase = 'retrying'
    this.retryAt = Date.now() + Math.min(30_000, this.retry * 2 ** this.failures++)
    if (this.task) {
      this.stage=stage
      try { incident(this.task.dir,stage,problem,failure) }
      catch(error){
        this.phase='error'
        this.issue=explanation(error)
        return this.record('paused',this.issue,undefined,{recordIncident:false})
      }
      this.issue=problem
      return this.record(this.task.last || 'unconfirmed', problem+'，正在重连原会话', undefined, {recordIncident:false})
    }
    incident(dir || this.root, stage, problem, failure)
  }

  async complete(status,message,retryReason,details) {
    if (!pending.has(status)) {
      try { await this.dispatch.finishVideo(this.task,this.selected.id) }
      catch(e) { message=[message,'额度记录保存失败，'+explanation(e)].filter(Boolean).join(' ') }
    }
    return this.record(status,message,retryReason,{details})
  }

  async inspect() {
    const { dir, data } = this.task
    this.stage = 'check'
    const stop=this.task.stop=new AbortController()
    const signal=AbortSignal.any([this.shutdown.signal,stop.signal])
    let result,reason
    try {
      result = await check(this.driver.fleet, this.selected.id, data, dir, (stage,message) => {
        this.stage = stage
        reason = message
        if(stage==='download'){
          this.task.last='received'
          progress(dir,'received','download')
        }
      }, {
        signal,candidate:this.task.candidate,
        onProgress:progress=>{
          if(progress.bytes>(this.task.transfer?.bytes??0))this.failures=0
          this.task.transfer=progress
        }
      })
    } catch (e) {
      if (signal.aborted && this.stage==='download') {
        // pause/close 在队列中登记暂停，先释放流，避免继续接收已放弃的响应。
        await this.release()
        return {name:this.task.name,status:'paused'}
      }
      if (e instanceof VideoError) {
        const downloading=this.stage==='download'
        const context={task:this.task.name,accountId:this.selected.id,connected:this.connected,
          stage:this.stage,operation:operationFor(this.stage),retryAttempt:this.failures,outcome:'failed'}
        const message=e.cause?reportFailure(this.root,'tracking',e,context):e.message
        const result=await this.complete('review',message,undefined,failureMetadata(e,context))
        if(downloading)await this.release()
        return result
      }
      return this.lost(e)
    } finally {
      if(this.task)this.task.stop=undefined
    }
    this.seen()
    if(this.task.pauseRequested&&result.status!=='downloaded')return {name:this.task.name,status:'paused'}
    this.task.last = result.status
    this.stage = result.status === 'downloaded' ? 'download' :
      result.status === 'unconfirmed' ? 'confirm' : 'generate'
    const automatic = this.task.automatic
    if (result.status==='downloaded' && !existsSync(join(dir,'media-info.json'))) {
      try {
        const {times,...meta}=await probe(join(dir,'original.mp4'))
        writeAtomic(join(dir,'media-info.json'),{...meta,frames:times.length,averageFps:times.length/meta.duration})
      } catch (error) {
        result.evidenceWarning=[result.evidenceWarning, '原片已保存，媒体信息待检查。'+explanation(error)].filter(Boolean).join(' ')
      }
    }
    const {delivery,name,verifying}=this.task
    const retry=result.retryReason
    // 自动制作只对明确可恢复的失败做第二次读取。晚到的 MP4、后续消息和暂停均优先。
    if(delivery && retry && !(retry==='busy' && delivery.busy) && !this.closing) {
      if(!verifying) {
        this.routing(dir,retry,'verifying',this.selected.id)
        this.task.verifying=retry
        this.task.last='verifying'
        return this.record('verifying','正在核查原会话，确认是否有迟到的原片',undefined,{recordIncident:false})
      }
      if(verifying===retry){
        const old=this.selected.id
        this.switching={name,root:delivery.root,dir,delivery}
        let outcome='failed'
        try{
          await this.complete(result.status,reason,retry)
          if(delivery.paused||this.closing)return {name,status:'paused'}
          delivery.exclude.add(old)
          if(retry==='busy')delivery.busy=true
          const next=await retryPlan(this.root,name)
          next.plan.replaces=name
          const nextResult=await this.sendAttempt(next.name,next.plan,delivery)
          outcome=this.task?.automatic?'sent':nextResult.status==='paused'?'paused':'unconfirmed'
          return nextResult
        }catch(error){
          if(this.task)throw error
          if(delivery.paused)return {name,status:'paused'}
          const message=(reason||'本次未取到原片')+' · '+explanation(error)
          progress(dir,result.status,'generate',message,retry)
          return {name,status:result.status,message}
        }finally{
          this.routing(dir,retry,delivery.paused&&outcome==='failed'?'paused':outcome,old,
            this.selected?.id!==old?this.selected?.id:undefined)
          this.switching=undefined
        }
      }
    }
    if(verifying)this.routing(dir,verifying,result.status==='downloaded'?'received':'stopped',this.selected.id)
    this.task.verifying=undefined
    if(delivery?.busy && retry==='busy')reason='不同账号均报告服务繁忙，已保留制作记录，可稍后继续'
    const outcome = await this.complete(result.status,result.evidenceWarning || reason,retry ?? false)
    if (result.status === 'exhausted' && automatic && !delivery) {
      // 只准备下次可用的账号，本单有回执，绝不跨号重发。
      const old = this.selected.id
      await this.release()
      try { await this.choose('', old) }
      catch (e) { this.issue = reportFailure(this.root,'connection',e); this.phase = 'error' }
    }
    return outcome
  }

  send(name, plan) {
    // 指定账号和明确要求单次的任务都不自动跨号。
    const routing=!plan.alias ? {exclude:new Set()} : undefined
    const delivery=plan.delivery && !plan.alias ? {root:name,exclude:routing.exclude} : undefined
    return this.exclusive(()=>this.sendAttempt(name,plan,delivery,routing))
  }

  async sendAttempt(name, plan, delivery, routing=delivery) {
    this.requireFree()
    const dir = directory(this.root, name)
    if (existsSync(join(dir, 'receipt.json'))) throw new VideoError('已有回执，请续查原任务')
    this.stage = 'connect'
    try {
      if (plan.accountKey) this.verifySelection(plan.alias,plan.accountKey)
      try { await this.choose(plan.alias,routing?.exclude,true,plan.accountKey,plan.freeOnly) }
      catch (e) {
        if (network.has(e.code)) await this.lost(e,{dir,name})
        else incident(dir,'connect',explanation(e),failureMetadata(e,{task:name,accountId:this.selected?.id,
          operation:'gateway.connect',connected:this.connected,retryAttempt:this.failures,outcome:'failed'}))
        throw e
      }
      if(delivery?.paused||this.closing)return {name:plan.replaces||name,status:'paused'}
      this.stage = 'submit'
      let data
      try {
        const request = { ...plan, alias: this.selected.alias, deliveryRoot:delivery?.root }
        data = await submit(this.driver.fleet, this.selected.id, dir, request,
          reserve => {
            if(delivery?.paused||this.closing)throw new VideoError('制作已暂停，未发送新版本')
            register(this.root,name,request,reserve)
          })
      } catch (e) {
        if (!existsSync(join(dir, 'receipt.json'))) {
          if(delivery?.paused)return {name:plan.replaces||name,status:'paused'}
          if (!network.has(e.code)) incident(dir,'submit',explanation(e),failureMetadata(e,{task:name,accountId:this.selected.id,
            operation:e.operation||'session.start',connected:this.connected,retryAttempt:this.failures,outcome:'failed'}))
          // 创建会话时登录失效，尚未写入发送回执，重选账号仍属于原版本。
          if (delivery && auth(e)) {
            const old=this.selected.id
            delivery.exclude.add(old)
            await this.lost(e)
            let outcome='failed'
            try{
              const next=await this.sendAttempt(name,plan,delivery,routing)
              outcome=this.task?.automatic?'sent':next.status==='paused'?'paused':'unconfirmed'
              return next
            }finally{this.routing(dir,'auth',outcome,old,this.selected?.id!==old?this.selected?.id:undefined)}
          }
          if (network.has(e.code) || auth(e)) await this.lost(e,{dir,name})
          throw e
        }
        data = receipt(dir)
        if (data.accountKey !== accountKey(this.selected.id)) throw new VideoError('回执账号不符')
        this.task = { name, dir, data, delivery }
        if (network.has(e.code) || auth(e)) return this.lost(e)
        const context={task:name,accountId:this.selected.id,stage:'submit',operation:'chat.send',
          connected:this.connected,retryAttempt:this.failures,outcome:'unconfirmed'}
        if(e.code)reportFailure(this.root,'tracking',e,context)
        return this.record('unconfirmed', '提交结果待核对，正在查询原会话',undefined,{details:failureMetadata(e,context)})
      }
      this.task = { name, dir, data, delivery, automatic: !plan.alias }
      this.stage = 'confirm'
      const result = this.record('unconfirmed')
      this.nextPoll = Date.now() + Math.min(3000, this.poll)
      return result
    } finally {
      if (!this.task) this.stage = undefined
    }
  }

  session(name,promptOnly=false) {
    return this.exclusive(async()=>{
      if(this.task && this.task.name!==name)this.requireFree()
      if(this.task && this.phase!=='ready')throw new VideoError('原任务正在重连，连接恢复后可刷新会话')
      const dir=directory(this.root,name)
      if(promptOnly&&!existsSync(join(dir,'original.mp4')))throw new VideoError('请先取回原片，再补取留稿')
      const data=receipt(dir)
      if(!data.accountKey)throw new VideoError('旧回执缺少账号信息，无法读取制作会话')
      const account=resolveAccount(this.driver.accounts(),data)
      if(this.task && this.selected?.id!==account.id)throw new VideoError('账号与任务不匹配')
      this.touch()
      let operation='gateway.connect'
      try{
        await this.select(account)
        operation='chat.history'
        return await productionSession(this.driver.fleet,account.id,data,promptOnly?dir:undefined)
      }catch(error){
        if(error instanceof VideoError)throw error
        let cached,warning
        if(!promptOnly && (network.has(error.code)||auth(error)||error.code==='GATEWAY_ERROR')){
          try{cached=cachedSession(this.driver.fleet?.db,account.id,data)}
          catch(cacheError){warning=explanation(cacheError)}
        }
        const context={task:name,accountId:account.id,connected:this.connected,operation,
          stage:operation==='chat.history'?'check':'connect',retryAttempt:0,outcome:cached?'cache':'failed'}
        const message=reportFailure(this.root,'tracking',error,context)
        incident(dir,context.stage,message,failureMetadata(error,context))
        if(cached)return {...cached,warning:message+' · '+cached.warning}
        if(warning)throw new VideoError(message+' · '+warning)
        throw error
      }
    })
  }

  recover(name) {
    return this.exclusive(async()=>{
      this.requireFree()
      const item=detail(this.root,name)
      if(!item.canRecover)throw new VideoError('请核对最新版本和制作会话，当前状态不适合重新提交')
      const verifying=item.version.status==='exhausted'?'exhausted':'busy'
      return this.follow(name,{root:name,exclude:new Set()},verifying)
    })
  }

  resume(name,background=false) {
    return this.exclusive(()=>this.follow(name,undefined,undefined,background))
  }

  retrieve(name,candidate) {
    return this.exclusive(()=>{
      this.requireFree()
      if(existsSync(join(directory(this.root,name),'original.mp4')))throw new VideoError('已有原片，请先核对当前版本')
      if(typeof candidate!=='string'||!candidate)throw new VideoError('请先查看制作会话并选择候选附件')
      return this.follow(name,undefined,undefined,false,candidate)
    })
  }

  async follow(name,delivery,verifying,background=false,candidate) {
    if (this.task?.name !== name) {
      this.requireFree()
      const dir = directory(this.root, name)
      const data = receipt(dir)
      const account = resolveAccount(this.driver.accounts(), data)
      this.requireAvailable(account.alias)
      this.task = { name, dir, data, delivery, verifying, candidate }
      this.stage = 'connect'
      try { await this.select(account) }
      catch (e) { return this.lost(e) }
    } else if (this.phase !== 'ready') {
      try { await this.select(this.selected) }
      catch (e) { return this.lost(e) }
    }
    if(background){
      const result=this.record(this.task.last||'unconfirmed')
      this.nextPoll=Date.now()
      return result
    }
    return this.inspect()
  }

  pause(name) {
    // 先同步标记，队列随后落盘。核查、换号预热及建会话期间都能阻止下一次发送。
    const target=this.task?.name===name?this.task:this.switching?.name===name?this.switching:null
    if(target){
      target.pauseRequested=true
      if(target.verifying&&!target.delivery?.paused)this.routing(target.dir,target.verifying,'paused',this.selected?.id)
      if(target.delivery)target.delivery.paused=true
      if(this.stage==='download')target.stop?.abort()
    }
    return this.exclusive(() => {
      if(target?.delivery?.paused&&!this.task&&this.switching===undefined){
        const status=detail(this.root,name).version.status
        if(status==='downloaded')return {name,status}
        progress(target.dir,'paused','generate','已暂停自动制作')
        return {name,status:'paused'}
      }
      if(!this.task || (this.task.name!==name && (!target?.delivery||this.task.delivery!==target.delivery)))
        throw new VideoError('该任务当前没有在查询')
      return this.record('paused','已手动暂停本机查询',undefined,{recordIncident:false})
    })
  }

  tick(type) {
    return this.exclusive(async () => {
      if (!this.task && Date.now()>=this.idleAt) return this.release()
      if (this.phase === 'retrying') {
        if (!type && Date.now() < this.retryAt) return
        if (this.task) this.stage = 'connect'
        try { await this.select(this.selected, !this.task) }
        catch (e) { return this.lost(e) }
        if (this.task) return this.inspect()
        return
      }
      if (this.phase !== 'ready') return
      if (this.task && (type === 'poll' || (!type && Date.now() >= this.nextPoll))) return this.inspect()
      if (type === 'ping' || Date.now() >= this.nextPing) {
        try {
          await this.driver.ping(this.selected.id)
          this.seen()
        } catch (e) { return this.lost(e,{stage:'connect',operation:'gateway.ping'}) }
      }
    })
  }

  close() {
    clearTimeout(this.timer)
    this.shutdown.abort()
    this.closing ??= this.tail.then(async () => {
      await Promise.allSettled(this.logins.values())
      try { if (this.task) this.record('paused','后台关闭，已暂停本机查询',undefined,{recordIncident:false}) }
      finally { if (!this.sharedDriver) await this.driver.close() }
    })
    return this.closing
  }
}
