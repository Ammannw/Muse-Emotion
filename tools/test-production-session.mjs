// 用真实页面和隔离工作区演练晚到回复、恢复、同作品连续产生新版本时的界面行为。
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempDisposableSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {chromium} from 'playwright-core'
import {serve} from '../server/http.mjs'

using tmp=mkdtempDisposableSync(join(tmpdir(),'muse-production-'))
const out=resolve(process.env.MUSE_REVIEW_DIR||'runs/ui-review/production')
mkdirSync(out,{recursive:true})
const work={id:'sample',title:'赶不上了',versions:[]}
function version(name,status,root){
  const number='V0'+(work.versions.length+1)
  const row={name,number,status,alias:number==='V01'?'原账号':'另一账号',deliveryRoot:root,
    request:'赶电梯时回头，眼睛突然睁大。',inputs:[],mode:'direct',feedback:[],exports:[]}
  work.versions.push(row)
  return row
}
const first=version('first','failed')
first.message='Muse 返回服务繁忙，未收到 MP4'
let active=null,reads=0,transfer,taskLimit=1,choose=false
const controls=[],errors=[]
const app=await serve({root:join(tmp.path,'runs'),open:async()=>({accounts:()=>[],async close(){}})})
const browser=await chromium.launch({channel:'msedge',headless:true})
const page=await browser.newPage({viewport:{width:1210,height:820}})
page.setDefaultTimeout(6000)
page.on('pageerror',e=>errors.push(e.message))
const $=s=>page.locator(s)
const btn=name=>page.getByRole('button',{name,exact:true})
const session=$('dialog.production-session')
const shot=name=>page.screenshot({path:join(out,name+'.png'),animations:'disabled'})
async function refresh(){
  const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/projects')
  await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))
  await (await response).finished()
}
try{
  await page.route('**/api/**',async route=>{
    const req=route.request()
    const {pathname,searchParams}=new URL(req.url())
    const reply=json=>route.fulfill({json})
    if(pathname==='/api/state')return reply({taskLimit,phase:'idle',accounts:['原账号','另一账号'],active,
      stage:transfer?'download':'check',transfer,
      accountInfo:[{alias:'原账号',key:'a'},{alias:'另一账号',key:'b'}],deliveryRoot:active?'first':null})
    if(pathname==='/api/projects'){
      const name=searchParams.get('name')
      if(!name)return reply({projects:[work],warnings:[]})
      const v=work.versions.find(x=>x.name===name)
      return reply({project:work,version:v,inputs:[],hasReceipt:v.name!=='local',canRecover:v===work.versions.at(-1)&&v.status==='failed'})
    }
    if(pathname==='/api/production-session'){
      assert.equal(req.postDataJSON().name,'first')
      if(choose==='cache')return reply({matched:true,hasVideo:true,source:'cache',cachedAt:'2026-12-30T08:12:00Z',
        warning:'Muse 网关找不到请求的记录或附件（404） · 本地缓存，附件需联网取回',
        candidates:[{name:'原片.mp4',key:'cache:one',byteLen:7800374}],
        messages:[{role:'assistant',text:'已附回原片'}]})
      if(choose)return reply({matched:false,warning:'有多个候选视频，请核对后选择',candidates:[
        {name:'镜头一.mp4',key:'one',byteLen:2000000},{name:'镜头二.mp4',key:'two',byteLen:2400000}],
        messages:[{role:'assistant',text:'两条均已附回'}]})
      if(++reads===1)return route.fulfill({status:409,json:{error:'原账号暂时无法连接'}})
      return reply({matched:true,hasVideo:false,messages:[
        {role:'user',text:'请制作四秒的短片。\n镜头固定在电梯口。',files:[{name:'角色设定.png',mime:'image/png',byteLen:2048}]},
        {role:'assistant',text:'已收到角色图，开始制作。'},
        {role:'assistant',text:'制作状态：服务繁忙\n视频工具暂时无法接单。<img src=x>'}
      ]})
    }
    if(pathname==='/api/control'){
      const {action,name}=req.postDataJSON()
      if(action==='retrieve'){
        assert.equal(req.postDataJSON().candidate,'two')
        assert.equal(name,'first')
        choose=false
        return reply({name,status:'downloaded'})
      }
      controls.push({action,name})
      if(action==='recover'){
        active='second'
        version('second','received','first')
      }
      return reply({name:active||name,status:'received'})
    }
    if(pathname.startsWith('/api/jobs'))throw Error('查看与续查不应发起制作')
    return route.continue()
  })
  await page.goto(app.url)
  await $('#tasks').click()
  await $('[data-filter=pending]').click()
  await $('#grid button.work').first().click()
  await btn('制作会话').click()
  await session.getByText('原账号暂时无法连接').waitFor()
  await session.getByRole('button',{name:'刷新'}).click()
  await session.getByText(/视频工具暂时/).waitFor()
  assert.equal(await session.locator('img[src=x]').count(),0)
  assert.match(await session.innerText(),/只读/)
  assert.match(await session.innerText(),/角色设定.png/)
  assert.deepEqual(controls,[])
  await shot('session-messages')
  await session.locator('summary').click()
  assert.match(await session.innerText(),/镜头固定/)
  await page.keyboard.press('Escape')
  await session.waitFor({state:'detached'})
  await shot('session-failed')
  await btn('继续制作').click()
  await $('.decision').waitFor()
  assert.match(await $('.decision').innerText(),/新.{0,3}版/)
  await $('.decision').getByRole('button',{name:'取消'}).click()
  assert.deepEqual(controls,[])
  await btn('继续制作').click()
  await $('.decision').getByRole('button',{name:'继续制作'}).click()
  await page.waitForFunction(()=>document.querySelector('.versions')?.value==='second')
  assert.deepEqual(controls,[{action:'recover',name:'first'}])
  transfer={bytes:50,total:100}
  await refresh()
  await $('#detail .waiting').filter({hasText:'下载中 · 50%'}).waitFor()
  await shot('session-download')
  transfer={bytes:90,total:100}
  await refresh()
  await $('#detail .waiting').filter({hasText:'下载中 · 90%'}).waitFor()
  transfer=undefined
  work.versions.at(-1).status='failed'
  version('third','verifying','first')
  active='third'
  await refresh()
  await page.waitForFunction(()=>document.querySelector('.versions')?.value==='third')
  await shot('session-follow')
  await $('.versions').selectOption('first')
  await $('.options:has-text("原账号")').waitFor()
  work.versions.at(-1).status='failed'
  version('fourth','received','first')
  active='fourth'
  await refresh()
  await page.waitForFunction(()=>document.querySelector('.versions option[value=fourth]'))
  assert.equal(await $('.versions').inputValue(),'first')
  assert.equal(await btn('继续制作').count(),0)
  assert.ok(await btn('续查').isDisabled())
  taskLimit=2
  await refresh()
  await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='续查'&&!b.disabled))
  assert.ok(await btn('续查').isEnabled())
  await shot('parallel-resume')
  choose='cache'
  await btn('制作会话').click()
  await session.locator('.session-meta').filter({hasText:'本地缓存'}).waitFor()
  await session.getByRole('button',{name:/取回 1/}).waitFor()
  assert.match(await session.innerText(),/附件需联网取回/)
  await shot('session-cache')
  await page.keyboard.press('Escape')
  await session.waitFor({state:'detached'})
  choose=true
  await btn('制作会话').click()
  await session.getByText('两条均已附回').waitFor()
  await shot('session-candidates')
  await session.getByRole('button',{name:/取回 2/}).click()
  await session.waitFor({state:'detached'})
  assert.equal(choose,false)
  await $('#tasks').click()
  active=null
  version('local','unsent')
  await refresh()
  await $('[data-filter=pending]').click()
  await $('#grid button.work').first().click()
  await page.waitForFunction(()=>document.querySelector('.versions')?.value==='local')
  assert.equal(await btn('制作会话').count(),0)
  assert.deepEqual(errors,[])
  console.log('制作会话刷新、附件、转义、继续制作、跟随新版、手选历史版与无回执隐藏已验证。')
} catch(error) {
  await shot('session-error')
  throw error
} finally{await browser.close();await app.close()}
