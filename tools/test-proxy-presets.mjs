// 真页面、临时加密库，无头 Edge 仅访问本次回环服务；登录和网关响应均为合成数据。
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdirSync,mkdtempDisposableSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {chromium} from 'playwright-core'

using tmp=mkdtempDisposableSync(join(tmpdir(),'muse-proxy-page-'))
const folder=process.argv[2]||process.env.MUSE_REVIEW_DIR||tmp.path
mkdirSync(folder,{recursive:true})
process.env.MUSE_VIDEO_ACCOUNTS=join(tmp.path,'accounts')
process.env.MUSE_VAULT_BACKEND='env'
process.env.MUSE_VAULT_KEY=randomBytes(32).toString('hex')
const {serve}=await import('../server/http.mjs')
const {openWorkbench,openStudio}=await import('../server/studio.mjs')
// 浏览器使用 SOCKS5，后台按默认约定交由同一个出口解析域名。
process.env.MUSE_VIDEO_PROXY_DNS='1'
let loginUrl
const gatewayUrl=()=>loginUrl.replace(/^socks5:/,'socks5h:')
const reads=[],connections=[]
async function open(){
  const studio=await openStudio()
  assert.equal(studio.dir,process.env.MUSE_VIDEO_ACCOUNTS)
  studio.privateLogin=(url,signal,verify)=>{
    loginUrl=url
    return verify('hatch_sess='+randomBytes(20).toString('hex'),undefined,signal)
  }
  studio.fleet.protocol.bridge.createPool=()=>({
    async call(url,method,{accountId}){
      if(method==='vm.health'){
        connections.push(accountId)
        return {ok:true}
      }
      if(method==='quota.read'){
        assert.ok(url===gatewayUrl())
        reads.push(accountId)
        return {planType:'FREE',usedPercent:23}
      }
      assert.equal(method,'account.verify')
      assert.ok(url===gatewayUrl())
      return {ok:true,remoteIdentity:accountId,vmId:'local'}
    },
    async closeAll(){}
  })
  return studio
}

