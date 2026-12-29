// 只读内置模板。临时工作区中的附加提示词由测试生成，账号列表为空。
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { serve } from '../server/http.mjs'

const out=resolve(process.env.MUSE_REVIEW_DIR||'runs/ui-review/prompt-editor')
mkdirSync(out,{recursive:true})
using temp=mkdtempDisposableSync(join(tmpdir(),'muse-prompts-'))
const root=join(temp.path,'runs')
const isolated=await serve({root,open:async()=>({accounts:()=>[],close:async()=>{}})})
const browser=await chromium.launch({channel:process.env.EDGE_CHANNEL||'msedge',headless:true})
const page=await browser.newPage({viewport:{width:1200,height:820}})
page.setDefaultTimeout(6000)
const errors=[], requests=[]
page.on('pageerror',e=>errors.push(e.message))
page.on('request',r=>{if(r.url().endsWith('/api/styles'))requests.push(r.method())})
const pane=page.locator('#prompt-settings')
const text=pane.locator('textarea')
const item=name=>pane.getByRole('button',{name,exact:true})
const shot=name=>page.screenshot({path:join(out,name+'.png'),animations:'disabled'})

async function measure(extra){
  const notes=Array.from({length:extra},(_,i)=>({id:'note-'+i,name:'提示词 '+i,text:'讨论稿 '+i,scope:'discuss'}))
  mkdirSync(join(temp.path,'settings'),{recursive:true})
  writeFileSync(join(temp.path,'settings','creation.json'),JSON.stringify({custom:[],notes}))
  await page.goto(isolated.url)
  await page.locator('#create-prompt:enabled').waitFor()
  await page.evaluate(()=>{
    const list=document.querySelector('#prompt-settings aside')
    const stats=window.measurements={removed:0,focusLost:0,times:[]}
    new MutationObserver(changes=>{
      for(const c of changes)stats.removed+=c.removedNodes.length
    }).observe(list,{childList:true})
    // 只计事件处理时间，不包含自动化等待、网络或随后绘制，耗时仅用作参考。
    let start
    for(const event of ['click','input']){
      window.addEventListener(event,()=>start=performance.now(),true)
      window.addEventListener(event,e=>{
        const ms=performance.now()-start
        const b=e.target.closest('button')
        if(b&&e.composedPath().includes(list)){
          stats.times.push(ms)
          if(b!==document.activeElement)stats.focusLost++
        }else if(b?.id==='settings')stats.open=ms
        else if(b?.dataset.setting==='prompts')stats.tab=ms
        else if(e.target.matches('textarea'))stats[event]=ms
      })
    }
  })
  await page.locator('#settings').click()
  await page.locator('[data-setting=about]').click()
  await page.locator('[data-setting=prompts]').click()
  const original=await text.inputValue()
  for(let i=0;i<4;i++){
    for(const name of ['手绘动画','全局指导','讨论提示词','制作提示词','实景表情']){
      await item(name).click()
      assert.equal(await pane.locator('aside [aria-pressed=true]').textContent(),name)
    }
  }
  assert.equal(await text.inputValue(),original)
  await shot('prompts-'+extra)
  await text.click()
  assert.ok(await text.evaluate(el=>el===document.activeElement))
  await page.keyboard.press('Control+End')
  await page.keyboard.insertText('保留编辑')
  assert.equal(await text.inputValue(),original+'保留编辑')
  const stats=await page.evaluate(()=>window.measurements)
  const sorted=stats.times.toSorted((a,b)=>a-b)
  stats.extra=extra
  stats.medianMs=(sorted[sorted.length/2-1]+sorted[sorted.length/2])/2
  console.log({extra,medianMs:stats.medianMs,removed:stats.removed,focusLost:stats.focusLost})
  return stats
}

try{
  const results=[await measure(0),await measure(200)]
  writeFileSync(join(out,'timing.json'),JSON.stringify({edge:browser.version(),results},null,2))
  assert.deepEqual(requests,['GET','GET'])
  for(const stats of results){
    assert.equal(stats.times.length,20)
    assert.equal(stats.removed,0,'切换提示词时不应拆掉侧栏')
    assert.equal(stats.focusLost,0,'切换提示词时保留按钮焦点')
  }

  // 重选当前项保留正文与阅读位置。切走时必须给出放弃修改的选择。
  const edited=await text.inputValue()
  const scroll=await text.evaluate(el=>el.scrollTop)
  assert.ok(scroll>0)
  await item('实景表情').click()
  assert.equal(await text.inputValue(),edited)
  assert.equal(await text.evaluate(el=>el.scrollTop),scroll)
  const dialog=page.locator('dialog.decision')
  const leave=async (choice,name)=>{
    await item(name).click()
    await dialog.waitFor()
    assert.match(await dialog.innerText(),/未保存/)
    assert.ok(await dialog.getByRole('button',{name:'取消'}).evaluate(b=>b===document.activeElement))
    if(choice==='dismiss')await page.keyboard.press('Enter')
    else await dialog.getByRole('button',{name:'放弃修改'}).click()
    await dialog.waitFor({state:'detached'})
    assert.ok(await item(name).evaluate(b=>b===document.activeElement))
  }
  await leave('dismiss','制作提示词')
  assert.equal(await text.inputValue(),edited)
  await page.locator('[data-setting=about]').click()
  await page.locator('[data-setting=prompts]').click()
  assert.equal(await text.inputValue(),edited)
  await leave('accept','制作提示词')
  assert.equal(await text.evaluate(el=>el.scrollTop),0)
  await pane.locator('summary').click()
  await item('制作提示词').click()
  assert.ok(await pane.locator('details').evaluate(el=>el.open))
  await item('实景表情').click()
  assert.equal(await text.evaluate(el=>el.scrollTop),0)
  assert.equal(await pane.locator('details').evaluate(el=>el.open),false)

  // 长列表最后两行就地切换，服务端校验失败仍能看到反馈和编辑内容。
  await item('提示词 199').click()
  const list=pane.locator('aside')
  const bottom=await list.evaluate(el=>el.scrollTop)
  assert.ok(bottom>0)
  await item('提示词 198').click()
  assert.equal(await list.evaluate(el=>el.scrollTop),bottom)
  assert.equal(await text.inputValue(),'讨论稿 198')
  await text.fill('不可丢弃的编辑')
  await pane.locator('input').fill(' ')
  await item('保存修改').click()
  const error=pane.locator('.co-result.error')
  await error.waitFor()
  assert.match(await error.textContent(),/请填写提示词名称/)
  assert.ok(await error.evaluate(el=>el.getBoundingClientRect().bottom<=innerHeight))
  assert.equal(await text.inputValue(),'不可丢弃的编辑')
  await shot('error')
  await pane.locator('input').fill('修改后的提示词')
  await item('保存修改').click()
  await pane.locator('.co-result:has-text("已保存")').waitFor()
  assert.equal(await pane.locator('aside [aria-pressed=true]').textContent(),'修改后的提示词')
  assert.equal(await text.inputValue(),'不可丢弃的编辑')
  await item('实景表情').click()
  const original=await text.inputValue()
  await text.fill('需要确认才能替换')
  await item('恢复默认').click()
  await dialog.waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({state:'detached'})
  assert.equal(await text.inputValue(),'需要确认才能替换')
  await item('恢复默认').click()
  await dialog.getByRole('button',{name:'恢复默认'}).click()
  await dialog.waitFor({state:'detached'})
  assert.equal(await text.inputValue(),original)
  assert.equal(await pane.locator('.co-result').textContent(),'未保存')
  assert.deepEqual(errors,[])
}finally{
  await browser.close()
  await isolated.close()
}
