import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { join, resolve } from 'node:path'
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { version,buildId } from '../server/connection/service.mjs'
import { serve } from '../server/http.mjs'

// 子进程运行实际命令，工作区、账号库和本地工作台响应均隔离。
function isolatedCli(t) {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'muse-cli-'))
  t.after(() => dir.remove())
  const accounts = join(dir.path, 'accounts')
  const init = join(dir.path, 'init.mjs')
  const env = { ...process.env, MUSE_VIDEO_ACCOUNTS: accounts, MUSE_VIDEO_PORT: '43127',
    MUSE_VAULT_BACKEND: 'env', MUSE_VAULT_KEY: randomBytes(32).toString('hex') }
  function run(script, args, setup) {
    writeFileSync(init, setup)
    return promisify(execFile)(process.execPath, ['--import', pathToFileURL(init).href, resolve('tools', script), ...args],
      { cwd: dir.path, windowsHide: true, timeout: 10_000, env })
  }
  return { root: dir.path, accounts, run }
}

test('独立 CLI 发现登录失效后，工作台下次打开能看到需重新登录', async t => {
  const { root, accounts, run } = isolatedCli(t)
  writeFileSync(join(root, 'plan.json'), JSON.stringify({ alias: '甲', prompt: 'prompt.txt', inputs: [] }))
  writeFileSync(join(root, 'prompt.txt'), '本地测试')
  // 模拟本地记录仍可用但凭据已失效。缺少凭据会在启动协议进程前返回 AUTH_EXPIRED。
  await assert.rejects(run('muse_job.mjs', ['run', 'runs/expired', 'plan.json'], `
    import { openStudio } from '${new URL('../server/studio.mjs', import.meta.url).href}'
    import { markDisconnected } from '${new URL('../server/accounts.mjs', import.meta.url).href}'
    const localFetch=globalThis.fetch
    let first=true
    globalThis.fetch = async (url,...args) => {
      if(first){first=false;throw Object.assign(Error(), { cause: { code: 'ECONNREFUSED' } })}
      if(new URL(url).hostname!=='127.0.0.1')throw Error('nonlocal request')
      return localFetch(url,...args)
    }
    const studio = await openStudio()
    const { accountId } = await studio.fleet.create({ name: '甲', tags: [], driver: 'protocol' })
    await markDisconnected(studio.fleet, accountId)
    await studio.close()
  `), /登录已失效/)
  const db = new DatabaseSync(join(accounts, 'fleet.db'), { readOnly: true })
  try { assert.equal(db.prepare('SELECT connection FROM account_state').get().connection, 'auth_required') }
  finally { db.close() }
})

test('CLI 账号列表仅将已就绪的账号显示为已连接', async t => {
  const { run } = isolatedCli(t)
  for (const phase of ['ready', 'connecting', 'retrying', 'error']) {
    const { stdout } = await run('workbench.mjs', ['accounts'], `
      // 保持临时工作区，不读取项目的桌面端口记录。
      process.chdir = () => {}
      const {workspaceId}=await import('${new URL('../server/connection/endpoint.mjs',import.meta.url).href}')
      globalThis.fetch = async (url, { headers }) => Response.json(url.endsWith('/api/identity')
        ? { app: 'muse-video', workspace: headers['X-Muse-Workspace'],version:'${version}',buildId:'${buildId}',store:workspaceId(process.env.MUSE_VIDEO_ACCOUNTS) }
        : { accounts: ['甲'], alias: '甲', phase: '${phase}', active: null })
    `)
    assert.deepEqual(JSON.parse(stdout), { accounts: ['甲'], connected: phase === 'ready' ? '甲' : null, active: null }, phase)
  }
})

