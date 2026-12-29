// 项目介绍使用合成对话和空白临时工作区，无需任何真实账号。
import {chromium} from 'playwright-core'
import {mkdtempDisposableSync,mkdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {serve} from '../server/http.mjs'

using temp=mkdtempDisposableSync(join(tmpdir(),'muse-emotion-demo-'))
const target=resolve(process.env.MUSE_REVIEW_DIR||'runs/preview-verify/showcase')
mkdirSync(target,{recursive:true})
const events=[]
const takes=[
  ['小猫上班第一天，在键盘边打盹，被点名了。','镜头贴近键盘。小猫的下巴快碰到空格键时，耳朵先竖起来。它睁圆眼，坐直，假装从头到尾都在听。'],
  ['再心虚一点，别反复转头。','让它只动眼睛，偷偷往屏幕那边瞟一眼。爪子还压着空格键，等它慢慢松开，键帽弹回去，眼皮也跟着落下来。']
]
const app=await serve({root:join(temp.path,'runs'),open:async()=>({
  accounts:()=>[{id:'demo',alias:'演示账号'}],async warm(){},async drop(){},async close(){},async ping(){},
  fleet:{
    protocolSessions:async()=>({sessions:[]}),protocol:{ensureGroupSession:async()=> 'demo'},
    protocolChatHistory:async(id,sessionId)=>({sessionId,events,maxSeq:events.length}),
    async sendProtocolChat(id,{text,sessionId}){
      const reply=takes[events.length/2][1]
      events.push({role:'user',seq:events.length+1,text,files:[]})
      events.push({role:'assistant',seq:events.length+1,text:reply,files:[],isFinalReply:true})
      return {sent:true,sessionId}
    }
  }
})})
const browser=await chromium.launch({channel:'msedge',headless:true})
try {
  const page=await browser.newPage({viewport:{width:1110,height:748},deviceScaleFactor:1.5})
  page.setDefaultTimeout(9000)
  await page.goto(app.url)
  const prompt=page.locator('#create-prompt')
  for(const [line,reply] of takes) {
    await prompt.fill(line)
    await prompt.press('Enter')
    await page.getByText(reply,{exact:true}).waitFor()
  }
  const snap=async name=>page.screenshot({path:join(target,name+'.png'),animations:'disabled'})
  await page.locator('.brand').click()
  await snap('conversation')
  await page.locator('#settings').click()
  await page.locator('#prompt-settings textarea:visible').first().waitFor()
  await snap('prompts')
  await page.locator('[data-setting=about]').click()
  await snap('about')
} finally {await browser.close();await app.close()}
