import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { accountKey, VideoError } from '../video.mjs'
import { writeAtomic } from '../projects.mjs'

const amount = n => Number.isFinite(n) && n >= 0 ? n : null
const percent = n => amount(n) !== null && n <= 100 ? n : null

function dateOf(value) {
  if (!value) return null
  const date = new Date(typeof value === 'number' && value < 1e11 ? value * 1000 : value)
  return Number.isNaN(date.valueOf()) ? null : date.toISOString()
}

// 额度反映订阅用量。没有视频剩余条数，不将未知百分比当作还有全部额度。
function snapshot(data) {
  const unlimited = data.unlimited === true
  const usedPercent = unlimited ? null : percent(data.usedPercent)
  const extraBalance = amount(data.extraBalance)
  const extraTotal = amount(data.extraTotal)
  const extraLabel = typeof data.extraLabel === 'string' && data.extraLabel.trim() || null
  const planType = typeof data.planType === 'string' && /^[A-Za-z][A-Za-z0-9_-]*$/.test(data.planType)
    ? data.planType.toUpperCase() : null
  if (!unlimited && usedPercent === null && extraBalance === null && !extraLabel && !planType)
    throw new VideoError('未返回可用的订阅额度')
  return {
    planType, unlimited, usedPercent, remainingPercent: usedPercent === null ? null : 100 - usedPercent,
    resetAt: dateOf(data.resetAt), extraBalance, extraTotal, extraLabel,
    extraUsedPercent: extraTotal && extraBalance !== null ? percent((extraTotal - extraBalance) / extraTotal * 100) : null,
    checkedAt: new Date().toISOString(), error: null
  }
}

// 仅用于本次发送前的实查。排序可利用旧记录或预估，授权不能由排序结果推导。
export function freeBlockReason(q) {
  if (!q?.checkedAt || q.stale || q.error || q.estimatedReset ||
      (q.resetAt && Date.parse(q.resetAt)<=Date.now()))
    return '无法实查免费基础额度，已停止提交' + (q?.error?' · '+q.error:'')
  if (q.planType!=='FREE') return '未确认是免费套餐，已停止提交'
  if (!q.unlimited && percent(q.remainingPercent)===null) return '免费基础余量未知，已停止提交'
  if (!q.unlimited && q.remainingPercent===0) return '免费基础额度已用尽，未使用额外额度'
  return null
}

function priority(q) {
  if (!q || q.stale || (!q.unlimited && q.remainingPercent === null)) return 1
  if (q.remainingPercent === 0) return q.extraBalance === 0 ? 4 : 3
  return q.planType === 'FREE' ? 0 : 2
}

// 只在显式 refresh 时查询。状态读取、排序、心跳均只看缓存。
export class QuotaBook {
  constructor(directory) {
    this.path = directory && join(directory, 'quota.json')
    this.entries = {}
    if (!this.path || !existsSync(this.path)) return
    try {
      const entries = JSON.parse(readFileSync(this.path, 'utf8'))
      if (!entries || typeof entries !== 'object' || Array.isArray(entries) ||
        !Object.entries(entries).every(([k,v]) => /^[0-9a-f]{64}$/.test(k) && v && typeof v === 'object'))
        throw new Error('不支持的额度格式')
      this.entries = entries
    } catch (cause) {
      throw new VideoError('额度缓存读取失败，请检查 quota.json', { cause })
    }
  }

  save() {
    if (this.path) writeAtomic(this.path, this.entries)
  }

  get(id) {
    const data = this.entries[accountKey(id)]?.data
    if (!data) return null
    const reset = Date.parse(data.resetAt)
    const expired = reset <= Date.now()
    // 仅从上一次成功实查之后的重置点推算。缓存本身保留实查用量、时间和额外余额。
    if (expired && reset > Date.parse(data.checkedAt) && !data.error && !data.unlimited &&
        percent(data.remainingPercent) !== null && data.remainingPercent < 100) {
      return { ...data, usedPercent: 0, remainingPercent: 100, estimatedReset: true, stale: false }
    }
    return { ...data, estimatedReset: false, stale: Boolean(data.error || expired) }
  }

  rank(id) { return priority(this.get(id)) }
  depleted(id) { return this.rank(id) === 4 }

  async refresh(id, read) {
    const key = accountKey(id)
    if (this.entries[key]?.retryAt > Date.now()) return this.get(id)
    let data,retryAt
    try {
      const response=await read()
      if(response?.limited && Number.isFinite(response.retryAfter) && response.retryAfter>0){
        retryAt=Date.now()+response.retryAfter*1000
        throw new VideoError('额度查询频繁')
      }
      data = snapshot(response)
    } catch (error) {
      const old = this.entries[key]?.data
      const reason = retryAt ? '额度查询频繁，稍后再试' : error?.code === 'TIMEOUT' ? '额度查询超时' :
        ['AUTH_EXPIRED','AUTH_REQUIRED'].includes(error?.code) ? '登录已失效' : '额度暂不可用'
      data = { planType: null, unlimited: false, usedPercent: null, remainingPercent: null,
        resetAt: null, extraBalance: null, extraTotal: null, extraLabel: null, extraUsedPercent: null, checkedAt: null,
        ...old, error: reason }
    }
    this.entries[key] = { ...this.entries[key], data, retryAt }
    this.save()
    return this.get(id)
  }

  used(id) {
    const key = accountKey(id)
    const turn = Object.values(this.entries).reduce((max, row) => Math.max(max, row.turn || 0), 0) + 1
    this.entries[key] = { ...this.entries[key], turn }
    this.save()
  }

  forget(id) {
    delete this.entries[accountKey(id)]
    this.save()
  }

  order(accounts, strategy = 'highest') {
    const choices = accounts.map(account => {
      const q = this.get(account.id)
      const rank = priority(q)
      const left = rank === 1 ? 0 : rank === 3 ? q.extraBalance ?? -1 :
        q.unlimited ? Infinity : q.remainingPercent
      const turn = this.entries[accountKey(account.id)]?.turn || 0
      return { account, rank, left, turn }
    })
    choices.sort((a,b) => a.rank - b.rank ||
      (strategy === 'sequence' ? 0 : b.left - a.left || a.turn - b.turn))
    return choices.map(item => item.account)
  }
}
