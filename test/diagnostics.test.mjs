import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, existsSync, mkdirSync, mkdtempDisposableSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { fork } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Desk, explanation } from '../server/desk.mjs'
import { VideoError } from '../server/video.mjs'
import { httpFailure, recentFailures } from '../server/diagnostics.mjs'

test('未知错误按操作提示，保留可操作的业务提示，校验与预期中断不占用诊断记录', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(),'muse-failures-'))
  const fail = error => httpFailure(dir.path, '/api/jobs', error)
  assert.doesNotMatch(explanation(Error('private')), /账号|登录|private/)
  const rejected = fail(new VideoError('请先确认创作方案'))
  assert.equal(rejected.status,409)
  assert.equal(rejected.error,'请先确认创作方案')
  for (const code of ['AUTH_EXPIRED','AUTH_REQUIRED','STUDIO_MISSING']) {
    const reply = fail(Object.assign(Error('private'),{code}))
    assert.equal(reply.status,503)
    if(code==='STUDIO_MISSING')assert.equal(reply.code,code)
  }
  fail(new DOMException('private','AbortError'))
  assert.deepEqual(readdirSync(dir.path),[])
  for(const code of ['TIMEOUT','NETWORK_ERROR']){
    const reply=fail(Object.assign(Error('private'),{code}))
    assert.equal(reply.status,503)
    assert.match(reply.error,/连接中断/)
  }
  assert.deepEqual(recentFailures(dir.path).map(r=>r.code),['NETWORK_ERROR','TIMEOUT'])
  for (const [path,description] of [
    ['/api/projects?name=private',/作品/], ['/api/export',/导出/], ['/api/accounts',/账号/],
    ['/api/jobs',/回执/], ['/api/discussion',/讨论/], ['/api/import',/导入/], ['/api/video/private',/原片/]
  ]) {
    const reply = httpFailure(dir.path,path,Object.assign(Error('private'),{code:'private'}))
    assert.equal(reply.status,503)
    assert.match(reply.error,description)
    assert.doesNotMatch(JSON.stringify(reply),/private/)
  }
  assert.equal(recentFailures(dir.path).length,9)
})

test('脱敏从写入开始，回读时重新校验，单行损坏不丢弃有效记录', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(),'muse-failures-'))
  const log = join(dir.path,'diagnostics.jsonl')
  const secret = 'private-account private-proxy private-file private-content'
  assert.equal(httpFailure(dir.path,'/api/private?name=private',Object.assign(new SyntaxError(secret),{code:secret})).status,400)
  assert.equal(httpFailure(dir.path,'/api/video/%private',new URIError(secret)).status,400)
  const wrapped = new VideoError('无法导入视频',{cause:Object.assign(Error(secret),{code:'ENOSPC'})})
  assert.equal(httpFailure(dir.path,'/api/import',wrapped).error,wrapped.message)
  const bytes = readFileSync(log,'utf8')
  assert.doesNotMatch(bytes,/private/)
  const rows = recentFailures(dir.path)
  assert.equal(rows.length,3)
  assert.match(rows[0].kind,/空间/)
  assert.match(rows[1].kind,/地址/)
  assert.match(rows[2].kind,/格式/)
  appendFileSync(log,'{broken\n'+JSON.stringify({at:secret,scene:'import',kind:'unknown',message:secret})+'\n')
  const recovered = recentFailures(dir.path)
  assert.deepEqual(recovered.filter(row=>row.at),rows)
  assert.match(recovered.find(row=>!row.at).message,/损坏/)
  assert.doesNotMatch(JSON.stringify(recovered),/private/)
})

test('诊断轮换可跨文件查看最近失败，写入受阻时保留原提示并说明记录失败', () => {
  using dir = mkdtempDisposableSync(join(tmpdir(),'muse-failures-'))
  const log = join(dir.path,'diagnostics.jsonl')
  httpFailure(dir.path,'/api/review',Error('private'))
  const first = readFileSync(log,'utf8')
  writeFileSync(log,first.padEnd(64 * 1024,' '))
  httpFailure(dir.path,'/api/export',Error('private'))
  assert.equal(readdirSync(dir.path).length,2)
  assert.deepEqual(recentFailures(dir.path).map(row=>row.scene),['导出','审片'])
  assert.equal(httpFailure(dir.path,'/api/input',Object.assign(Error('private'),{code:'ENOENT'})).status,404)
  const reply = httpFailure(log,'/api/preview',Error('private'))
  assert.match(reply.error,/预览/)
  assert.match(reply.error,/诊断/)
  assert.doesNotMatch(reply.error,/private|muse-failures/)
})

test('空闲心跳中断也记入历史，恢复后再次故障独立计数', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(),'muse-heartbeat-'))
  let failure = Object.assign(Error('private'),{code:'TIMEOUT'})
  const desk = new Desk({
    accounts:()=>[{id:'private-id',alias:'private-alias'}],
    async warm(){}, async drop(){}, async close(){},
    async ping(){throw failure}
  },dir.path)
  try {
    await desk.connect('private-alias')
    await desk.tick('ping')
    assert.equal(desk.state().phase,'retrying')
    assert.deepEqual(recentFailures(dir.path).map(r=>[r.operation,r.code]),[['gateway.ping','TIMEOUT']])
    await desk.tick('retry')
    failure = Error('private')
    await desk.tick('ping')
    assert.equal(desk.state().phase,'error')
    assert.deepEqual(recentFailures(dir.path).map(item=>item.scene),['后台连接','后台连接'])
    assert.doesNotMatch(readFileSync(join(dir.path,'diagnostics.jsonl'),'utf8'),/private/)
  } finally {await desk.close()}
})

test('后台因调度文件损坏启动失败，保留诊断、释放临时账号库并自然退出', async () => {
  using dir = mkdtempDisposableSync(join(tmpdir(),'muse-startup-'))
  const store = join(dir.path,'accounts'), runs = join(dir.path,'runs')
  mkdirSync(join(dir.path,'settings'))
  writeFileSync(join(dir.path,'settings','dispatch.json'),'private-input')
  const child = fork(new URL('../server/connection/service.mjs',import.meta.url),['0','false'],{
    cwd:dir.path,windowsHide:true,timeout:10000,execArgv:['--disable-warning=ExperimentalWarning'],
    stdio:['ignore','ignore','ignore','ipc'],
    env:{...process.env,MUSE_VIDEO_ACCOUNTS:store,MUSE_VAULT_BACKEND:'env',MUSE_VAULT_KEY:randomBytes(32).toString('hex')}
  })
  const done = once(child,'exit')
  const [reply] = await Promise.race([once(child,'message'),done])
  if (child.connected) child.disconnect()
  assert.deepEqual(await done,[0,null])
  assert.match(reply.error,/dispatch\.json/)
  assert.equal(existsSync(join(store,'fleet.lock')),false)
  assert.deepEqual(recentFailures(runs).map(item=>item.scene),['后台启动'])
  assert.doesNotMatch(readFileSync(join(runs,'diagnostics.jsonl'),'utf8'),/private-input|dispatch\.json/)
})
