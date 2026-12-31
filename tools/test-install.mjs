// Installation acceptance harness. Only the controller uses the development Node/Edge.
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempDisposableSync, mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync, copyFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { createServer } from 'node:net'
import { createInterface } from 'node:readline'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const {version:appVersion}=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'))
assert.equal(process.env.MUSE_INSTALL_EDITION,undefined,'安装测试使用 MUSE_EDITION，请检查变量名')
const edition=process.argv[2] || process.env.MUSE_EDITION || 'Standard'
assert.ok(['Lite','Standard','Full'].includes(edition))
const bundled=edition!=='Lite'
const setup=resolve(process.argv[3]||'release','Muse-Emotion-'+appVersion+'-'+edition+'-x64.exe')
const {createHash}=await import('node:crypto')
const digest=createHash('sha256').update(readFileSync(setup)).digest('hex')
console.log('Testing',edition,setup,digest)
const evidence=resolve(process.env.MUSE_REVIEW_DIR||'runs/ui-review/installed-'+edition)
mkdirSync(evidence,{recursive:true})
using temp=mkdtempDisposableSync(join(tmpdir(),'muse-clean-'))
const base=temp.path, app=join(base,'应用 程序'), local=join(base,'Local')
const user=join(local,'Muse Video'), work=join(user,'Workspace')
const bin=join(app,'runtime'), node=join(bin,'node.exe')
const os=process.env.SystemRoot
const env={
  SystemRoot:os, WINDIR:os, ComSpec:join(os,'System32','cmd.exe'),
  PATH:join(os,'System32'), LOCALAPPDATA:local, APPDATA:join(base,'Roaming'), USERPROFILE:base,
  TEMP:base,TMP:base, HTTPS_PROXY:'http://127.0.0.1:1',HTTP_PROXY:'http://127.0.0.1:1',NO_PROXY:'127.0.0.1,localhost', MUSE_STUDIO_DIR:join(base,'absent'),PYTHONHOME:join(base,'no-python'),
  PYTHONPATH:join(base,'no-packages')
}
for(const dir of [local,env.APPDATA])mkdirSync(dir)
const run=(file,args,opts={})=>execFileSync(file,args,{cwd:base,env,encoding:'utf8',windowsHide:true,timeout:120_000,...opts})
async function freePort(){
  const listener=createServer()
  listener.listen(0,'127.0.0.1')
  await once(listener,'listening')
  const port=listener.address().port
  listener.close()
  await once(listener,'close')
  return String(port)
}
const flag=['--disable-warning=ExperimentalWarning']
const deskCmd=(...args)=>JSON.parse(run(node,[...flag,join(app,'tools/workbench.mjs'),...args]))
const agent=(...args)=>JSON.parse(run(env.ComSpec,['/d','/c','agent.cmd',...args],{cwd:app}))
// Controller supplies the user's existing tool pair only after the clean launch.
const localTools=resolve('runtime')
const streams=file=>JSON.parse(run(join(localTools,'ffprobe.exe'),['-v','error','-count_frames','-show_streams','-of','json',file])).streams
function sample(name,seconds,...options) {
  const file=join(base,name)
  run(join(localTools,'ffmpeg.exe'),['-v','error','-f','lavfi','-i','testsrc2=size=320x240:rate=12:duration='+seconds,...options,file])
  return file
}
function checkMotion(gif) {
  // 与直发入口共用本地备料流程，停在 prepare，不连接账号。
  const motion=JSON.parse(run(node,[...flag,'--input-type=module','-e',`
    import {readFileSync} from 'node:fs'
    import {resolve} from 'node:path'
    import {enterWorkspace} from './server/paths.mjs'
    import {stageForm} from './server/runs.mjs'
    import {prepare} from './server/guide.mjs'
    enterWorkspace()
    const root=resolve('runs'), form=new FormData()
    form.set('mode','direct')
    form.set('prompt','本地动作参考检查')
    form.set('roles','动作参考')
    form.set('files',new File([readFileSync(process.argv[1])],'动作.gif',{type:'image/gif'}))
    const {plan}=await stageForm(root,form)
    await prepare(root,form,plan)
    console.log(JSON.stringify(plan.inputs[0]))
  `,gif],{cwd:app}))
  assert.deepEqual([motion.name,motion.mime,motion.role],['动作.mp4','video/mp4','动作参考'])
  const result=streams(motion.path)
  assert.deepEqual(result.map(s=>s.codec_name),['h264'])
  const [clip]=result
  const [reference]=streams(gif)
  assert.deepEqual([clip.width,clip.height,Number(clip.nb_read_frames)],[reference.width,reference.height,Number(reference.nb_read_frames)])
  assert.ok(Math.abs(Number(clip.duration)-Number(reference.duration))<0.001)
}
async function server(fn) {
  const p=spawn(node,[...flag,join(app,'server/index.mjs'),'--desktop'],{cwd:base,env,windowsHide:true,stdio:['pipe','pipe','inherit']})
  const exited=once(p,'exit')
  const rl=createInterface({input:p.stdout})
  const url='http://127.0.0.1:'+env.MUSE_VIDEO_PORT
  try {
    const [line]=await Promise.race([once(rl,'line'),exited])
    assert.ok(String(line).includes(url))
    await fn(url)
  } finally {
    p.stdin.end()
    assert.equal((await exited)[0],0)
  }
}
try {
  for(const tool of ['node','python','ffmpeg','ffprobe'])
    assert.throws(()=>run(join(os,'System32','where.exe'),['/q',tool+'.exe']),{status:1},tool+' found on isolated PATH')
  run(setup,['--isolated',app])
  assert.ok(existsSync(join(app,'installed.flag')))
  const installed=JSON.parse(readFileSync(join(app,'package.json'),'utf8'))
  assert.equal(installed.version,appVersion)
  const {fingerprint,buildId}=await import('../server/connection/build-id.mjs')
  // 公开源码的旧作映射必须为空。内部打包替换映射后，其余后台模块仍应逐个匹配。
  const legacy=readFileSync(join(app,'server/legacy.mjs'),'utf8').replaceAll('\r\n','\n')
  assert.equal(legacy,'export const legacyGroups = []\nexport const characters = []\n')
  if(legacy===readFileSync(resolve('server/legacy.mjs'),'utf8').replaceAll('\r\n','\n'))
    assert.equal(fingerprint(app),buildId,'安装的后台与源码不一致')
  else for(const name of readdirSync(resolve('server'),{recursive:true}).filter(n=>n.endsWith('.mjs')&&n!=='legacy.mjs'))
    assert.deepEqual(readFileSync(join(app,'server',name)),readFileSync(resolve('server',name)),name)
  for(const name of ['connection/build-id','production-pool','creation/outcome'])assert.ok(existsSync(join(app,'server',name+'.mjs')),name)
  assert.ok(!existsSync(user))
  const files=readdirSync(app,{recursive:true})
  assert.ok(!files.some(f=>/\.(vault|dpapi|db|pyc)$|(^|[\\/])(runs|projects|成品|参考|data|profiles)([\\/]|$)/i.test(f)),'unexpected data in package')
  for(const path of ['server/creation/discussion.mjs','server/connection/policy.mjs','server/connection/service.mjs','node_modules/busboy/lib/index.js','node_modules/streamsearch/lib/sbmh.js','server/quota/index.mjs','server/accounts/requests.mjs','server/accounts/network.mjs','server/accounts/private-login.mjs','web/collection/menu.js','web/accounts/cards.js','web/accounts/login.js','tools/quota_read.py','handbook/prompts/discuss.md'])
    assert.ok(existsSync(join(app,path)),path)
  assert.equal(run(join(bin,'python/python.exe'),['-B','-c','import quota_read,session_bridge;print("modules")']).trim(),'modules')
  assert.equal(run(join(bin,'python/python.exe'),['-B','-c','from video_stream import video_call;print(callable(video_call))']).trim(),'True')
  assert.ok(!files.some(f=>/\.7z$|7zdec\.exe$|^\.setup-/i.test(f)),'installer scratch files remain')
  assert.equal(files.filter(f=>/(ffmpeg|ffprobe)\.exe$/i.test(f)).length,bundled?2:0)
  assert.equal(existsSync(join(bin,'media/licenses/GPLv3.txt')),bundled)
  assert.ok(!files.some(f=>/(Framework|WebView2|Standard)\.exe$/i.test(f)))
  for(const item of ['LICENSE','THIRD_PARTY_NOTICES.md','Repair.exe','runtime/media-unpack.exe'])
    assert.ok(existsSync(join(app,item)),item)
  assert.equal(agent('env').media.ready,bundled)
  console.log('Installed into a fresh directory with no user state',files.length)
  env.MUSE_VIDEO_PORT=await freePort()
  // 占用目标端口并同时启动两个窗口。首个应自行换端口，第二个应直接退出。
  const blocked=createServer(socket=>socket.destroy())
  blocked.listen(Number(env.MUSE_VIDEO_PORT),'127.0.0.1')
  await once(blocked,'listening')
  try{
    const launch=()=>spawn(join(app,'Muse Emotion.exe'),['--smoke'],{cwd:base,env,windowsHide:true,stdio:'ignore',timeout:50000})
    const first=launch(),firstExit=once(first,'exit')
    const marker=join(user,'Desktop')
    const started=Date.now()
    while(!existsSync(marker)&&first.exitCode==null&&Date.now()-started<10000)
      await new Promise(resolve=>setTimeout(resolve,20))
    assert.ok(existsSync(marker))
    await new Promise(resolve=>setTimeout(resolve,130))
    const second=launch(),secondExit=once(second,'exit')
    const [winner]=await Promise.race([firstExit.then(()=>['first']),secondExit.then(()=>['second'])])
    const codes=await Promise.all([firstExit,secondExit])
    assert.deepEqual(codes,[[0,null],[0,null]])
    assert.equal(winner,'second')
    assert.ok(blocked.listening)
    console.log('Busy port, one WebView instance and duplicate launch verified')
  }finally{blocked.close()}
  env.MUSE_VIDEO_PORT=await freePort()
  copyFileSync(join(user,'Desktop','smoke.png'),join(evidence,'window.png'))
  assert.deepEqual(deskCmd('accounts').accounts,[])
  if(bundled)assert.equal(agent('env').media.kind,'runtime')
  else assert.equal(agent('env','use',localTools).kind,'local')
  assert.equal(deskCmd('env').media.ready,true)
  assert.deepEqual(deskCmd('context').projects,[])
  const context=agent('context')
  assert.deepEqual(context.characters,[])
  assert.deepEqual(context.examples,[])
  assert.ok(context.standard && context.template)
  assert.match(context.standard,/保留原画幅和逐帧节奏/)
  assert.doesNotMatch(context.standard,/补边转为方形视频/)
  const commands=agent('help').usage
  for(const cmd of ['status','draft','discussion','diagnostics','plan','motion','import','clip','preview'])
    assert.ok(Object.hasOwn(commands,cmd),cmd)
  assert.deepEqual(agent('drafts').items,[])
  for(const name of ['app.js','compose.js','creation/discussion.js','creation/materials.js'])
    assert.deepEqual(readFileSync(join(app,'web',name)),readFileSync(resolve('web',name)),name)
  assert.ok(existsSync(join(work,'briefs')))
  const ping=run(join(bin,'python','python.exe'),['-B',join(app,'tools/session_bridge.py')],{
    input:JSON.stringify({id:1,method:'ping',params:{}})+'\n'})
  assert.ok(JSON.parse(ping).result.ok)
  const source=join(user,'Accounts')
  run(node,[...flag,'--input-type=module','-e',
    "import {openStudio} from './server/studio.mjs';const db=await openStudio();try{await db.fleet.create({name:'测试账号',tags:[],driver:'protocol'})}finally{await db.close()}"],
    {cwd:app,env:{...env,MUSE_VIDEO_ACCOUNTS:source}})
  const input=sample('剪辑实测.mp4',1,'-c:v','libx264')
  const mov=sample('带声音.mov',1,'-f','lavfi','-i','anullsrc=d=1','-c:a','aac','-c:v','libx265','-preset','ultrafast','-x265-params','log-level=error:pools=1')
  const webm=sample('分段变速.webm',2.5,'-c:v','libvpx-vp9','-deadline','realtime')
  assert.deepEqual(streams(mov).map(s=>s.codec_name),['hevc','aac'])
  assert.deepEqual(streams(webm).map(s=>s.codec_name),['vp9'])
  const browser=await chromium.launch({channel:'msedge',headless:true})
  let gif,edited
  try {
    const page=await browser.newPage({viewport:{width:1150,height:810}})
    const errors=[]
    page.on('pageerror',e=>errors.push(e.message))
    const $=s=>page.locator(s)
    const click=name=>page.getByRole('button',{name,exact:true}).click()
    const shot=name=>page.screenshot({path:join(evidence,name+'.png'),animations:'disabled'})
    async function importClip(input,frames) {
      await $('#tasks').click()
      const file=page.waitForEvent('filechooser')
      await click('导入视频')
      await (await file).setFiles(input)
      await $('.cut-preview:enabled').waitFor()
      const name=await $('.versions').inputValue()
      const dir=join(work,'runs',name)
      assert.ok(readFileSync(join(dir,'source')).equals(readFileSync(input)))
      const copy=streams(join(dir,'original.mp4'))
      assert.deepEqual(copy.map(s=>s.codec_name),['h264'])
      assert.equal(Number(copy[0].nb_read_frames),frames)
      return name
    }
    await server(async url=>{
      await page.goto(url)
      await $('#connection:has-text("请登录")').waitFor()
      await $('.empty-character').waitFor()
      assert.equal(await $('[data-key=account-import]').count(),0)
      await $('#people').click()
      await $('#settings').click()
      await $('[data-setting=about]').click()
      assert.equal(await $('#app-version').textContent(),appVersion)
      await shot('about')
      await $('[data-setting=proxy]').click()
      await $('#proxy-settings select').waitFor()
      await $('#people').click()
      await click('添加账号')
      await $('.account-sheet input[name=alias]').fill('试用')
      assert.equal(await $('.account-sheet [name=method],.account-sheet [name=cookie],.account-sheet [data-key=copy-login]').count(),0)
      assert.equal(await $('.account-sheet select[name=mode]').inputValue(),'inherit')
      assert.equal(await $('.account-sheet select[name=mode] [value=clash]').count(),0)
      await page.getByRole('button',{name:'打开无痕窗口'}).waitFor()
      await shot('add')
      await click('取消')
      await click('测试账号')
      await $('.account-detail:not([hidden]) .quota-detail').first().waitFor()
      await click('自动调度')
      await $('.dispatch-sheet select').selectOption('sequence')
      await $('.dispatch-sheet [type=submit]').click()
      await $('.dispatch-sheet').waitFor({state:'hidden'})
      await click('管理 测试账号')
      await $('.account-sheet [data-key=rename]').click()
      await $('.account-sheet input[name=newAlias]').fill('工作台演示')
      await click('保存')
      await $('article:has-text("工作台演示")').waitFor()
      assert.deepEqual(deskCmd('accounts').accounts,['工作台演示'])
      await shot('accounts')
      await $('#home').click()
      await $('#create-prompt').fill('只打开方案，不提交')
      // 新机使用无登录数据的占位账号，必须阻止真实发包。
      assert.equal(await $('#create-generate').isDisabled(),true)
      assert.equal(await $('#create-send').isDisabled(),true)
      // 仅给视图合成账号可用状态。真实安装目录仍负责预览，制片接口禁止访问。
      const requests=[]
      const statePath=/\/api\/state(?:\?.*)?$/
      const gate=async route=>{requests.push(route.request().url());await route.abort()}
      await page.route('**/api/jobs**',gate)
      await page.route('**/api/discussion',gate)
      await page.route(statePath,async route=>{
        const response=await route.fetch()
        const data=await response.json()
        assert.equal(data.accountInfo.length,1)
        assert.equal(data.accountInfo[0].needsLogin,true)
        data.accountInfo[0].needsLogin=false
        await route.fulfill({response,json:data})
      })
      await $('#refresh').evaluate(button=>button.click())
      await $('#create-generate').click()
      await $('#confirm-generate:enabled').waitFor()
      await shot('confirm-only')
      await page.keyboard.press('Escape')
      assert.equal(deskCmd('context').projects.length,0)
      await page.unroute(statePath)
      await page.unroute('**/api/jobs**',gate)
      await page.unroute('**/api/discussion',gate)
      assert.deepEqual(requests,[])
      console.log('Local login gate, simulated ready state and installed draft preview verified')
      await $('#edit-style').click()
      await $('.co-options[open]').waitFor()
      await page.keyboard.press('Escape')
      await importClip(input,12)
      await click('逐帧')
      await $('.analysis img').first().evaluate(el=>el.decode())
      await page.keyboard.press('Escape')
      await click('导出 GIF')
      await $('.export-link').waitFor()
      await click('设为成品')
      await page.getByText('取消成品',{exact:true}).first().waitFor()
      gif=join(work,'成品','其他','剪辑实测.gif')
      const [check]=streams(gif)
      assert.equal(check.codec_name,'gif')
      assert.equal(Number(check.nb_frames),12)
      await shot('edit')
      checkMotion(sample('动作参考.gif',4,'-f','gif'))
      const movie=await importClip(mov,12)
      const output=agent('export',movie)
      assert.equal(Number(streams(join(work,output.path))[0].nb_read_frames),12)
      const name=await importClip(webm,30)
      const {pages,csv}=agent('review',name)
      assert.equal(pages.length,2)
      const rows=readFileSync(join(work,csv),'utf8').trim().split(/\r?\n/).slice(1)
      assert.deepEqual(rows.map(row=>Number(row.split(',')[0])),Array.from({length:30},(_,i)=>i))
      await click('逐帧')
      await $('.analysis img').nth(1).waitFor()
      for(const image of await $('.analysis img').all()) {
        await image.scrollIntoViewIfNeeded()
        await image.evaluate(el=>el.decode())
      }
      await shot('review')
      await page.keyboard.press('Escape')
      const report='测试色块，逐帧表覆盖第 0 至 29 帧。'
      writeFileSync(join(work,'briefs','review.md'),report)
      agent('report',name,'briefs/review.md')
      // 12 fps，保留 0.5–2 秒，再将最后半秒加速两倍。共 1.75 秒，21 帧。
      for(let i=0;i<6;i++) {
        await $('.cut-left').press('ArrowRight')
        await $('.cut-right').press('ArrowLeft')
      }
      await click('＋ 添加片段')
      await $('[name=speed]').fill('2')
      await $('[name=speed]').press('Tab')
      await $('[name=fps]').selectOption('12')
      await $('.cut-settings details summary').click()
      await $('[name=crop]').selectOption('square')
      await click('拼接预览')
      await $('.cut-full img:visible').evaluate(el=>el.decode())
      await page.keyboard.press('Escape')
      await click('导出 GIF')
      await $('.export-link').waitFor()
      const saved=agent('inspect',name)
      assert.equal(saved.review,report)
      const [record]=saved.version.exports
      assert.deepEqual(record.options.segments,[{start:0.5,end:2,speed:1},{start:2,end:2.5,speed:2}])
      edited=join(work,record.path)
      const [cut]=streams(edited)
      assert.deepEqual([cut.codec_name,cut.width,cut.height,Number(cut.nb_read_frames),Number(cut.duration)],['gif',320,320,21,1.75])
      await shot('segments')
      await page.goto('about:blank')
    })
    await server(async url=>{
      await page.goto(url)
      await $('#tasks').click()
      await $('.work').filter({hasText:'剪辑实测'}).click()
      await $('.export-link').waitFor()
      const link=await $('.export-link').getAttribute('data-url')
      assert.ok(readFileSync(gif).equals(Buffer.from(await (await fetch(url+link)).arrayBuffer())))
      assert.deepEqual(deskCmd('accounts').accounts,['工作台演示'])
      await $('#home').click()
      await $('#tasks').click()
      await $('[data-filter=video]').click()
      await $('.work').filter({hasText:'分段变速'}).click()
      await $('.export-link img').evaluate(el=>el.decode())
      const restored=await $('.export-link').getAttribute('data-url')
      assert.ok(readFileSync(edited).equals(Buffer.from(await (await fetch(url+restored)).arrayBuffer())))
      await $('.cut-preview:enabled').waitFor()
      await page.waitForFunction(()=>document.querySelector('video.source')?.readyState>=2)
      await shot('reopen')
      await page.goto('about:blank')
    })
    assert.deepEqual(errors,[])
  } finally {await browser.close()}
  console.log('Window, bridge, accounts, private login controls, rename, MP4/MOV/WebM, GIF motion, review, segmented export and reopen verified')
  // 只替换原生文件夹选择器。安装目录解析、数据复制和重启走实际入口。
  const parent=join(base,'新位置')
  mkdirSync(parent)
  run(node,[...flag,'--input-type=module','-e',`
    import {workspaceFolder} from './server/workspace-folder.mjs'
    import {join} from 'node:path'
    import {workspace} from './server/paths.mjs'
    const manager=workspaceFolder({root:workspace,config:join(process.env.LOCALAPPDATA,'Muse Video','workspace.json'),pick:async()=>process.argv[1]})
    await manager.move((await manager.choose()).token)
  `,parent],{cwd:app})
  const relocated=join(parent,'Muse Emotion')
  const moved=join(relocated,'成品','其他','剪辑实测.gif')
  assert.ok(readFileSync(moved).equals(readFileSync(gif)))
  assert.deepEqual(deskCmd('accounts').accounts,['工作台演示'])
  assert.ok(agent('context').projects.some(p=>p.title==='剪辑实测'))
  await server(async url=>{
    const info=await (await fetch(url+'/api/workspace')).json()
    assert.equal(info.path,relocated)
    assert.ok(!info.readonly)
  })
  run(join(app,'Muse Emotion.exe'),['--smoke'])
  await new Promise(resolve=>setTimeout(resolve,2000))
  console.log('Relocated workspace, WebView restart and account directory verified')
  run(setup,['--uninstall','--isolated',app])
  assert.ok(existsSync(moved))
  assert.ok(!existsSync(app),'Program files remain after uninstall')
  assert.ok(existsSync(gif)&&existsSync(join(user,'Accounts','fleet.db')))
  assert.ok(existsSync(edited))
  console.log('Isolated uninstall preserved user data')
  writeFileSync(join(evidence,'verified.json'),JSON.stringify({edition,version:appVersion,digest,completed:new Date().toISOString()},null,2))
} catch(e) {
  for(const file of readdirSync(base).filter(x=>x.endsWith('.log')))
    copyFileSync(join(base,file),join(evidence,file))
  const fail=join(user,'Desktop','smoke-error.txt')
  if(existsSync(fail))console.error(readFileSync(fail,'utf8'))
  throw e
}
