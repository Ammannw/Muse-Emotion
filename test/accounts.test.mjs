import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdtempDisposableSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { EventEmitter } from 'node:events'
import { manage, defaultProxy, markDisconnected } from '../server/accounts.mjs'
import { privateLogin } from '../server/accounts/private-login.mjs'
import { VideoError, accountKey } from '../server/video.mjs'
import { resolveAccount, Desk } from '../server/desk.mjs'
import { openWorkbench } from '../server/studio.mjs'
import { serve } from '../server/http.mjs'
import { AccountBridges } from '../server/connection/bridges.mjs'
import { studioComponents } from '../server/studio-adapter.mjs'

const {Fleet,vault:{LocalVault}}=studioComponents()

const secret = () => randomBytes(32).toString('hex')
const cookie = () => 'hatch_sess=' + secret()

// 真实临时库，随机测试密钥。网络和登录窗口由独立替身提供。
function fixture(t, factory) {
  const tmp = mkdtempDisposableSync(join(tmpdir(), 'mv-账号-'))
  t.after(() => tmp.remove())
  const dir = join(tmp.path, 'data')
  const key = secret()
  const stub = {
    calls: 0,
    async call(url, method, params) {
      this.calls++
      assert.equal(method, 'account.verify')
      assert.equal(params.discoverIdentity, true)
      if (this.fault) throw this.fault
      return { ok: true, vmId: 'test-vm', remoteIdentity: 'test-user' }
    },
    async closeAll() {},
  }
  const open = () => {
    const vault = new LocalVault(join(dir, 'vault'), { backendId: 'env', env: { MUSE_VAULT_KEY: key } })
    const bridge = new AccountBridges(factory || (() => stub))
    const fleet = new Fleet({ dir, vault, seed: false, background: false, bridge })
    bridge.identity = id => fleet.db.one('SELECT remoteIdentity FROM protocol_accounts WHERE accountId=?',id)?.remoteIdentity
    let closed = false
    const studio = {
      dir, bridge:stub, fleet, vault,
      // 测试数据只能从本次隔离登录窗口进入，走生产身份校验及保存逻辑。
      async privateLogin(url,signal,verify) {
        const token=studio.nextLogin ?? cookie()
        studio.nextLogin=undefined
        return verify(token,undefined,signal)
      },
      accounts: () => fleet.accounts().map(a => ({ alias: a.name, id: a.accountId })),
      accountInfo: () => fleet.accounts().map(a => ({alias: a.name,needsLogin:a.connection==='auth_required'})),
      async warm(id) { bridge.select(id); await this.ping(id) },
      ping: id => bridge.call('', 'vm.health', {accountId:id}),
      quota: id => fleet.protocol.peerCall(id,'quota.read',{cacheDir:dir}),
      drop: id => bridge.closeAccount(id),
      async close() {
        if (closed) return
        closed = true
        await fleet.dispatch.close()
        await fleet.protocol.close()
        vault.close()
        fleet.mock.close()
        fleet.hub.close()
        fleet.db.close()
      },
    }
    t.after(() => studio.close())
    return studio
  }
  return { target:open, root:join(tmp.path,'runs') }
}

test('旧导入入口拒绝操作，改名仍能按原 ID 找回回执账号，本地凭据只存密文', async t => {
  const {target,root} = fixture(t)
  const app=await serve({root,open:()=>openWorkbench(undefined,async()=>target())})
  try {
    const response=await fetch(app.url+'/api/accounts',{
      method:'POST',headers:{'Content-Type':'application/json','X-Muse-Video':'1'},
      body:JSON.stringify({action:'import',path:root})
    })
    assert.equal(response.status,409)
    assert.deepEqual(await response.json(),{error:'不支持的账号操作'})
  } finally {await app.close()}
  const dst = target()
  assert.equal(dst.accounts().length, 0)
  const token = cookie()
  dst.nextLogin=token
  const result = await manage(dst, {action:'add', alias:'甲'})
  const [{id}] = dst.accounts()
  assert.equal(JSON.stringify(result).includes(token), false)
  assert.equal(readFileSync(join(dst.dir, 'fleet.db')).includes(token), false)
  assert.equal(readFileSync(join(dst.dir, 'vault', 'muse-cookie-' + id + '.vault')).includes(token), false)
  await manage(dst, { action: 'rename', alias: '甲', newAlias: '改名' })
  assert.equal(resolveAccount(dst.accounts(), {alias:'甲',accountKey:accountKey(id)}).alias, '改名')
})