const app=await serve({root:join(tmp.path,'runs'),open:()=>openWorkbench(undefined,open)})
const browser=await chromium.launch({channel:'msedge',headless:true,args:['--no-proxy-server']})
try{
  const page=await browser.newPage({viewport:{width:1120,height:760},serviceWorkers:'block'})
  page.setDefaultTimeout(6000)
  const errors=[]
  page.on('pageerror',error=>errors.push(error.name))
  await page.route('**/*',route=>new URL(route.request().url()).origin===app.url?route.continue():route.abort())
  const $=selector=>page.locator(selector)
  const shot=name=>page.screenshot({path:join(folder,name+'.png'),animations:'disabled'})
  const list=$('#proxy-settings'), entries=list.locator('.proxy-entry')
  const selector=list.locator('select')
  const modal=$('.proxy-editor[open]')
  const account=$('.account-sheet[open]')
  const checked=()=>selector.locator('option:checked').textContent()
  const edit=name=>list.getByRole('button',{name:'编辑 '+name,exact:true}).click()
  const confirm=async()=>{
    await modal.locator('[type=submit]').click()
    await modal.waitFor({state:'hidden'})
  }
  const settings=async()=>{
    await $('#settings').click()
    await $('[data-setting=proxy]').click()
  }
  await page.goto(app.url)
  await settings()
  await selector.locator('[value=direct]').waitFor({state:'attached'})
  assert.equal(await checked(),'直连')
  assert.equal(await entries.count(),0)
  await shot('proxy-empty')
  const secret=randomBytes(12).toString('hex')
  const first='http://usr:'+secret+'@east.invalid:8100'
  const nodes=[
    ['东区 · 主线',first],
    ['东区 · 备用','socks5://east.invalid:8100'],
    ['西区 · 主线','http://west.invalid:8101'],
    ['西区 · 备用','socks5://west.invalid:8101'],
    ['南区 · 主线','http://south.invalid:8102'],
    ['南区 · 备用','socks5://south.invalid:8102']
  ]
  for(const [name,url] of nodes) {
    await $('[data-key=add-preset]').click()
    await modal.locator('[name=nodeName]').fill(name)
    await modal.locator('[name=url]').fill(url)
    await confirm()
    await entries.getByText(name,{exact:true}).waitFor()
  }
  assert.ok(!(await list.textContent()).includes(secret))
  await selector.selectOption({label:nodes[0][0]})
  await list.locator('[type=submit]').click()
  await list.getByText('默认代理已更新').waitFor()
  await page.reload()
  await settings()
  await entries.last().waitFor()
  assert.equal(await checked(),nodes[0][0])
  assert.equal(await entries.count(),6)
  await shot('proxy-nodes')
  await edit(nodes[0][0])
  assert.equal(await modal.locator('[name=url]').inputValue(),'')
  await shot('proxy-edit')
  await modal.locator('[name=nodeName]').fill('东区 · 新名称')
  await confirm()
  assert.equal(await checked(),'东区 · 新名称')
  await $('#people').click()
  await $('[data-key=account-add]').click()
  await account.locator('[name=alias]').fill('演示账号')
  await account.locator('[name=mode]').selectOption({label:nodes[1][0]})
  await shot('proxy-add')
  await account.locator('[type=submit]').click()
  await account.waitFor({state:'hidden'})
  assert.ok(loginUrl===nodes[1][1])
  await page.getByText('免费版 · 剩余 77%').waitFor()
  await $('.account-toggle').click()
  await $('[data-key^="proxy-"]').click()
  assert.equal(await account.locator('select option:checked').textContent(),nodes[1][0])
  await account.locator('select').selectOption({label:'东区 · 新名称'})
  await account.locator('[type=submit]').click()
  await account.waitFor({state:'hidden'})
  await $('[data-key^="login-"]').click()
  assert.match(await account.locator('select option:checked').textContent(),/东区 · 新名称/)
  await account.locator('[type=submit]').click()
  await account.waitFor({state:'hidden'})
  assert.ok(loginUrl===first)
  await $('[data-key="acct-演示账号"]').click()
  await $('.account.live').getByText('已连接',{exact:true}).waitFor()
  assert.ok(await $('[data-key="manage-演示账号"]').isDisabled())
  await $('[data-key=account-add]').click()
  await account.locator('[name=alias]').fill('待调整')
  await account.locator('[name=mode]').selectOption('direct')
  await account.locator('[type=submit]').click()
  await account.waitFor({state:'hidden'})
  await $('[data-key="manage-待调整"]').click()
  assert.ok(await account.locator('[data-key=remove]').isDisabled())
  await account.locator('[data-key=rename]').click()
  await account.locator('[name=newAlias]').fill('备用账号')
  await account.locator('[type=submit]').click()
  await account.waitFor({state:'hidden'})
  await $('[data-key="details-备用账号"]').click()
  await $('[data-key="proxy-备用账号"]').click()
  await account.locator('select').selectOption({label:nodes[3][0]})
  await account.locator('[type=submit]').click()
  await account.waitFor({state:'hidden'})
  await $('[data-key="login-备用账号"]').click()
  await account.locator('[type=submit]').click()
  await account.waitFor({state:'hidden'})
  assert.ok(loginUrl===nodes[3][1])
  await $('.account.live').getByText('演示账号',{exact:true}).waitFor()
  const [a,b]=(await app.desk()).driver.accounts()
  assert.deepEqual(reads,[a.id,a.id,a.id,b.id,b.id])
  assert.deepEqual(connections,[a.id])
  await shot('online-accounts')
  await settings()
  assert.ok(await selector.isDisabled())
  await $('[data-key=add-preset]').click()
  await modal.locator('[name=nodeName]').fill('在线添加')
  await modal.locator('[name=url]').fill('http://local.invalid:8200')
  await confirm()
  await edit('在线添加')
  await modal.locator('[name=nodeName]').fill('在线更名')
  await confirm()
  await entries.getByText('在线更名').waitFor()
  await shot('online-presets')
  await edit('在线更名')
  const decision=$('dialog.decision')
  const removePreset=decision.getByRole('button',{name:'删除出口'})
  await modal.locator('[data-key=delete-preset]').click()
  await decision.waitFor()
  assert.match(await decision.innerText(),/在线更名[\s\S]*已应用的代理仍使用原地址/)
  await shot('delete-preset')
  await page.keyboard.press('Escape')
  await decision.waitFor({state:'detached'})
  assert.equal(await entries.count(),7)
  assert.ok(await modal.locator('[data-key=delete-preset]').evaluate(b=>b===document.activeElement))
  await modal.locator('[data-key=delete-preset]').click()
  await removePreset.click()
  await modal.waitFor({state:'hidden'})
  assert.equal(await entries.count(),6)
  assert.equal(await checked(),'东区 · 新名称')
  await $('#people').click()
  await $('.account.live').getByText('演示账号',{exact:true}).waitFor()
  await $('[data-key="acct-演示账号"]').click()
  await $('[data-key="acct-演示账号"]').getByText('连接',{exact:true}).waitFor()
  await settings()
  await edit('东区 · 新名称')
  await modal.locator('[data-key=delete-preset]').click()
  await removePreset.click()
  await modal.waitFor({state:'hidden'})
  assert.equal(await entries.count(),5)
  assert.equal(await checked(),'http://***@east.invalid:8100')
  // 只换认证信息时，脱敏后的地址不变，保存后仍要退出手填状态。
  await selector.selectOption('static')
  await list.locator('input[name=url]').fill(first.replace(secret,randomBytes(12).toString('hex')))
  await list.locator('[type=submit]').click()
  await list.locator('input[name=url]').waitFor({state:'hidden'})
  assert.equal(await checked(),'http://***@east.invalid:8100')
  assert.equal(await list.locator('input[name=url]').inputValue(),'')
  await page.setViewportSize({width:640,height:800})
  await page.emulateMedia({colorScheme:'dark'})
  assert.ok(await list.evaluate(el=>el.scrollWidth<=el.clientWidth))
  await shot('proxy-dark')
  assert.deepEqual(errors,[])
  console.log('临时账号库与无头 Edge 已验证空白页、六个节点、默认、改删、添加账号、单号切换和重登。')
}finally{
  await browser.close()
  await app.close()
}
