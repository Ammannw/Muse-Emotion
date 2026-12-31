import assert from 'node:assert/strict'
import { mkdirSync, mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { serve } from '../server/http.mjs'

const target=resolve(process.env.MUSE_REVIEW_DIR||'runs/ui-review/drafts')
mkdirSync(target,{recursive:true})
const temp=mkdtempDisposableSync(join(tmpdir(),'muse-drafts-'))
const root=join(temp.path,'runs')
const image=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64')
const secondImage=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
const history=new Map(),discussions=[],sends=[],uploads=[],errors=[]
const open=async()=>({
  accounts:()=>[{id:'synthetic',alias:'演示'}],
  async warm(){},async ping(){},async drop(){},async close(){},
  async quota(){return {planType:'FREE',usedPercent:10}},
  fleet:{
    protocolSessions:async()=>({sessions:[...history.keys()].map(sessionId=>({sessionId}))}),
    protocol:{ensureGroupSession:async()=>{
      const id='draft-'+history.size
      history.set(id,[])
      return id
    }},
    protocolChatHistory:async(_,sessionId)=>{
      const events=history.get(sessionId)
      return {sessionId,events,maxSeq:events.length}
    },
    uploads:{async saveBuffer(name,mime,bytes){
      uploads.push({name,mime,bytes})
      return {id:name}
    }},
    async sendProtocolChat(_,input){
      const events=history.get(input.sessionId)
      const files=uploads.map(({name,bytes})=>({name,byteLen:bytes.length}))
      events.push({role:'user',seq:events.length+1,text:input.text,files})
      if(input.attachmentIds)sends.push(input)
      else{
        discussions.push(input)
        const text=['先抬眼，再转头。','收尾时轻轻眨眼。','外部接手后改为挥手。','最终改为双手挥手。'][discussions.length-1]
        events.push({role:'assistant',seq:events.length+1,text,isFinalReply:true,files:[]})
      }
      return {sent:true}
    }
  }
})

const browser=await chromium.launch({channel:process.env.EDGE_CHANNEL||'msedge',headless:true})
let app=await serve({root,open}),page
const requests=[]
async function freshPage(){
  // browser.newPage 每次使用独立浏览器上下文，不能靠上一页的缓存找回草稿。
  page=await browser.newPage({viewport:{width:1100,height:800}})
  page.setDefaultTimeout(6000)
  page.on('pageerror',error=>errors.push(error.message))
  page.on('request',request=>{
    if(request.resourceType()==='fetch')requests.push({path:new URL(request.url()).pathname,workspace:request.headers()['x-muse-workspace']})
  })
}
const $=s=>page.locator(s)
const click=name=>page.getByRole('button',{name,exact:true}).click()
const fill=value=>$('#create-prompt').fill(value)
const shot=name=>page.screenshot({path:join(target,name+'.png'),animations:'disabled'})
async function drafts(){
  await $('#draft-picker').click()
  await $('#draft-list[open]').waitFor()
  const response=await page.request.get(app.url+'/api/drafts')
  assert.ok(response.ok())
  return response.json()
}
async function ready(text){
  await $('#draft-list').waitFor({state:'hidden'})
  await $('#create-prompt:enabled').waitFor()
  assert.equal(await $('#create-prompt').inputValue(),text)
}

try{
  await freshPage()
  // 在首次加载应用之前，只打开该工作区的同源页面。按旧版真实结构写入 File。
  const identity=await page.goto(app.url+'/api/identity')
  const {workspace}=await identity.json()
  const db='muse-video-drafts-'+workspace
  const original='窗边回眸\n先抬眼'
  await page.evaluate(({db,bytes,text})=>new Promise((resolve,reject)=>{
    const req=indexedDB.open(db,1)
    req.onupgradeneeded=()=>req.result.createObjectStore('create')
    req.onerror=()=>reject(req.error)
    req.onsuccess=()=>{
      const tx=req.result.transaction('create','readwrite')
      const store=tx.objectStore('create')
      const name='窗影.png',mime='image/png'
      store.put({job:crypto.randomUUID(),text,style:'clay',uncertain:false,portraits:[],
        attachments:[{name,mime,role:'场景参考'}]},'form')
      store.put([new File([new Uint8Array(bytes)],name,{type:mime})],'files')
      tx.onabort=()=>reject(tx.error)
      tx.oncomplete=()=>{req.result.close();resolve()}
    }
  }),{db,bytes:[...image],text:original})
  await page.goto(app.url)
  await ready(original)
  await $('button[aria-label="查看 窗影.png · 场景参考"]').waitFor()
  assert.equal(await $('#create-style').inputValue(),'clay')
  const imported=await drafts()
  assert.equal(imported.items.length,1)
  assert.equal(imported.items[0].count,1)
  assert.equal(imported.active,imported.items[0].id)
  await page.keyboard.press('Escape')
  await $('#create-alias').selectOption('演示')
  await $('#create-send').click()
  await $('.co-muse:has-text("先抬眼")').waitFor()
  await fill('窗边回眸')
  await drafts()
  await $('#new-draft').click()
  await ready('')
  assert.ok(await $('.co-talk').isHidden())
  assert.equal(await $('.co-strip>div').count(),0)
  await $('#create-style').selectOption('anime')
  await $('#create-files').setInputFiles({name:'海边.png',mimeType:'image/png',buffer:secondImage})
  await fill('海边挥手')
  const second=await drafts()
  assert.equal(second.items.length,2)
  assert.notEqual(second.active,imported.active)
  await page.keyboard.press('Escape')

  // 压住一次在途保存，在同一稿中继续输入后立即打开列表。
  const gate=Promise.withResolvers()
  const saving=page.waitForRequest(r=>r.method()==='POST'&&new URL(r.url()).pathname==='/api/drafts')
  const hold=async route=>{await gate.promise;await route.continue()}
  await page.route('**/api/drafts',hold,{times:1})
  const latest='海边挥手\n只挥一次'
  try{
    await fill('海边挥手，修改中')
    const request=await saving
    assert.match(request.headers()['content-type'],/application\/json/)
    await fill(latest)
  }finally{gate.resolve()}
  const last=await drafts()
  assert.equal(last.active,second.active)
  assert.equal(last.items.length,2)
  await $('#draft-list [data-draft]:has-text("海边挥手")').waitFor()
  await $('#draft-list [data-draft]:has-text("窗边回眸")').waitFor()
  await shot('list')
  await page.reload()
  await ready(latest)
  assert.equal((await drafts()).items.length,2,'再次访问同源不能重复导入旧草稿')
  const backup=await page.evaluate(db=>new Promise((resolve,reject)=>{
    const req=indexedDB.open(db)
    req.onerror=()=>reject(req.error)
    req.onsuccess=()=>{
      const tx=req.result.transaction('create')
      const store=tx.objectStore('create'),form=store.get('form'),files=store.get('files')
      tx.onabort=()=>reject(tx.error)
      tx.oncomplete=async()=>{
        req.result.close()
        resolve({text:form.result?.text,bytes:[...new Uint8Array(await files.result?.[0]?.arrayBuffer())]})
      }
    }
  }),db)
  assert.deepEqual(backup,{text:original,bytes:[...image]})

  // 保证新端口与原端口不同。旧页面和旧服务退出后才打开新工作台。
  await page.close()
  const first=app
  app=await serve({root,open})
  await first.close()
  assert.notEqual(app.url,first.url)
  await freshPage()
  await page.goto(app.url)
  await ready(latest)
  assert.ok(await $('.co-talk').isHidden())
  assert.equal(await $('#create-style').inputValue(),'anime')
  await $('.co-strip button[aria-label*="海边.png"]').first().waitFor()
  assert.equal(await $('.co-strip>div').count(),1)
  // 两个窗口真改同一稿时，先确认旧窗口仍能保留输入，再按提示重开磁盘上的新版。
  const peer=await browser.newPage()
  await peer.goto(app.url)
  await peer.locator('#create-prompt:enabled').waitFor()
  assert.equal(await peer.locator('#create-prompt').inputValue(),latest)
  const remote='海边挥手\n新窗口补一句'
  await peer.locator('#create-prompt').fill(remote)
  await peer.locator('#draft-picker').click()
  await peer.locator('#draft-list[open]').waitFor()
  await peer.close()
  const mine='旧窗口未保存的内容'
  await fill(mine)
  await $('.co-save:has-text("未保存")').waitFor()
  const reopened=await drafts()
  assert.equal(reopened.active,second.active)
  assert.equal(reopened.items.length,2)
  await $('#draft-list [role=alert]:visible').waitFor()
  await shot('conflict')
  const selected=$('#draft-list [data-draft]:has-text("海边挥手")')
  const confirm=$('dialog.decision')
  await selected.click()
  await confirm.getByRole('button',{name:'取消'}).click()
  await confirm.waitFor({state:'detached'})
  assert.equal(await $('#create-prompt').inputValue(),mine)
  assert.ok(await $('#draft-list').isVisible())
  await selected.click()
  await confirm.getByRole('button',{name:'放弃并切换'}).click()
  await ready(remote)
  assert.equal(await $('.co-save').textContent(),'')
  await drafts()
  await $('#draft-list [data-draft]:has-text("窗边回眸")').click()
  await ready('窗边回眸')
  await $('.co-muse:has-text("先抬眼")').waitFor()
  await $('button[aria-label="查看 窗影.png · 场景参考"]').waitFor()
  assert.equal(await $('.co-strip>div').count(),1)
  assert.equal(await $('#create-alias').inputValue(),'演示')
  assert.ok(await $('#create-alias').isDisabled())
  assert.equal(await $('#create-style').inputValue(),'clay')
  await fill('结尾再眨一次眼')
  await $('#create-send').click()
  await $('.co-muse:has-text("轻轻眨眼")').waitFor()
  assert.equal(discussions.length,2)
  assert.equal(discussions[0].sessionId,discussions[1].sessionId)
  for(const item of discussions)assert.doesNotMatch(item.text,/窗影\.png|海边\.png|海边挥手/)
  assert.equal(uploads.length,0)
  await shot('resumed')
  const active=(await (await page.request.get(app.url+'/api/drafts')).json()).active
  const {form}=await (await page.request.get(app.url+'/api/drafts?id='+active)).json()
  async function external(step,text){
    for(const action of ['send','check']){
      const response=await page.request.post(app.url+'/api/discussion',{
        headers:{'X-Muse-Video':'1'},data:{name:form.job,action,step,text}
      })
      assert.ok(response.ok(),await response.text())
    }
  }
  await external(2,'接手修改')
  await page.reload()
  await ready('')
  await $('.co-muse:has-text("外部接手后改为挥手")').waitFor()
  await $('#create-generate').click()
  await $('.co-confirm[open]').waitFor()
  assert.equal(await $('.co-confirm textarea').inputValue(),'外部接手后改为挥手。')
  await external(3,'确认期间外部又有修改')
  await click('确认生成')
  await $('.co-notice:has-text("讨论已更新")').waitFor()
  assert.equal(sends.length,0)
  assert.equal(uploads.length,0)
  await $('#create-generate').click()
  await $('.co-confirm[open]').waitFor()
  assert.equal(await $('.co-confirm textarea').inputValue(),'最终改为双手挥手。')
  await $('.co-references:has-text("窗影.png")').waitFor()
  assert.doesNotMatch(await $('.co-confirm details p').textContent(),/海边\.png|海边挥手/)
  assert.equal(uploads.length,0)
  await click('确认生成')
  await page.getByRole('button',{name:'暂停查询'}).waitFor()
  assert.deepEqual(uploads,[{name:'窗影.png',mime:'image/png',bytes:image}])
  assert.equal(sends.length,1)
  assert.match(sends[0].text,/最终改为双手挥手/)
  assert.doesNotMatch(sends[0].text,/收尾时轻轻眨眼|外部接手后改为挥手/)
  assert.deepEqual(sends[0].attachmentIds,['窗影.png'])
  assert.notEqual(sends[0].sessionId,discussions[0].sessionId)
  await $('#home').click()
  const remaining=await drafts()
  assert.ok(remaining.items.some(item=>item.id===second.active))
  await $('#new-draft').click()
  await ready('')
  // 同一个端口换成另一个工作区，旧窗口的新草稿必须留在表单里，不能落到新目录。
  const port=Number(new URL(app.url).port)
  await app.close()
  app=await serve({root:join(temp.path,'another','runs'),open:async()=>({accounts:()=>[],async close(){}}),port})
  const unsaved='旧页面尚未保存的想法'
  await fill(unsaved)
  await $('.co-save:has-text("未保存")').waitFor()
  assert.match(await $('.co-save').textContent(),/工作区.*刷新/)
  assert.equal(await $('#create-prompt').inputValue(),unsaved)
  assert.deepEqual((await (await fetch(app.url+'/api/drafts')).json()).items,[])
  assert.ok(requests.some(r=>r.path==='/api/jobs/deliver'))
  assert.ok(requests.filter(r=>r.path!=='/api/identity').every(r=>r.workspace===workspace))
  assert.equal(requests.filter(r=>r.path==='/api/identity').length,4,'含外部续聊后重新打开工作台')
  await shot('workspace-changed')
  await page.reload()
  await ready('')
  await $('#connection:has-text("本地模式")').waitFor()
  assert.ok(await $('#create-send').isDisabled())
  assert.deepEqual(errors,[])
  console.log('Edge 草稿验证通过，旧文件保留，跨端口恢复、排队保存、切稿续聊和确认上传均符合预期。',target)
}catch(error){
  if(page&&!page.isClosed())await shot('failure')
  throw error
}finally{
  await browser.close()
  await app.close()
  temp.remove()
}
