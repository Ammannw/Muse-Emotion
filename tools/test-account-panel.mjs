// 由合成的官方响应驱动真实界面。只写临时工作区，检查点击、策略持久化和查询边界。
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {mkdirSync,mkdtempDisposableSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {chromium} from 'playwright-core'
import {serve} from '../server/http.mjs'
import {QuotaBook} from '../server/quota/index.mjs'
import {VideoError} from '../server/video.mjs'

using tmp=mkdtempDisposableSync(join(tmpdir(),'muse-panel-'))
const root=join(tmp.path,'runs'), folder=resolve(process.env.MUSE_REVIEW_DIR||'runs/ui-review/account-panel')
mkdirSync(folder,{recursive:true})
const accounts=['视频创作 A','视频创作 B','分镜测试','灵感记录','实验账号','动作设计'].map((alias,i)=>({id:'a'+i,alias}))
const quota=new QuotaBook(join(tmp.path,'settings'))
for(const [i,used] of [70,9,88,100,31].entries())await quota.refresh(accounts[i].id,()=>({
  planType:i===2?'PAID':'FREE',usedPercent:used,extraBalance:40000000,extraTotal:40000000,
  extraLabel:i===0?'0% used (1B tokens left)':undefined,
  resetAt:Date.now()+86400000
}))
const reads=[]
const log=[]
let proxy={mode:'direct',display:'直连'}
const changes=[]
let loginStep,cancelled,failConnection=false
const driver={
  accounts:()=>accounts,accountInfo:()=>accounts.map(({alias},i)=>({alias,proxyMode:['static','clash'][i]||'inherit',needsLogin:i===3})),
  defaultProxy:()=>proxy,
  manage:async({signal,login,...input})=>{
    const {action,alias,mode,url}=input
    changes.push(input)
    if(action==='add'||action==='login'){
      login.progress('opening','正在打开无痕窗口…')
      login.progress('waiting','请在无痕窗口登录 Muse。')
      if(loginStep==='cancel'){
        cancelled=once(signal,'abort',{signal:AbortSignal.timeout(7000)})
        await cancelled
        throw new VideoError('已取消登录')
      }
      if(loginStep==='retry'){
        login.progress('verifying','正在验证登录…')
        await login.waitForCheck('暂时无法验证。请保留登录窗口，检查网络后重试。',signal)
        login.progress('verifying','正在重新检查…')
        await login.waitForCheck('仍未通过验证，请检查网络后重试。',signal)
      }
      if(loginStep==='fail')throw new VideoError('登录身份与原账号不一致，请核对账号')
      login.progress('verifying','正在验证登录…')
    }
    if(action==='defaultProxy')proxy={mode,display:url}
    if(action==='add')accounts.push({id:'a'+accounts.length,alias})
    return {message:action==='login'?'登录已更新':action==='add'?'账号已添加':'已保存'}
  },
  quota:id=>{reads.push(id);return {planType:'FREE',usedPercent:30,extraLabel:'0% used (1B tokens left)'}},
  warm:async id=>{
    if(failConnection)throw new VideoError('旧登录已失效')
    log.push(id)
  },
  close:async()=>{},drop:async()=>{},ping:async()=>{}
}
const launch=()=>serve({root,open:async()=>driver,timing:{heartbeat:250}})
let app=await launch()
const browser=await chromium.launch({channel:'msedge',headless:true})
try{
  const page=await browser.newPage({viewport:{width:1200,height:808}})
  const checks=[]
  page.on('request',request=>{
    if(request.url()===app.url+'/api/accounts/recheck')checks.push(request.postDataJSON().id)
  })
  page.setDefaultTimeout(7000)
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  const shot=name=>page.screenshot({path:join(folder,name+'.png'),animations:'disabled'})
  const $=s=>page.locator(s)
  await page.goto(app.url)
  await $('#settings').click()
  await $('[data-setting=proxy]').click()
  await $('#proxy-settings select').selectOption('static')
  const hint=await $('#proxy-settings').getByText(/SOCKS5/).innerText()
  assert.match(hint,/HTTP.*HTTPS.*SOCKS5.*用户名.*密码/)
  await $('#proxy-settings input[name=url]').fill('http://127.0.0.1:7999')
  await $('#proxy-settings [type=submit]').click()
  await $('#proxy-settings option[value=keep]').waitFor({state:'attached'})
  assert.equal(await $('#proxy-settings select option:checked').textContent(),'http://127.0.0.1:7999')
  assert.equal(await $('#proxy-settings input[name=url]').inputValue(),'')
  await shot('proxy')
  await $('#people').click()
  assert.equal(await $('[data-key=account-import]').count(),0)
  const card=$('.account').first()
  await card.getByText('免费版 · 剩余 30%').waitFor()
  await card.locator('.avatar').click()
  await card.getByText('已使用 70%').waitFor()
  await card.getByText('已使用 0% · 剩余 10 亿词元').waitFor()
  await shot('expanded')
  const peer=$('.account').filter({hasText:'视频创作 B'})
  const expanded=async expected=>{
    assert.deepEqual(await $('.account-toggle[aria-expanded=true]').allTextContents(),expected)
    assert.equal(await $('.account-detail:visible').count(),expected.length)
  }
  await peer.locator('.avatar').click()
  await card.getByText('已使用 70%').click()
  await expanded(['视频创作 A','视频创作 B'])
  await shot('both-open')
  await card.locator('.avatar').click()
  await expanded(['视频创作 B'])
  await card.click({button:'right'})
  await page.getByRole('menuitem',{name:'展开详情'}).click()
  await expanded(['视频创作 A','视频创作 B'])
  const grid=await $('#grid').boundingBox()
  await page.mouse.click(grid.x/2,grid.y+10)
  await shot('outside')
  await expanded([])
  await $('#tasks').click()
  await $('#people').click()
  await expanded([])
  await card.locator('.account-toggle').press('Enter')
  await expanded(['视频创作 A'])
  await card.getByText('代理设置').click()
  assert.equal(await $('.account-sheet select[name=mode]').inputValue(),'static')
  assert.equal(await $('.account-sheet[open]').getByText(/SOCKS5/).innerText(),hint)
  await shot('account-proxy')
  await $('[data-key=use-default-proxy]').click()
  await $('.account-sheet[open]').waitFor({state:'hidden'})
  assert.equal(changes.at(-1).mode,'inherit')
  await card.getByRole('button',{name:'视频创作 A',exact:true}).press('Enter')
  assert.ok(await card.locator('.account-detail').isHidden())
  await card.click({button:'right'})
  await page.getByRole('menuitem',{name:'展开详情'}).click()
  await card.getByText('独立代理').waitFor()
  const settings=$('[data-key=dispatch]')
  await settings.click()
  await $('.dispatch-sheet select').selectOption('sequence')
  await $('.dispatch-sheet [name=idleMinutes]').fill('5')
  await $('.dispatch-sheet [name=maxParallel]').fill('2')
  await $('.dispatch-sheet [name=autoWarm]').check()
  await shot('policy')
  await $('.dispatch-sheet [type=submit]').click()
  await $('.dispatch-sheet').waitFor({state:'hidden'})
  await app.close()
  app=await launch()
  await page.goto(app.url)
  await $('#people').click()
  await card.getByText(/已连接/).waitFor()
  await card.click()
  await page.emulateMedia({colorScheme:'dark'})
  await page.waitForTimeout(510)
  await shot('prewarm')
  assert.deepEqual(log,['a0'])
  assert.deepEqual(reads,['a0'])
  await $('[data-key=account-add]').click()
  const sheet=$('.account-sheet[open]')
  const submit=sheet.locator('[type=submit]')
  const mode=sheet.locator('[name=mode]')
  const recheck=sheet.getByRole('button',{name:'重新检查'})
  const obsolete='[name=method],[name=cookie],[data-key=copy-login],.account-link'
  assert.equal(await sheet.locator(obsolete).count(),0)
  assert.deepEqual(await mode.locator('option').evaluateAll(options=>options.map(o=>o.value)),['inherit','direct','static'])
  assert.equal(await mode.inputValue(),'inherit')
  await sheet.locator('[name=alias]').fill('新账号')
  await sheet.getByRole('button',{name:'打开无痕窗口'}).waitFor()
  await mode.selectOption('static')
  assert.equal(await sheet.getByText(/SOCKS5/).innerText(),hint)
  await sheet.locator('[name=url]').fill('socks5://127.0.0.1:7890')
  await mode.selectOption('direct')
  assert.ok(await sheet.locator('[name=url]').isDisabled())
  await sheet.locator('[data-key=use-default-proxy]').click()
  assert.equal(await mode.inputValue(),'inherit')
  await shot('add')
  loginStep='cancel'
  await submit.click()
  await sheet.getByText('请在无痕窗口登录 Muse。',{exact:true}).waitFor()
  assert.ok(await mode.isDisabled())
  await shot('waiting')
  await sheet.getByRole('button',{name:'取消登录'}).click()
  await sheet.getByText(/已请求取消/).waitFor()
  await cancelled
  assert.equal(accounts.length,6)
  assert.ok(await mode.isEnabled())
  assert.deepEqual(changes.at(-1),{action:'add',alias:'新账号',mode:'inherit'})
  await card.getByText('已连接',{exact:true}).waitFor()
  const before=changes.length
  loginStep='retry'
  await submit.click()
  await sheet.getByText(/暂时无法验证/).waitFor()
  await shot('retry')
  await recheck.click()
  await sheet.getByText(/仍未通过验证/).waitFor()
  await recheck.click()
  await sheet.waitFor({state:'hidden'})
  await page.getByRole('button',{name:'新账号',exact:true}).waitFor()
  await page.getByText('账号已添加',{exact:true}).waitFor()
  await card.getByText('已连接',{exact:true}).waitFor()
  assert.equal(changes.length,before+1)
  assert.deepEqual(changes.at(-1),{action:'add',alias:'新账号',mode:'inherit'})
  assert.ok(checks.every(Boolean))
  assert.equal(new Set(checks).size,2)
  assert.deepEqual(log,['a0'])
  await settings.click()
  assert.equal(await $('.dispatch-sheet select').inputValue(),'sequence')
  assert.equal(await $('.dispatch-sheet [name=idleMinutes]').inputValue(),'5')
  assert.equal(await $('.dispatch-sheet [name=maxParallel]').inputValue(),'2')
  await page.keyboard.press('Escape')
  await card.getByText('断开',{exact:true}).click()
  await card.getByText('连接',{exact:true}).waitFor()
  assert.deepEqual(reads,['a0','a6'],'预热与成功新增各查一次，取消和重检不额外查询')
  await card.getByText('连接',{exact:true}).click()
  await card.getByText('已连接',{exact:true}).waitFor()
  const second=$('.account').filter({hasText:'视频创作 B'})
  await second.getByText('切换',{exact:true}).click()
  await second.getByText('已连接',{exact:true}).waitFor()
  assert.deepEqual(reads,['a0','a6','a0','a1'])
  await second.getByText('断开',{exact:true}).click()
  failConnection=true
  await second.getByText('连接',{exact:true}).click()
  await second.getByText('旧登录已失效').waitFor()
  await second.locator('.avatar').click()
  await second.getByText('独立代理').waitFor()
  await second.getByText('代理设置').click()
  assert.equal(await mode.inputValue(),'static')
  assert.equal(await mode.locator('[value=clash]').count(),0)
  await page.keyboard.press('Escape')
  await second.getByText('重新登录').click()
  assert.equal(await mode.inputValue(),'keep')
  assert.equal(await sheet.locator(obsolete).count(),0)
  assert.ok(await sheet.locator('[name=url]').isDisabled())
  await shot('login')
  loginStep='fail'
  await submit.click()
  await sheet.getByText(/登录身份与原账号不一致/).waitFor()
  assert.deepEqual(changes.at(-1),{action:'login',alias:'视频创作 B'})
  await second.getByText('旧登录已失效').waitFor()
  // 断流和普通 JSON 错误都要保留表单，只有收到成功回执才清除原卡片错误。
  await page.route('**/api/accounts',route=>route.fulfill({status:409,json:{error:'已有登录正在进行'}}),{times:1})
  await submit.click()
  await sheet.getByText('已有登录正在进行').waitFor()
  await page.route('**/api/accounts',route=>route.fulfill({contentType:'application/x-ndjson',
    body:JSON.stringify({phase:'verifying',message:'正在验证…'})+'\n'}),{times:1})
  await submit.click()
  await sheet.getByText(/中断/).waitFor()
  await second.getByText('旧登录已失效').waitFor()
  loginStep='success'
  await submit.click()
  await sheet.waitFor({state:'hidden'})
  await second.getByText('旧登录已失效').waitFor({state:'hidden'})
  await page.getByText('登录已更新',{exact:true}).waitFor()
  await shot('updated')
  assert.deepEqual(reads,['a0','a6','a0','a1','a1'],'仅重登成功再查一次')
  assert.equal(await $('[data-key=refresh-quota]').count(),0)
  assert.deepEqual(changes.at(-1),{action:'login',alias:'视频创作 B'})
  assert.deepEqual(errors,[])
  console.log('账号展开、代理、在线添加、取消、原窗口重检、重登和切号成功，预热、每次连接及成功登录各查一次，取消和心跳不查询')
}finally{await browser.close();await app.close()}
