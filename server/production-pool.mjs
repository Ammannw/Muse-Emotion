import { directory, receipt } from './runs.mjs'
import { Desk, resolveAccount } from './desk.mjs'
import { VideoError } from './video.mjs'

// 生产任务池把每条任务放进独立 Desk。Desk 仍负责一条任务的回执、重连、下载和暂停，
// 任务池只负责并行槽位、账号互斥和把状态聚合给网页。
export class ProductionPool {
  constructor(driver, root, timing) {
    this.driver = driver
    this.root = root
    this.timing = timing
    this.control = new Desk(driver, root, { ...timing, sharedDriver: true })
    this.desks = new Map()
    this.reserved = new Set()
    this.claims = new Map()
    this.attach(this.control)
    this.book = this.control.dispatch.book
  }

  get dispatch() { return this.control.dispatch }
  get fleet() { return this.driver.fleet }
  get logins() { return this.control.logins }
  get closing() { return this.control.closing }
  get task() { return this.control.task }
  get connected() { return this.control.connected }
  accounts() { return this.driver.accounts() }
  accountInfo() { return this.driver.accountInfo() }
  defaultProxy() { return this.driver.defaultProxy?.() }
  refresh() { return this.driver.refresh?.() }
  exclusive(fn) { return this.control.exclusive(fn) }

  start() { return this.control.start() }

  activeEntries() {
    return [...this.desks.values()].filter(desk=>desk.task || desk.switching)
      .map(desk=>[desk.task?.name ?? desk.switching.name,desk])
  }

  activeCount() { return this.activeEntries().length }

  state() {
    const base = this.control.state()
    const taskStates = this.activeEntries().map(([name, desk]) => ({ name, ...desk.state() }))
    const activeTasks = taskStates.map(item => item.name)
    const busy=new Set([...this.desks.values()].map(desk=>this.claims.get(desk)).filter(Boolean))
    for(const {id,alias} of this.driver.accounts()){
      if(!busy.has(id))continue
      const entry=base.accountInfo.find(a=>a.alias===alias)
      if(entry)entry.busy=true
    }
    return {
      ...base,
      controlActive: base.active ?? null,
      active: activeTasks[0] ?? base.active ?? null,
      activeTasks,
      tasks: taskStates,
      working: this.reserved.size>0,
      taskLimit: this.dispatch.settings.maxParallel,
    }
  }

  requireSlot() {
    const pending = [...this.reserved].filter(desk => !desk.task && !desk.switching).length
    if (this.activeCount() + pending >= this.dispatch.settings.maxParallel)
      throw new VideoError(`已达到最大并行制作数（${this.dispatch.settings.maxParallel}），请等待现有任务完成或先暂停查询`)
  }

  requireFree() { return this.requireSlot() }

  // 在任何异步预热前登记所有者。重连、自动换号、恢复旧回执也经过同一次登记。
  attach(desk) {
    desk.logins=this.control.logins
    desk.dispatch.logins=this.control.logins
    desk.claim=id=>{
      if(this.busy(desk,id))throw new VideoError('该账号正在制作另一条任务，请换一个账号或等待完成')
      this.claims.set(desk,id)
    }
    desk.unavailable=()=>new Set(this.driver.accounts().filter(a=>this.busy(desk,a.id)).map(a=>a.id))
    desk.onIdle=async()=>{
      if(desk.task || desk.switching || this.reserved.has(desk))return
      try { if(desk!==this.control)await desk.release() }
      finally {
        this.claims.delete(desk)
        for(const [key,value] of this.desks)if(value===desk)this.desks.delete(key)
      }
    }
    return desk
  }

  busy(desk,id) {
    if(desk!==this.control && this.control.connected && this.control.selected?.id===id)return true
    return [...this.claims].some(([owner,key])=>owner!==desk && key===id)
  }

  _deskFor(name) {
    return this.activeEntries().find(([key])=>key===name)?.[1]
  }

  async startTask(name,operation) {
    if(this.desks.has(name)||this._deskFor(name))throw new VideoError('该任务正在提交或跟踪，请勿重复操作')
    this.requireSlot()
    const desk=![...this.desks.values()].includes(this.control)
      ? this.control : this.attach(new Desk(this.driver,this.root,{...this.timing,book:this.book,sharedDriver:true}))
    this.desks.set(name,desk)
    this.reserved.add(desk)
    try { return await operation(desk) }
    finally {
      this.reserved.delete(desk)
      if(!desk.task && !desk.switching && this.desks.get(name)===desk)await desk.onIdle()
    }
  }

  send(name,plan) {
    return this.startTask(name,desk=>desk.send(name,plan))
  }

  async session(name,promptOnly=false) {
    const found=this._deskFor(name)
    if(found)return found.session(name,promptOnly)
    const account=resolveAccount(this.driver.accounts(),receipt(directory(this.root,name)))
    if([...this.claims.values()].includes(account.id))throw new VideoError('原账号正在制作另一条任务，请稍后核对会话')
    if(![...this.desks.values()].includes(this.control))return this.control.session(name,promptOnly)
    return this.temporary(desk=>desk.session(name,promptOnly))
  }

  retrieve(name,candidate) {
    return this.startTask(name,desk=>{
      desk.claim(resolveAccount(this.driver.accounts(),receipt(directory(this.root,name))).id)
      return desk.retrieve(name,candidate)
    })
  }

  recover(name) {
    return this.startTask(name,desk=>{
      desk.claim(resolveAccount(this.driver.accounts(),receipt(directory(this.root,name))).id)
      return desk.recover(name)
    })
  }

  async resume(name,background=false) {
    const found=this._deskFor(name)
    if(found)return found.resume(name,background)
    return this.startTask(name,desk=>{
      const account=resolveAccount(this.driver.accounts(),receipt(directory(this.root,name)))
      desk.claim(account.id)
      return desk.resume(name,background)
    })
  }

  pause(name) {
    const desk=this._deskFor(name)
    if(!desk)throw new VideoError('该任务当前没有在查询')
    return desk.pause(name)
  }

  async discuss(input,fn) {
    if(![...this.desks.values()].includes(this.control))return this.control.discuss(input,fn)
    return this.temporary(desk=>desk.discuss(input,fn))
  }

  // 讨论和会话核对不创建制作回执，临时连接用完立即归还。
  async temporary(operation) {
    const desk=this.attach(new Desk(this.driver,this.root,{...this.timing,book:this.book,sharedDriver:true}))
    try { return await operation(desk) } finally { await desk.close() }
  }
  connect(alias) { return this.control.connect(alias) }
  disconnect() { return this.control.disconnect() }
  checkQuota(alias) { return this.control.checkQuota(alias) }
  configure(input) {
    return this.control.configure(input).then(() => {
      for (const desk of this.desks.values()) desk.dispatch.settings = this.control.dispatch.settings
      return this.state()
    })
  }
  manage(input) { return this.control.manage(input) }

  async close() {
    const unique = new Set([this.control, ...this.desks.values()])
    await Promise.all([...unique].map(desk => desk.close()))
    await this.driver.close()
  }
}