test('默认代理只传脱敏结果，账号一键跟随默认值，保留单独直连', async t => {
  const dst = fixture(t).target()
  const url = 'socks5://u:' + secret() + '@127.0.0.1:7500'
  await manage(dst, {action:'defaultProxy',mode:'static',url})
  assert.deepEqual(defaultProxy(dst.fleet),{mode:'static',display:'socks5://***@127.0.0.1:7500'})
  assert.equal(readFileSync(join(dst.dir, 'proxy.json')).includes(url), false)
  await manage(dst, {action:'add',alias:'甲',mode:'inherit'})
  await manage(dst, {action:'add',alias:'乙',mode:'direct'})
  const [{id},other] = dst.accounts()
  const effective = async id => (await dst.fleet.protocol.getCredentials(id)).proxyUrl
  assert.ok(await effective(id) === url)
  assert.equal(await effective(other.id),'')
  await manage(dst,{action:'proxy',alias:'乙',mode:'inherit'})
  assert.ok(await effective(other.id) === url)
  await assert.rejects(manage(dst,{action:'defaultProxy',mode:'inherit'}),VideoError)
  await assert.rejects(manage(dst,{action:'defaultProxy',mode:'static',url:'bad://proxy'}),VideoError)
  assert.ok(await effective(id) === url)
  await manage(dst,{action:'defaultProxy',mode:'direct'})
  assert.equal(await effective(id),'')
})

test('登录先校验，失败不泄密、不覆盖原凭据，代理独立更新，移除只影响指定账号', async t => {
  const dst = fixture(t).target()
  const token = cookie(), url = 'http://u:' + secret() + '@127.0.0.1:8000'
  dst.nextLogin=token
  await manage(dst, { action: 'add', alias: '一' })
  await manage(dst, { action: 'add', alias: '二' })
  const [{ id }] = dst.accounts()
  await assert.rejects(manage(dst, { action: 'rename', alias: '一', newAlias: '二' }), VideoError)
  await assert.rejects(manage(dst, { action: 'login', alias: '一', method: 'cookie', cookie: ' ' }), /无痕/)
  dst.bridge.fault = Error(token)
  for (const [action, alias] of [['login', '一'], ['add', '三']]) {
    await assert.rejects(manage(dst, { action, alias }),
      e => e instanceof VideoError && !e.message.includes(token))
  }
  assert.equal((await dst.vault.get('muse-cookie-' + id)) === token, true)
  assert.equal(dst.accounts().length, 2)
  const proxy = await manage(dst, { action: 'proxy', alias: '一', mode: 'static', url })
  assert.equal(JSON.stringify(proxy).includes(url), false)
  assert.equal((await dst.vault.get('muse-proxy-' + id)) === url, true)
  await assert.rejects(manage(dst, { action: 'proxy', alias: '一', mode: 'static', url: 'bad://proxy' }), VideoError)
  assert.equal((await dst.vault.get('muse-proxy-' + id)) === url, true)
  await manage(dst, { action: 'remove', alias: '一' })
  assert.deepEqual(dst.accounts().map(a => a.alias), ['二'])
  for (const key of ['muse-cookie-', 'muse-proxy-'])
    assert.equal(existsSync(join(dst.dir, 'vault', key + id + '.vault')), false)
})

