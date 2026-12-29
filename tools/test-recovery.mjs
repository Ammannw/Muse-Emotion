import assert from 'node:assert/strict'
import {mkdtempDisposableSync,writeFileSync,mkdirSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {chromium} from 'playwright-core'
import {serve} from '../server/http.mjs'
import {register} from '../server/projects.mjs'

using tmp=mkdtempDisposableSync(join(tmpdir(),'me-recovery-'))
const root=join(tmp.path,'runs'), out=resolve(process.env.MUSE_REVIEW_DIR||'runs/ui-review/recovery')
mkdirSync(root)
mkdirSync(out,{recursive:true})
const bad=join(tmp.path,'projects','损坏示例','project.json')
mkdirSync(join(bad,'..'),{recursive:true})
writeFileSync(bad,'{')
mkdirSync(join(root,'known'))
register(root,'known',{title:'保留的草稿'})
writeFileSync(join(root,'known','receipt.json'),JSON.stringify({title:'保留的草稿',marker:'fixture',sessionId:'fixture',baseline:0}))
writeFileSync(join(root,'issues.jsonl'),'{"stage":"download"}\nPRIVATE\n')
const app=await serve({root,open:async()=>({accounts:()=>[],async close(){}})})
const browser=await chromium.launch({channel:'msedge',headless:true})
try{
  const res=await fetch(app.url+'/api/notes',{method:'POST',headers:{'X-Muse-Video':'1','content-type':'application/json'},body:'PRIVATE'})
  assert.equal(res.status,400)
  const page=await browser.newPage({viewport:{width:1200,height:810}})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(7000)
  await page.goto(app.url)
  const $=s=>page.locator(s)
  await $('#tasks').click()
  await $('#filters [data-filter=pending]').click()
  await $('#grid').getByText('保留的草稿').waitFor()
  await $('#catalog-warning summary').click()
  await $('#catalog-warning li').getByText(/损坏示例/).or($('#catalog-warning li').filter({hasText:'损坏示例'})).first().waitFor()
  await page.screenshot({path:join(out,'catalog-warning.png')})
  await $('#people').click()
  await $('#diagnostics summary').click()
  await $('.local-events li').first().waitFor()
  const history=await $('#diagnostics').innerText()
  assert.match(history,/第 2 行/)
  assert.doesNotMatch(history,/PRIVATE/)
  await page.screenshot({path:join(out,'diagnostics.png')})
  // 旧轮询先发后到。切回时先渲染本地旧列表，下一次请求必须仍能得到更新。
  const report='**/api/projects?report=1'
  const release=Promise.withResolvers()
  const show=Promise.withResolvers()
  let requests=0
  await page.route(report,async route=>{
    if(++requests===1)await release.promise
    else if(requests===2)await show.promise
    await route.continue()
  })
  mkdirSync(join(root,'late'))
  register(root,'late',{title:'迟到的作品'})
  writeFileSync(join(root,'late','receipt.json'),JSON.stringify({title:'迟到的作品',marker:'late',sessionId:'fixture',baseline:0}))
  const queued=page.waitForRequest(report)
  await $('#tasks').click()
  await queued
  await $('#settings').click()
  const done=page.waitForResponse(report)
  release.resolve()
  await (await done).finished()
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
  const fresh=page.waitForRequest(report)
  await $('#tasks').click()
  await fresh
  await $('#filters [data-filter=pending]').click()
  await $('#grid').getByText('保留的草稿').waitFor()
  show.resolve()
  await $('#grid').getByText('迟到的作品').waitFor({timeout:3200})
  console.log('切页过程中返回的列表不会提前覆盖有效版本。')
  assert.deepEqual(errors,[])
  console.log('坏档与有效作品可共存，损坏诊断行与正常记录可同时查看。')
}finally{await browser.close();await app.close()}
