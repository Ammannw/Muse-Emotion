// 全程使用临时工作区、合成视频和测试账号。
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { serve } from '../server/http.mjs'
import { register, annotate } from '../server/projects.mjs'
import { adopt, exportGif } from '../server/media.mjs'

const out=resolve(process.env.MUSE_REVIEW_DIR||'runs/ui-review/desk')
mkdirSync(out,{recursive:true})
using temp=mkdtempDisposableSync(join(tmpdir(),'muse-design-'))
const root=join(temp.path,'runs')
const sample=join(temp.path,'test.mp4')
const image=join(temp.path,'test.jpg')
const prompt=join(temp.path,'test.txt')
execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=size=320x320:rate=24:duration=2','-c:v','libx264',sample],{windowsHide:true})
execFileSync('ffmpeg',['-v','error','-i',sample,'-frames:v','1',image],{windowsHide:true})
writeFileSync(prompt,'清晨，星豆坐在窗边，望向车窗外。随着列车穿过光影交错的树林，窗上的倒影也跟着变化。她听到旁边有人叫她的名字，耳朵轻轻一动，目光离开车窗，慢慢转头看向镜头，嘴角微微上扬，最后眨一次眼。全程保持固定机位，窗边的风景自然掠过。')
const aliases=['演示一组','演示二组','视频创作 A','视频创作 B','分镜研究','美术设计','场景测试','动作研究','审核','备用账号 1','备用账号 2']
const open=async()=>({
  accounts:()=>aliases.map(alias=>({alias,id:alias})),
  accountInfo:()=>aliases.map((alias,i)=>({alias,needsLogin:i===4,proxyMode:'inherit'})),
  close:async()=>{}
})
for(const [name,title,character] of [['window','窗边','星豆'],['forest','林间','小雨']]) {
  const dir=join(root,name)
  mkdirSync(dir,{recursive:true})
  copyFileSync(sample,join(dir,'original.mp4'))
  register(root,name,{title,character,mode:'import'})
  await exportGif(root,name)
  adopt(root,name,1)
}
const isolated=await serve({root,open})
const browser=await chromium.launch({channel:process.env.EDGE_CHANNEL||'msedge',headless:true})
const page=await browser.newPage({viewport:{width:1180,height:820}})
page.setDefaultTimeout(12000)
const errors=[]
page.on('pageerror',e=>errors.push(e.message))
const $=s=>page.locator(s)
const shot=async name=>{
  await page.waitForTimeout(260)
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
  await page.screenshot({path:join(out,name+'.png')})
}
async function pickMenu(selector,option) {
  const field=$(selector)
  await field.click()
  await page.waitForFunction(s=>document.querySelector(s).matches(':open'),selector)
  await page.waitForTimeout(240)
  assert.equal(await field.evaluate(el=>getComputedStyle(el,'::picker(select)').appearance),'base-select')
  const pos=await field.evaluate((el,i)=>el.options[i].getBoundingClientRect().toJSON(),option)
  const {width,height}=page.viewportSize()
  assert.ok(pos.left>=0 && pos.right<=width && pos.top>=0 && pos.bottom<=height,JSON.stringify(pos))
  await page.mouse.move(pos.left+16,pos.top+pos.height/2)
  return ()=>page.mouse.click(pos.left+16,pos.top+pos.height/2)
}
try {
  await page.goto(isolated.url)
  await $('#create-alias:enabled').waitFor()
  assert.ok(await $('#connection').isHidden())
  const choose=await pickMenu('#create-alias',3)
  await shot('account-picker')
  await choose()
  assert.equal(await $('#create-alias').inputValue(),aliases[2])
  assert.ok(await $('#create-alias').evaluate(el=>document.activeElement===el))
  await $('#create-alias').press('Space')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  assert.equal(await $('#create-alias').inputValue(),aliases[3])
  await $('#people').click()
  await $('article.account .signal:has-text("重新登录")').waitFor()
  assert.ok(await $('article.account:has-text("分镜研究") [data-key^=acct-]').isDisabled())
  await shot('accounts')
  await $('#tasks').click()
  assert.equal(await $('.work').count(),2)
  for (const img of await $('.work img').all()) await img.evaluate(el=>el.decode())
  await shot('projects')
  await $('#work-search').fill('星豆')
  assert.equal(await $('.work').count(),1)
  for(const title of await $('.work').allTextContents()) assert.match(title,/星豆/)
  await $('#work-search').fill('找不到的作品')
  await $('#empty:has-text("暂无相关作品")').waitFor()
  await $('#work-search').fill('')
  await $('[data-filter="finished"]').click()
  assert.equal(await $('.work .cover img').count(),2)
  await page.setViewportSize({width:834,height:564})
  await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'})
  await $('#home').click()
  await pickMenu('#create-alias',2)
  await shot('account-picker-dark')
  await page.keyboard.press('Escape')
  assert.equal(await $('#create-alias').inputValue(),aliases[3])
  {
    const dir=join(root,'demo')
    mkdirSync(dir,{recursive:true})
    copyFileSync(sample,join(dir,'original.mp4'))
    copyFileSync(prompt,join(dir,'submitted_prompt.txt'))
    register(root,'demo',{title:'清晨犯困',character:'星豆',mode:'agent',alias:aliases[2],request:'星豆在真实的书桌上打瞌睡。突然清醒，强装精神，最后又忍不住犯困。',
      prompt,inputs:[{name:'demo.jpg',role:'角色人设',mime:'image/jpeg',path:image}]})
    annotate(root,'demo',{text:'这里留一拍再睁开眼睛。',time:1.25})
    annotate(root,'demo',{kind:'review',text:'留意开头与结尾的姿态。'})
    register(root,'another',{title:'清晨犯困',mode:'agent',parent:'demo',request:'测试另一版本'})
    writeFileSync(join(dir,'receipt.json'),JSON.stringify({sessionId:'test',baseline:0,marker:'demo',alias:aliases[2],started:new Date().toISOString()}))
    await exportGif(root,'demo')
    adopt(root,'demo',1)
    await page.goto(isolated.url)
    await $('#tasks').click()
    await $('.work').filter({hasText:'清晨犯困'}).click()
    await $('.cut-preview:enabled').waitFor({timeout:30000})
    assert.equal(await $('.versions').inputValue(),'demo')
    await shot('small-dark')
    await page.setViewportSize({width:1180,height:820})
    await page.emulateMedia({colorScheme:'light',reducedMotion:'no-preference'})
    await page.waitForFunction(()=>{
      const canvas=document.querySelector('.cut-track canvas')
      return Math.abs(canvas.clientWidth/canvas.clientHeight-canvas.width/canvas.height)<.02
    },null,{timeout:2500})
    await shot('edit')
    await pickMenu('.versions',1)
    await shot('version-picker')
    await page.keyboard.press('Escape')
    await pickMenu('[name="fps"]',2)
    await shot('fps')
    await page.keyboard.press('Escape')
    await $('.notes summary').click()
    await $('.notes p button').click()
    assert.ok(Math.abs(await $('.source').evaluate(el=>el.currentTime)-1.25)<0.01)
    await $('.record>summary').click()
    await $('.references img').evaluate(el=>el.decode())
    await page.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight))
    await shot('record')
    await $('.record-section summary').first().click()
    await $('.record-section pre').first().waitFor()
    assert.ok((await $('.record-section pre').first().textContent()).length>100)
    await $('.record>summary').evaluate(el=>el.scrollIntoView({block:'start'}))
    await shot('prompt')
  }
  assert.deepEqual(errors,[])
  console.log('桌面选择菜单、作品检索、账号和记录布局验证通过',out)
} catch(e) {
  console.error(errors)
  await page.screenshot({path:join(out,'failure.png')})
  throw e
} finally {
  await browser.close()
  await isolated.close()
}
