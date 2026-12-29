// 两个无头 Edge 分别运行工作台和隔离登录窗。替换官网网页与上游网关，其他使用生产代码。
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempDisposableSync,mkdirSync} from 'node:fs'
import {chromium} from 'playwright-core'

using tmp=mkdtempDisposableSync(join(tmpdir(),'login-window-'))
process.env.MUSE_VIDEO_ACCOUNTS=join(tmp.path,'accounts')
process.env.MUSE_VAULT_BACKEND='env'
process.env.MUSE_VAULT_KEY=randomBytes(32).toString('hex')
const {serve}=await import('../server/http.mjs')
const {workspaceId}=await import('../server/connection/endpoint.mjs')
const {openStudio,openWorkbench}=await import('../server/studio.mjs')
const {privateLogin}=await import('../server/accounts/private-login.mjs')
const folder=resolve(process.env.MUSE_REVIEW_DIR||'runs/unified-login')
mkdirSync(folder,{recursive:true})
const root=join(tmp.path,'runs')
const address='http://127.0.0.1:7989'
let opened=0,checked=0,visits=0,reads=0
const delayed=Promise.withResolvers()
const launch=async options=>{
  assert.equal(options.proxy.server,address)
  assert.equal(options.env.MUSE_VAULT_KEY,undefined)
  const browser=await chromium.launch({...options,headless:true})
  opened++
  return {
    once:(...args)=>browser.once(...args),
    close:()=>browser.close(),
    async newContext(config){
      const context=await browser.newContext({...config,serviceWorkers:'block'})
      assert.equal((await context.cookies()).length,0)
      await context.route('**/*',async route=>{
        if(route.request().url()!=='https://muse.ai/')return route.abort()
        visits++
        await route.fulfill({status:200,contentType:'text/html',
          headers:{'set-cookie':'hatch_sess='+randomBytes(20).toString('hex')+'; Secure; HttpOnly; Path=/'},
          body:'<!doctype html><title>Offline test</title><p>Test sign-in</p>'})
      })
      return context
    }
  }
}

async function isolatedStudio(){
  const studio=await openStudio()
  assert.equal(studio.dir,process.env.MUSE_VIDEO_ACCOUNTS)
  studio.fleet.protocol.bridge.createPool=()=>({
    async call(url,method){
      assert.equal(url,address)
      if(method==='quota.read'){
        reads++
        if(reads===2)await delayed.promise
        return {planType:'FREE',usedPercent:reads===1?31:12,resetAt:Date.now()+60000}
      }
      assert.equal(method,'account.verify')
      if(++checked===1)return {ok:true,remoteIdentity:'demo',health:{ok:false}}
      if(checked===2)throw Object.assign(Error('synthetic'),{code:'GATEWAY_ERROR'})
      return {ok:true,remoteIdentity:'demo',vmId:'demo-vm'}
    },
    async closeAll(){}
  })
  studio.privateLogin=(url,signal,verify,options)=>privateLogin(url,signal,verify,{...options,launch})
  return studio
}

const app=await serve({root,open:()=>openWorkbench(undefined,isolatedStudio)})
const browser=await chromium.launch({channel:'msedge',headless:true})
try{
  const page=await browser.newPage({viewport:{width:1190,height:790}})
  page.setDefaultTimeout(16000)
  const button=name=>page.getByRole('button',{name,exact:true})
  const form=page.locator('.account-sheet[open]')
  const errors=[]
  const identities=[]
  page.on('request',request=>{
    if(request.headers().accept==='application/x-ndjson')identities.push(request.headers()['x-muse-workspace'])
  })
  page.on('pageerror',e=>errors.push(e.name))
  await page.goto(app.url)
  await page.locator('#settings').click()
  await page.locator('[data-setting=proxy]').click()
  await page.locator('#proxy-settings select').selectOption('static')
  await page.locator('#proxy-settings input[name=url]').fill(address)
  await page.locator('#proxy-settings [type=submit]').click()
  await page.locator('#proxy-settings option[value=keep]').waitFor({state:'attached'})
  assert.equal(await page.locator('#proxy-settings select option:checked').textContent(),address)
  await page.locator('#people').click()
  await button('添加账号').click()
  await form.locator('[name=alias]').fill('演示账号')
  await page.screenshot({path:join(folder,'add.png'),animations:'disabled'})
  await button('打开无痕窗口').click()
  await button('重新检查').waitFor()
  await page.screenshot({path:join(folder,'recheck.png'),animations:'disabled'})
  assert.deepEqual((await (await fetch(app.url+'/api/state')).json()).accounts,[])
  await button('重新检查').click()
  await form.getByText(/网关/).waitFor()
  await button('重新检查').click()
  await form.waitFor({state:'hidden'})
  assert.equal(reads,1)
  await page.getByText('免费版 · 剩余 69%').waitFor()
  await button('演示账号').click()
  await page.getByText('上次实查').waitFor()
  await page.screenshot({path:join(folder,'added.png'),animations:'disabled'})
  await button('重新登录').click()
  assert.equal(await form.locator('[name=mode]').inputValue(),'keep')
  await button('打开无痕窗口').click()
  try{
    await form.getByText('已登录，正在读取额度…').waitFor()
    assert.equal(await form.getByRole('button',{name:'取消登录'}).count(),0)
    await form.locator('[data-key=dismiss]').click()
    await form.waitFor({state:'hidden'})
  }finally{delayed.resolve()}
  await page.getByText('免费版 · 剩余 88%').waitFor()
  const state=await (await fetch(app.url+'/api/state?refresh=1')).json()
  assert.deepEqual(state.accounts,['演示账号'])
  assert.equal(state.accountInfo[0].needsLogin,false)
  assert.equal(state.accountInfo[0].proxyMode,'inherit')
  assert.equal(state.phase,'idle')
  assert.deepEqual([opened,visits,checked,reads],[2,2,4,2])
  assert.deepEqual(identities,[workspaceId(tmp.path),workspaceId(tmp.path)])
  assert.equal(state.accountInfo[0].quota.remainingPercent,88)
  await page.screenshot({path:join(folder,'relogin.png'),animations:'disabled'})
  assert.deepEqual(errors,[])
  console.log('隔离 Edge 登录窗口验证通过。新增、同窗重检、重登使用同一代理，验证成功后从临时账号库重读成功。')
}finally{
  await browser.close()
  await app.close()
}
