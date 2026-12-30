import {existsSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {workspace,writeAtomic} from '../projects.mjs'
import {VideoError,accountKey} from '../video.mjs'
import {QuotaBook, freeBlockReason} from '../quota/index.mjs'

// 出口地址簿只保存可复用的副本，已应用的默认地址和单号地址保持不变。
export function independentEdit({action,alias},activeAlias) {
  if (action==='add' || action==='saveProxyPreset' || action==='removeProxyPreset') return true
  return ['rename','proxy','login'].includes(action) && typeof alias==='string' && alias.trim()!==activeAlias
}

function policy(input) {
  const { strategy, idleMinutes, autoWarm, maxParallel }=input
  if(!['highest','sequence'].includes(strategy) || typeof autoWarm!=='boolean' ||
     !Number.isSafeInteger(idleMinutes) || idleMinutes<0 || !Number.isSafeInteger(idleMinutes*60000) ||
     !Number.isSafeInteger(maxParallel) || maxParallel<1)
    throw new VideoError('请检查调度顺序、最大并行制作数与空闲回收时间')
  return { strategy, idleMinutes, autoWarm, maxParallel }
}

export class Dispatch {
  constructor(driver,root,book,logins=new Map()) {
    const directory=join(workspace(root),'settings')
    this.file=join(directory,'dispatch.json')
    this.driver=driver
    this.logins=logins
    this.book=book ?? new QuotaBook(directory)
    try {
      this.settings=existsSync(this.file) ? policy({maxParallel:1,...JSON.parse(readFileSync(this.file,'utf8'))}) :
        { strategy:'highest', idleMinutes:15, autoWarm:false, maxParallel:1 }
    } catch(cause) { throw new VideoError('调度设置无法读取，请核对 settings/dispatch.json',{cause}) }
  }

  configure(input) {
    const next=policy({...this.settings,...input})
    writeAtomic(this.file,next)
    this.settings=next
  }

  describe() {
    const info=this.driver.accountInfo?.() || []
    return this.driver.accounts().map(({id,alias})=>({
      alias,...info.find(a=>a.alias===alias),key:accountKey(id),quota:this.book.get(id),
      signingIn:this.logins.has(alias)||undefined
    }))
  }

  async refresh(id) {
    if (this.driver.quota) return this.book.refresh(id,()=>this.driver.quota(id))
  }

  // 每次只探测实际入选者。刷新使其跌出首位时，已探测的账号仍可回选，但不二次查询。
  async select({pinned,exclude,using,freeOnly=false},connect,recoverable) {
    const needsLogin=new Set(this.driver.accountInfo?.().filter(a=>a.needsLogin).map(a=>a.alias))
    const list=pinned ? [pinned] : this.driver.accounts().filter(a=>
      !(exclude instanceof Set ? exclude.has(a.id) : a.id===exclude) && !needsLogin.has(a.alias) && !this.logins.has(a.alias))
    if(!list.length && exclude instanceof Set && exclude.size)throw new VideoError('暂无其他可用账号，可稍后继续制作')
    if(!list.length && this.logins.size)throw new VideoError('账号正在登录，请稍后再试')
    const checked=new Map()
    let problem
    while(list.length) {
      const first=()=>this.book.order(list,this.settings.strategy)[0]
      const account=first()
      const {id}=account
      try { await connect(account) }
      catch(error) {
        if(pinned||!recoverable(error))throw error
        problem=error
        list.splice(list.indexOf(account),1)
        continue
      }
      if(using && (this.driver.quota || freeOnly)) {
        if(!checked.has(id))checked.set(id,await this.refresh(id))
        const blocked=freeOnly && freeBlockReason(checked.get(id))
        if(blocked){
          problem=new VideoError(blocked)
          if(pinned)throw problem
          list.splice(list.indexOf(account),1)
          continue
        }
        if(!pinned && first().id!==id)continue
        if(this.book.depleted(id))throw new VideoError('该账号额度已用尽，请切换账号或等待重置')
        this.book.used(id)
      }
      return account
    }
    throw problem ?? new VideoError('没有可用的账号，请先添加或重新登录')
  }

  async finishVideo({dir},id) {
    if(!this.driver.quota) return
    const path=join(dir,'quota-finished.json')
    if(existsSync(path))return
    const data=await this.refresh(id)
    writeAtomic(path,{at:new Date().toISOString(),error:data.error})
  }
}