test('独立无痕窗口只接收本站登录，沿用代理并在验证及取消后关闭', async t => {
  const dst=fixture(t).target()
  const browser=new EventEmitter(), page=new EventEmitter()
  const controller=new AbortController()
  let opens=0, closes=0
  const context={
    async newPage(){return page},
    async cookies(url){
      assert.equal(url,'https://muse.ai/')
      return [{name:'hatch_sess',domain:'muse.ai',value:secret()},{name:'unrelated',domain:'elsewhere.invalid',value:'outside'}]
    }
  }
  page.goto=async url=>assert.equal(url,'https://muse.ai/')
  browser.newContext=async options=>{
    assert.equal(options.storageState,undefined)
    opens++
    return context
  }
  browser.close=async()=>{closes++}
  const launch=async options=>{
    assert.equal(options.headless,false)
    assert.equal(options.proxy.server,'http://127.0.0.1:7500')
    assert.equal(options.env.MUSE_VAULT_KEY,undefined)
    return browser
  }
  dst.privateLogin=(url,signal,verify,options)=>privateLogin(url,signal,verify,{...options,launch,executablePath:'browser-for-test'})
  const input={action:'add',alias:'登录',mode:'static',url:'http://127.0.0.1:7500'}
  await manage(dst,input)
  const [{id}]=dst.accounts()
  assert.equal((await dst.vault.get('muse-cookie-'+id)).includes('outside'),false)
  assert.equal(dst.bridge.calls,1)
  assert.equal(dst.fleet.accounts()[0].connection,'unavailable')
  page.goto=async()=>controller.abort()
  await assert.rejects(manage(dst,{...input,alias:'取消',signal:controller.signal}),/取消/)
  assert.equal(opens,2)
  assert.equal(closes,2)
  assert.deepEqual(dst.accounts().map(a=>a.alias), ['登录'])
})

for (const action of ['add','login']) {
  test((action==='add'?'新账号验证期间关闭无痕窗口':'重新登录验证期间取消请求')+'，迟到的成功结果不能保存账号、凭据或代理', async t=>{
    const dst=fixture(t).target()
    const token=cookie(), proxy='http://u:'+secret()+'@127.0.0.1:7600'
    dst.nextLogin=token
    await manage(dst,{action:'add',alias:'原号',mode:'static',url:proxy})
    const [{id}]=dst.accounts()
    const before=dst.fleet.db.one('SELECT credentialVersion FROM protocol_accounts WHERE accountId=?',id)
    const verifying=Promise.withResolvers(), complete=Promise.withResolvers()
    dst.bridge.call=async()=>{verifying.resolve();return complete.promise}
    const page=new EventEmitter(), browser=new EventEmitter(), controller=new AbortController()
    let closed=0
    page.goto=async()=>{}
    browser.newContext=async()=>({
      newPage:async()=>page,
      cookies:async()=>[{name:'hatch_sess',domain:'muse.ai',value:secret()}],
    })
    browser.close=async()=>{closed++}
    dst.privateLogin=(url,signal,verify,options)=>privateLogin(url,signal,verify,{...options,executablePath:'fake',launch:async()=>browser})
    const pending=manage(dst,{action,alias:action==='add'?'新号':'原号',signal:controller.signal,
      mode:'direct'})
    await Promise.race([verifying.promise,pending])
    if(action==='add')page.emit('close')
    else controller.abort()
    complete.resolve({ok:true,vmId:'test-vm',remoteIdentity:'test-user'})
    await assert.rejects(pending,/已取消登录/)
    assert.equal(closed,1)
    assert.deepEqual(dst.accounts(),[{id,alias:'原号'}])
    assert.ok((await dst.vault.get('muse-cookie-'+id))===token)
    assert.ok((await dst.vault.get('muse-proxy-'+id))===proxy)
    assert.deepEqual(dst.fleet.db.one('SELECT credentialVersion FROM protocol_accounts WHERE accountId=?',id),before)
  })
}

test('已有身份不符时终止校验，独立校验池归还，原凭据不变',async t=>{
  const dst=fixture(t).target()
  const token=cookie()
  dst.nextLogin=token
  await manage(dst,{action:'add',alias:'原账号'})
  const [{id}]=dst.accounts()
  let closed=0
  dst.bridge.call=async()=>({ok:true,remoteIdentity:'other'})
  dst.bridge.closeAll=async()=>{closed++}
  await assert.rejects(manage(dst,{action:'login',alias:'原账号'}),/身份与原账号不一致/)
  assert.equal(closed,1)
  assert.ok((await dst.vault.get('muse-cookie-'+id))===token)
  await assert.rejects(manage(dst,{action:'login',alias:'原账号',method:'link'}),/无痕/)
})