test('CLI 与工作台共用一个已预热账号。中文参考图按原名送达，续查不发第二次', async t => {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'muse-agent-'))
  let warms = 0, sends = 0
  const events = []
  const app = await serve({
    root: join(dir.path, 'runs'),
    timing: { poll: 30 },
    open: async () => ({
      accounts: () => [{ alias: '猫', id: 'original' }],
      async warm() { warms++ }, async ping() {}, async close() {},
      async quota(){ return {planType:'FREE',usedPercent:10} },
      fleet: {
        protocolSessions: async () => ({ sessions: [] }),
        protocolChatHistory: async (_, sessionId) => ({ events, maxSeq: 0, sessionId }),
        protocol: { ensureGroupSession: async () => 'fresh' },
        uploads: { async saveBuffer(name, type, bytes) {
          assert.equal(name, '人设图.png')
          assert.equal(type, 'image/png')
          assert.equal(bytes.toString(), 'image')
          return { id: 'fixture' }
        } },
        async sendProtocolChat(id, { text }) {
          sends++
          assert.equal(id, 'original')
          events.push({ seq: 1, role: 'user', text, files: [{ name: '人设图.png', byteLen: 5 }] },
            { seq: 2, role: 'assistant', files: [{ name:'movie.mp4', mime:'video/mp4', path:'movie' }] })
          return { sent: true }
        },
        async protocolMedia() { return { buffer: Buffer.from('0000ftypmock') } }
      }
    })
  })
  t.after(async () => { await app.close(); dir.remove() })
  writeFileSync(join(dir.path, 'prompt.txt'), '本地测试')
  writeFileSync(join(dir.path, 'ref.png'), 'image')
  writeFileSync(join(dir.path, 'plan.json'), JSON.stringify({
    title: '演示', alias: '猫', prompt: 'prompt.txt', inputs: [{ name:'人设图.png', mime:'image/png', path:'ref.png' }]
  }))
  async function cli(...command) {
    const { stdout } = await promisify(execFile)(process.execPath, [resolve('tools/muse_job.mjs'), ...command], {
      cwd: dir.path, windowsHide: true, timeout: 10_000,
      env: { ...process.env, MUSE_VIDEO_PORT: new URL(app.url).port, MUSE_STUDIO_DIR: dir.path }
    })
    return JSON.parse(stdout)
  }
  writeFileSync(join(dir.path,'no-alias.json'),JSON.stringify({title:'未选账号',prompt:'prompt.txt',inputs:[]}))
  await assert.rejects(cli('send','runs/no-alias','no-alias.json'), /指定账号别名/)
  assert.equal(sends,0)
  assert.equal(warms,0)
  assert.equal((await cli('connect', '猫')).phase, 'ready')
  // 显式隔离外部命令的工作区，主工程即使正在跟踪作品也不能读到它的端口。
  using other=mkdtempDisposableSync(join(tmpdir(),'other-workspace-'))
  await assert.rejects(promisify(execFile)(process.execPath,['--import','data:text/javascript,process.chdir%3D()%3D%3E%7B%7D',resolve('tools/workbench.mjs'),'accounts'],{
    cwd:other.path,windowsHide:true, env:{...process.env,MUSE_VIDEO_PORT:new URL(app.url).port,MUSE_STUDIO_DIR:dir.path}
  }),/其他工作区/)
  assert.equal((await cli('run', 'runs/acting', 'plan.json')).status, 'downloaded')
  assert.equal((await cli('fetch', 'runs/acting')).status, 'downloaded')
  await assert.rejects(cli('send', 'runs/acting', 'plan.json'), /已有回执/)
  assert.equal(warms, 1)
  assert.equal(sends, 1)
})

test('账号命令区分缓存与按别名实查，不输出标识和代理，查额不需要开启网页',async t=>{
  const {run}=isolatedCli(t)
  const init=`
    process.chdir=()=>{}
    globalThis.fetch=async(url,{headers,body})=>{
      if(url.endsWith('/api/identity')) return Response.json({app:'muse-video',workspace:headers['X-Muse-Workspace'],
        version:'${version}',buildId:'${buildId}',store:(await import('${new URL('../server/connection/endpoint.mjs',import.meta.url).href}')).workspaceId(process.env.MUSE_VIDEO_ACCOUNTS)})
      const item={alias:'甲',key:'unlisted-id',proxy:'unlisted-proxy',quota:{planType:'FREE',remainingPercent:82,checkedAt:'2026-12-29T08:00:00Z'}}
      if(url.includes('/api/state'))return Response.json({phase:'idle',accounts:['甲'],accountInfo:[item]})
      if(url.endsWith('/api/control')&&JSON.parse(body).action==='quota'&&JSON.parse(body).alias==='甲')return Response.json(item)
      throw Error('unexpected action')
    }
  `
  const cache=(await run('workbench.mjs',['accounts'],init)).stdout
  const live=(await run('workbench.mjs',['quota','甲'],init)).stdout
  assert.doesNotMatch(cache+live,/unlisted/)
  assert.equal(JSON.parse(cache).usage[0].source,'cached')
  assert.equal(JSON.parse(live).source,'live')
  assert.equal(JSON.parse(live).remainingPercent,82)
  await assert.rejects(run('workbench.mjs',['quota'],init),/别名/)
})

test('工作台真实上传入口对仅免费请求重新实查，余额耗尽不建会话，恢复后仅发送一次',async t=>{
  const dir=mkdtempDisposableSync(join(tmpdir(),'me-free-cli-'))
  let balance=15,calls=0,sessions=0
  const app=await serve({root:join(dir.path,'runs'),open:async()=>({
    accounts:()=>[{alias:'演示',id:'demo'}],async warm(){},async close(){},async drop(){},
    async quota(){calls++;return {planType:'FREE',usedPercent:100-balance,extraBalance:500}},
    fleet:{protocolSessions:async()=>({sessions:[]}),protocol:{ensureGroupSession:async()=>{sessions++;return 'fresh'}},
      protocolChatHistory:async(_,sessionId)=>({sessionId,maxSeq:0,events:[]}),
      async sendProtocolChat(_,input){assert.match(input.text,/仅用现有免费套餐基础额度/);return {sent:true}}}
  })})
  t.after(async()=>{await app.close();dir.remove()})
  const post=(path,body)=>fetch(app.url+'/api/'+path,{method:'POST',body,headers:{'X-Muse-Video':'1'}})
  const verified=await (await post('control',JSON.stringify({action:'quota',alias:'演示'}))).json()
  assert.equal(verified.quota.remainingPercent,15)
  const form=new FormData()
  for(const [k,v] of Object.entries({name:'test-free',alias:'演示',mode:'agent',prompt:'创意'}))form.set(k,v)
  balance=0
  const blocked=await post('jobs/free',form)
  assert.equal(blocked.status,409)
  assert.match((await blocked.json()).error,/免费基础额度已用尽/)
  assert.equal(sessions,0)
  balance=15
  const accepted=await post('jobs/free',form)
  assert.equal(accepted.status,202,await accepted.text())
  assert.equal(sessions,1)
  assert.equal(calls,3)
})
