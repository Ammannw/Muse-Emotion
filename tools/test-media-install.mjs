// 用实际安装包和独立 Windows 数据目录验证断网及首次使用。--online 才访问 Gyan。
import {mkdtempDisposableSync,existsSync,readFileSync,readdirSync,mkdirSync,statSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {createServer} from 'node:net'
import assert from 'node:assert/strict'
import {chromium} from 'playwright-core'

using temp=mkdtempDisposableSync(join(tmpdir(),'muse-demand-'))
const base=temp.path,app=join(base,'应用'),local=join(base,'Local')
const user=join(local,'Muse Video'),work=join(user,'Workspace')
const {version}=JSON.parse(readFileSync('package.json'))
const setup=resolve('release','Muse-Emotion-'+version+'-Lite-x64.exe')
const show=resolve('runs/ui-review/environment-'+version)
mkdirSync(show,{recursive:true});mkdirSync(local)
const sys=process.env.SystemRoot,node=join(app,'runtime/node.exe')
const env={SystemRoot:sys,WINDIR:sys,LOCALAPPDATA:local,USERPROFILE:base,APPDATA:join(base,'Roaming'),
  ComSpec:join(sys,'System32/cmd.exe'),PATH:join(sys,'System32'),TEMP:base,TMP:base,
  HTTPS_PROXY:'http://127.0.0.1:1',HTTP_PROXY:'http://127.0.0.1:1',NO_PROXY:'localhost,127.0.0.1'}
const opts={env,cwd:base,windowsHide:true,encoding:'utf8',timeout:120000}
const cli=(...args)=>JSON.parse(execFileSync(node,['--disable-warning=ExperimentalWarning',join(app,'tools/workbench.mjs'),...args],opts))
execFileSync(setup,['--isolated',app],opts)
assert.equal(cli('env').media.ready,false)
assert.ok(!existsSync(join(app,'runtime/ffmpeg.exe')))
const demo=join(base,'测试素材.mp4')
execFileSync(resolve('runtime/ffmpeg.exe'),['-v','error','-f','lavfi','-i','testsrc2=size=320x240:rate=12:duration=1','-c:v','libx264',demo],opts)
const browser=await chromium.launch({channel:'msedge',headless:true})
async function use(online){
  const portTest=createServer().listen(0,'127.0.0.1')
  await once(portTest,'listening')
  const port=portTest.address().port
  portTest.close()
  const runtime={...env,MUSE_VIDEO_PORT:String(port)}
  if(online)for(const key of ['HTTP_PROXY','HTTPS_PROXY','NO_PROXY']){
    if(process.env[key])runtime[key]=process.env[key]
    else delete runtime[key]
  }
  const args=['--disable-warning=ExperimentalWarning',join(app,'server/index.mjs'),'--desktop']
  const service=spawn(node,args,{cwd:base,env:runtime,windowsHide:true,stdio:['pipe','pipe','inherit']})
  const exited=once(service,'exit'),lines=createInterface({input:service.stdout})
  const page=await browser.newPage({viewport:{width:1160,height:816}})
  if(!online)await page.addInitScript(()=>{
    // 浏览器中只模拟 WebView2 消息出口。实际修复和窗口启动由 test-repair 覆盖。
    window.repairMessages=[]
    window.chrome.webview=new EventTarget()
    window.chrome.webview.postMessage=m=>window.repairMessages.push(m)
  })
  const shot=key=>page.screenshot({path:join(show,key+'.png'),animations:'disabled'})
  const errors=[]
  page.on('pageerror',e=>errors.push(e.message))
  page.setDefaultTimeout(12000)
  try{
    const [line]=await Promise.race([once(lines,'line'),exited])
    const url='http://127.0.0.1:'+port
    assert.ok(String(line).includes(url))
    await page.goto(url)
    await page.locator('#settings').click()
    await page.locator('[data-setting=about]').click()
    await page.locator('#env-media').filter({hasText:'未配置'}).waitFor()
    if(!online)assert.ok(!existsSync(join(user,'Media')))
    else assert.deepEqual(readdirSync(join(user,'Media')),[],'上次下载失败后残留临时文件')
    if(!online){
      await shot('repair-bridge')
      await page.locator('#env-repair').click()
      assert.deepEqual(await page.evaluate(()=>window.repairMessages),[{action:'repair'}])
    }else await shot('clean')
    await page.locator('#tasks').click()
    await page.locator('#local').setInputFiles(demo)
    const dialog=page.locator('.media-setup')
    await dialog.waitFor()
    await shot('first-use')
    await dialog.getByText('下载并继续').click()
    if(!online){
      await dialog.getByText(/无法下载/).waitFor()
      await shot('offline')
      assert.equal(cli('env').media.ready,false)
      await dialog.getByText('取消').click()
      await page.locator('#home').click()
      await page.locator('#composer textarea').first().fill('离线草稿')
      console.log('离线安装、启动、缺件、下载失败、取消与继续写稿通过')
    }else{
      const timer=setInterval(()=>{
        const dir=join(user,'Media')
        const tmp=readdirSync(dir).find(n=>n.startsWith('.install-'))
        if(tmp)console.log('received',statSync(join(dir,tmp,'media.7z'),{throwIfNoEntry:false})?.size??0)
      },30000)
      try {
        await page.locator('.cut-preview:enabled').or(dialog.getByText('重试下载')).first().waitFor({timeout:900000})
        if(await dialog.isVisible())throw Error(await dialog.innerText())
      } finally {clearInterval(timer)}
      await shot('resumed')
      const task=await page.locator('.versions').inputValue()
      assert.equal(cli('env').media.kind,'download')
      assert.ok(cli('review',task).pages.length)
      const result=cli('export',task)
      assert.equal(result.frames,12)
      assert.ok(existsSync(join(work,result.path)))
      console.log('真实下载、自动继续导入、逐帧与导出通过',result.duration,result.frames)
    }
    assert.deepEqual(errors,[])
  }catch(error){await shot('error');throw error}
  finally{await page.close();service.stdin.end();assert.equal((await exited)[0],0)}
}
try{
  await use(false)
  if(process.argv.includes('--online')){
    await use(true)
    assert.equal(cli('env').media.kind,'download')
    console.log('下载后离线重新启动，继续使用缓存')
  }else{
    const auto=JSON.parse(execFileSync(node,['--disable-warning=ExperimentalWarning',join(app,'tools/workbench.mjs'),'env'],
      {...opts,env:{...env,PATH:resolve('runtime')+';'+env.PATH}}))
    assert.equal(auto.media.kind,'system')
    console.log('离线从 PATH 自动发现本机配对工具')
  }
}finally{await browser.close()}