test('预热或心跳明确登录过期后持久标记，自动调度跳过，重新登录成功后恢复',async t=>{
  let expiry
  const {target,root}=fixture(t,()=>({
    async call(_,method,{accountId}){
      if (method==='vm.health' && expiry===accountId)
        throw Object.assign(Error('expired'),{code:'AUTH_EXPIRED'})
      return {ok:true,remoteIdentity:accountId}
    },
    async closeAll(){}
  }))
  const driver=await openWorkbench(undefined,async()=>target())
  const desk=new Desk(driver,root)
  t.after(()=>desk.close())
  for(const alias of ['甲','乙'])await desk.manage({action:'add',alias})
  const [a,b]=driver.accounts()
  expiry=a.id
  await assert.rejects(desk.connect('甲'),{code:'AUTH_EXPIRED'})
  await driver.refresh()
  assert.equal(desk.state().accountInfo[0].needsLogin,true)
  await desk.configure({autoWarm:true})
  await desk.start()
  assert.equal(desk.state().alias,'乙')
  expiry=b.id
  await desk.tick('ping')
  assert.equal(desk.connected,false)
  await driver.refresh()
  assert.deepEqual(desk.state().accountInfo.map(x=>x.needsLogin),[true,true])
  await desk.manage({action:'login',alias:'甲'})
  await desk.start()
  assert.equal(desk.state().alias,'甲')
  assert.deepEqual(desk.state().accountInfo.map(x=>x.needsLogin),[false,true])
})

test('活跃账号与新号共用库锁、独立校验；等登录时心跳、查询和切号不受阻，临时账号不可调度',async t=>{
  const holding=Promise.withResolvers(), verify=Promise.withResolvers()
  const pools=[]
  let wait=false
  const {target,root}=fixture(t,()=>{
    const events=[]
    pools.push(events)
    return {
      async call(_,method,{accountId}){
        events.push([method,accountId])
        if(method==='quota.read')return {planType:'FREE',usedPercent:17}
        if (wait && method==='account.verify') {
          verify.resolve()
          await holding.promise
        }
        return {ok:true,remoteIdentity:accountId}
      },
      async closeAll(){events.push('closed')}
    }
  })
  const open=async()=>target()
  const workbench=await openWorkbench(undefined,open)
  const desk=new Desk(workbench,root)
  t.after(()=>desk.close())
  await desk.manage({action:'add',alias:'甲'})
  await desk.manage({action:'add',alias:'乙'})
  const [a,b]=workbench.accounts()
  await desk.connect('甲')
  const active=desk.driver.fleet
  wait=true
  const adding=desk.manage({action:'add',alias:'丙'})
  await Promise.race([verify.promise,adding])
  try {
    assert.deepEqual(desk.state().accounts,['甲','乙'])
    assert.equal(desk.driver.fleet,active)
    await desk.tick('ping')
    await assert.rejects(desk.manage({action:'add',alias:'丙'}),/添加|存在/)
    await desk.connect('乙')
    assert.deepEqual(desk.state().accounts,['甲','乙'])
    assert.equal(desk.state().alias,'乙')
    await desk.tick('ping')
  } finally { holding.resolve() }
  await adding
  const third=workbench.accounts()[2]
  assert.deepEqual(desk.state().accounts,['甲','乙','丙'])
  assert.equal(desk.state().alias,'乙')
  assert.deepEqual(pools,[
    [['account.verify',a.id],'closed'],[['quota.read',a.id],'closed'],
    [['account.verify',b.id],'closed'],[['quota.read',b.id],'closed'],
    [['vm.health',a.id],['quota.read',a.id],['vm.health',a.id],'closed'],
    [['account.verify',third.id],'closed'],
    [['vm.health',b.id],['quota.read',b.id],['vm.health',b.id]],
    [['quota.read',third.id],'closed'],
  ])
  assert.equal(desk.state().accountInfo[2].quota.remainingPercent,83)
})

