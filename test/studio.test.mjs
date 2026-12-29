import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { openStudio, openWorkbench } from '../server/studio.mjs'
import { verifyStudio } from '../server/studio-adapter.mjs'

test('安装版的账号、凭据、代理与浏览器组件提供工作台使用的接口',()=>{
  verifyStudio()
})

// 模拟 Studio 安装目录，覆盖生产加载路径，不打开真实账号库。
function installation(t) {
  const home = mkdtempDisposableSync(join(tmpdir(), 'studio-fixture-'))
  t.after(() => home.remove())
  function write(path, data) {
    const file = join(home.path, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, data)
  }
  write('data/fleet.db', '')
  write('package.json', '{"type":"module"}')
  write('apps/server/node_modules/@muse/shared/package.json', '{}')
  write('packages/shared/node_modules/zod/package.json', '{}')
  write('apps/server/dist/drivers/muse/proxy.js', "export const sanitizeProxyDisplay = () => '夹具代理'")
  write('apps/server/dist/core/lock.js', `
    let locked = false
    export function acquireDirLock() {
      if (locked) throw Error('数据目录已被另一 Muse 实例占用')
      locked = true
      return { release() { locked = false } }
    }`)
  write('apps/server/dist/drivers/muse/bridge.js', `
    export const pools = []
    export class BridgePool {
      events = []
      constructor() { pools.push(this.events) }
      async call(url, method, { accountId }) {
        this.events.push([accountId, method])
        if (accountId === 'fault') return { ok: false }
        return { ok: true }
      }
      async closeAll() { this.events.push('closeAll') }
    }`)
  write('apps/server/dist/core/fleet.js', `
    export class Fleet {
      prefs = { async load() {}, vault: { close() {} } }
      proxyPrefs = { value:{mode:'static',staticProxyDisplay:'http://demo.invalid:8000'},async load() {} }
      mock = this.hub = this.dispatch = { close() {} }
      db = { close() {}, one(){return {proxyMode:'direct'}} }
      accounts() {
        return [{ name: '测试', accountId: 'x', driver: 'mock' },
          ...['a','b','fault'].map(accountId => ({ accountId, name: accountId.toUpperCase(), driver: 'protocol', tags: ['隐私'] })),
          { name: 'C', accountId: 'c', driver: 'protocol', connection: 'auth_required' }]
      }
      constructor({ seed, background, bridge }) {
        if (seed !== false || background !== false) throw Error('禁止后台巡检')
        this.protocol = {
          peerCall: (accountId, method) => bridge.call('', method, { accountId }),
          close: () => bridge.closeAll(),
        }
        this.read = id => bridge.call('', 'chat.history', { accountId: id })
      }
      async close() { throw Error('不能动已有群任务') }
    }`)
  return home.path
}

test('只显示 Studio 协议账号，单号实查，切换前须释放旧池', async t => {
  const home = installation(t)
  const { pools } = await import(pathToFileURL(join(home, 'apps/server/dist/drivers/muse/bridge.js')))
  const studio = await openStudio(home)
  try {
    await assert.rejects(openStudio(home), { code: 'STUDIO_BUSY' })
    assert.deepEqual(studio.accounts().map(a => a.alias), ['A', 'B', 'FAULT', 'C'])
    assert.deepEqual(studio.accounts()[0], { id: 'a', alias: 'A' })
    await assert.rejects(studio.warm('c'), { code: 'AUTH_EXPIRED' })
    await assert.rejects(studio.warm('fault'), { code: 'VM_UNAVAILABLE' })
    await studio.warm('a')
    await studio.ping('a')
    await studio.fleet.read('a')
    await assert.rejects(studio.warm('b'))
    await assert.rejects(studio.ping('b'))
    await assert.rejects(studio.fleet.read('b'))
    await studio.drop('a')
    await assert.rejects(studio.ping('a'))
    await studio.warm('b')
    await studio.fleet.read('b')
  } finally {
    await studio.close()
  }
  assert.deepEqual(pools, [
    [['fault', 'vm.health'], 'closeAll'],
    [['a', 'vm.health'], ['a', 'vm.health'], ['a', 'chat.history'], 'closeAll'],
    [['b', 'vm.health'], ['b', 'chat.history'], 'closeAll'],
  ])
  await assert.rejects(studio.warm('a'))
  await studio.close()
  const again = await openStudio(home)
  await again.close()
})

test('仅浏览和断开后释放 Studio 的账号库，连接时独占，失败也释放', async t => {
  const home = installation(t)
  const desk = await openWorkbench(home)
  assert.equal(desk.defaultProxy().display,'夹具代理')
  assert.equal(desk.accountInfo()[0].proxyMode,'direct')
  const available = async () => (await openStudio(home)).close()
  await available()
  await desk.warm('a')
  await assert.rejects(openStudio(home), { code: 'STUDIO_BUSY' })
  await desk.drop('a')
  await available()
  await desk.refresh()
  await assert.rejects(desk.warm('fault'), { code: 'VM_UNAVAILABLE' })
  await available()
  await desk.close()
})

test('冷启动账号查询与常驻制作统一由 SOCKS5 代理解析域名，显式本机解析仍受尊重',async()=>{
  const {AccountBridges}=await import('../server/connection/bridges.mjs')
  const before=process.env.MUSE_VIDEO_PROXY_DNS
  const host='socks5://127.0.0.1:7890'
  const bridge=new AccountBridges(()=>({async call(url){return url},async closeAll(){}}))
  try{
    delete process.env.MUSE_VIDEO_PROXY_DNS
    const param={accountId:'one'}
    assert.equal(await bridge.call(host,'quota.read',param),'socks5h://127.0.0.1:7890')
    bridge.select('one')
    assert.equal(await bridge.call(host,'vm.health',param),'socks5h://127.0.0.1:7890')
    process.env.MUSE_VIDEO_PROXY_DNS='0'
    assert.equal(await bridge.call(host,'quota.read',{accountId:'other'}),host)
    assert.equal(await bridge.call(host,'vm.health',param),host)
  }finally{
    if(before===undefined)delete process.env.MUSE_VIDEO_PROXY_DNS
    else process.env.MUSE_VIDEO_PROXY_DNS=before
  }
})