test('临时不可用时保持窗口，重检使用当前登录，身份核对后才保存', {timeout:5000},async t=>{
  const dst=fixture(t).target()
  const browser=new EventEmitter(),page=new EventEmitter()
  const old=cookie()
  dst.nextLogin=old
  await manage(dst,{action:'add',alias:'一',mode:'static',url:'http://127.0.0.1:7123'})
  const [{id}]=dst.accounts()
  const current=secret()
  let opens=0,closes=0
  const stages=[]
  const failed=Promise.withResolvers(),retry=Promise.withResolvers()
  const login={
    progress(phase){stages.push(phase)},
    async waitForCheck(message,signal){
      assert.match(message,/工作区/)
      assert.equal(signal.aborted,false)
      failed.resolve()
      await retry.promise
    }
  }
  page.goto=async()=>{}
  browser.close=async()=>{closes++}
  browser.newContext=async()=>({
    newPage:async()=>page,
    cookies:async()=>[{name:'hatch_sess',domain:'muse.ai',value:current}]
  })
  dst.privateLogin=(url,signal,verify,options)=>privateLogin(url,signal,verify,{
    ...options,executablePath:'synthetic',launch:async cfg=>{
      assert.equal(cfg.proxy.server,'http://127.0.0.1:7123')
      opens++
      return browser
    }
  })
  let checks=0
  dst.bridge.call=async(url,method,params)=>{
    assert.equal(url,'http://127.0.0.1:7123')
    assert.equal(method,'account.verify')
    assert.ok(params.cookies.includes(current))
    if(++checks===1)throw Object.assign(Error('private'),{code:'VM_UNAVAILABLE'})
    return {ok:true,remoteIdentity:'test-user',vmId:'test-vm'}
  }
  const request=manage(dst,{action:'login',alias:'一',login})
  await Promise.race([failed.promise,request])
  assert.ok((await dst.vault.get('muse-cookie-'+id))===old)
  assert.equal(closes,0)
  retry.resolve()
  await request
  assert.ok((await dst.vault.get('muse-cookie-'+id)).includes(current))
  assert.deepEqual([opens,checks,closes],[1,2,1])
  assert.deepEqual(stages,['opening','waiting','verifying','waiting','verifying'])
})

test('直连明确禁用浏览器系统代理，带认证的 SOCKS5 先给出准确说明',async()=>{
  const launch=async options=>{
    assert.ok(options.args.includes('--no-proxy-server'))
    assert.equal(options.proxy,undefined)
    throw new VideoError('已检查直连参数')
  }
  const config={executablePath:'fixture',launch}
  await assert.rejects(privateLogin('',undefined,()=>{},config),/已检查直连参数/)
  const token=secret()
  await assert.rejects(privateLogin('socks5://test:'+token+'@127.0.0.1:7080',undefined,()=>{},config),
    e=>e instanceof VideoError&&/SOCKS5/.test(e.message)&&!e.message.includes(token))
})

test('账号服务成功但工作区健康检查失败时，不能覆盖凭据或清掉需重新登录',async t=>{
  const dst=fixture(t).target()
  const old=cookie()
  dst.nextLogin=old
  await manage(dst,{action:'add',alias:'测试'})
  const [{id}]=dst.accounts()
  await markDisconnected(dst.fleet,id,true)
  dst.bridge.call=async()=>({ok:true,health:{ok:false},remoteIdentity:'test-user'})
  await assert.rejects(manage(dst,{action:'login',alias:'测试'}),VideoError)
  assert.ok(await dst.vault.get('muse-cookie-'+id)===old)
  assert.equal(dst.accountInfo()[0].needsLogin,true)
})

test('成功添加和重登各查新身份一次，登录失败不查，额度超时保留已登录账号和原读数',async t=>{
  const events=[]
  let failLogin=false,timeout=true
  const {target,root}=fixture(t,()=>({
    async call(url,method,{accountId}){
      events.push([method,accountId,url])
      if(method==='account.verify'){
        if(failLogin)throw Error('login refused')
        return {ok:true,remoteIdentity:'demo'}
      }
      if(timeout)throw Object.assign(Error('timeout'),{code:'TIMEOUT'})
      return {planType:'FREE',usedPercent:14,resetAt:Date.now()+60000}
    },
    async closeAll(){events.push('closed')}
  }))
  const driver=await openWorkbench(undefined,async()=>target(),{retain:true})
  const desk=new Desk(driver,root)
  t.after(()=>desk.close())
  const alias='测试号',url='http://127.0.0.1:7911'
  const added=await desk.manage({action:'add',alias,mode:'static',url})
  const [{id}]=driver.accounts()
  const info=()=>desk.state().accountInfo[0]
  const check=()=>[['account.verify',id,url],'closed']
  const read=()=>[['quota.read',id,url],'closed']
  assert.deepEqual(events,[...check(),...read()])
  assert.match(added.message,/已添加.*额度查询超时/)
  assert.equal(info().needsLogin,false)
  assert.equal(info().quota.checkedAt,null)
  assert.equal(info().quota.error,'额度查询超时')
  assert.equal(desk.state().phase,'idle')
  timeout=false
  await desk.manage({action:'login',alias})
  const good=info().quota
  assert.equal(good.remainingPercent,86)
  assert.ok(good.checkedAt)
  failLogin=true
  await assert.rejects(desk.manage({action:'login',alias}),/登录失败/)
  assert.deepEqual(info().quota,good)
  failLogin=false
  timeout=true
  const result=await desk.manage({action:'login',alias})
  assert.match(result.message,/登录已更新.*额度查询超时/)
  assert.deepEqual(info().quota,{...good,stale:true,error:'额度查询超时'})
  await desk.manage({action:'rename',alias,newAlias:'另一个名字'})
  assert.deepEqual(events,[...check(),...read(),...check(),...read(),...check(),...check(),...read()])
  assert.equal(desk.state().alias,null)
})

test('连接期间维护其他账号和出口，登录中的账号不参与手动、自动调度，额度沿用本人出口',async t=>{
  const waiting=Promise.withResolvers(), resume=Promise.withResolvers()
  const calls=[]
  let block=false
  const {target,root}=fixture(t,()=>({
    async call(url,method,{accountId}) {
      calls.push([method,accountId,url])
      if(method==='quota.read')return {planType:'FREE',usedPercent:12}
      if(method==='account.verify'&&block) {waiting.resolve();await resume.promise}
      return {ok:true,remoteIdentity:accountId}
    },
    async closeAll(){}
  }))
  const driver=await openWorkbench(undefined,async()=>target(),{retain:true})
  const desk=new Desk(driver,root)
  t.after(()=>desk.close())
  const manage=(action,alias,data={})=>desk.manage({action,alias,...data})
  for(const alias of ['乙','甲'])await manage('add',alias)
  const [b,a]=driver.accounts()
  await desk.connect('甲')
  const active=driver.fleet
  const url='http://127.0.0.1:7222'
  calls.length=0
  await manage('saveProxyPreset',undefined,{name:'专用',url})
  const presetId=desk.state().defaultProxy.presets[0].id
  await manage('rename','乙',{newAlias:'乙一'})
  await manage('proxy','乙一',{mode:'preset:'+presetId})
  for(const action of ['rename','proxy','login'])await assert.rejects(manage(action,' 甲 '),/断开/)
  await assert.rejects(manage('remove','乙一'),/断开/)
  await assert.rejects(manage('defaultProxy',undefined,{mode:'direct'}),/断开/)
  block=true
  const login=manage('login','乙一')
  try {
    await Promise.race([waiting.promise,login])
    assert.equal(desk.state().accountInfo[0].signingIn,true)
    for(const action of ['rename','proxy','login'])await assert.rejects(manage(action,'乙一'),/登录/)
    await assert.rejects(desk.connect('乙一'),/登录/)
    await desk.configure({strategy:'sequence',autoWarm:true})
    await desk.start()
    assert.equal(driver.fleet,active)
    assert.equal(desk.state().alias,'甲')
    await manage('saveProxyPreset',undefined,{presetId,name:'备用',url:'http://127.0.0.1:7333'})
    await manage('removeProxyPreset',undefined,{presetId})
    assert.deepEqual(desk.state().defaultProxy.presets,[])
    await desk.tick('ping')
  } finally {resume.resolve()}
  await login
  assert.equal(desk.state().alias,'甲')
  assert.ok(!desk.state().accountInfo[0].signingIn)
  assert.equal(desk.state().accountInfo[0].quota.remainingPercent,88)
  assert.deepEqual(calls,[['account.verify',b.id,url],['vm.health',a.id,''],['quota.read',b.id,url]])
  await desk.connect('乙一')
  assert.equal(desk.state().alias,'乙一')
})
