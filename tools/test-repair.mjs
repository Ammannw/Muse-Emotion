import {execFileSync,spawnSync} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempDisposableSync,readFileSync,renameSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import assert from 'node:assert/strict'
const {version}=JSON.parse(readFileSync('package.json'))
const setup=resolve('release','Muse-Emotion-'+version+'-Standard-x64.exe')
using temp=mkdtempDisposableSync(join(tmpdir(),'muse-repair-'))
const base=temp.path,app=join(base,'离线修复'),local=join(base,'Local')
const sys=process.env.SystemRoot,home=join(local,'Muse Video')
const options={cwd:base,windowsHide:true,timeout:120000,env:{LOCALAPPDATA:local,APPDATA:join(base,'Roaming'),
  TEMP:base,TMP:base,MUSE_VIDEO_PORT:'43719',USERPROFILE:base,PATH:join(sys,'System32'),SystemRoot:sys,
  WINDIR:sys,ComSpec:join(sys,'System32/cmd.exe'),HTTPS_PROXY:'http://127.0.0.1:1',HTTP_PROXY:'http://127.0.0.1:1'}}
mkdirSync(local)
const run=(file,args)=>execFileSync(file,args,options)
const smoke=()=>spawnSync(join(app,'Muse Emotion.exe'),['--smoke'],options)
const repair=join(app,'Repair.exe')
run(setup,['--isolated',app])
assert.deepEqual(readFileSync(repair),readFileSync(setup))
const preserved=['Workspace/projects/test/作品档案.md','Workspace/drafts/example.json','Workspace/settings/style.json','Accounts/test.txt']
for(const file of preserved){
  mkdirSync(dirname(join(home,file)),{recursive:true})
  writeFileSync(join(home,file),file)
}
const fixtures=['runtime/node.exe','runtime/python/python.exe','web/app.js','server/index.mjs','runtime/media/ffmpeg.exe']
const originals=fixtures.map(name=>readFileSync(join(app,name)))
renameSync(join(app,fixtures[0]),join(base,'missing-node.exe'))
for(const name of fixtures.slice(1))writeFileSync(join(app,name),'damaged')
const before=smoke()
assert.equal(before.status,1)
const failure=readFileSync(join(home,'Desktop/smoke-error.txt'),'utf8')
assert.match(failure,/程序文件缺失或损坏/)
console.log('启动前检出损坏',failure)
const repairResult=spawnSync(repair,['--isolated',app],options)
if(repairResult.status!==0)throw Error(readFileSync(join(base,'Muse-Video-Setup-'+repairResult.pid+'.log'),'utf8'))
fixtures.forEach((name,i)=>assert.ok(readFileSync(join(app,name)).equals(originals[i]),name))
for(const file of preserved)assert.equal(readFileSync(join(home,file),'utf8'),file)
assert.equal(smoke().status,0)
assert.ok(existsSync(join(home,'Desktop/smoke.png')))
// WebView2 子进程在最后一个窗口退出后仍会短暂占用独立用户目录。
await new Promise(resolve=>setTimeout(resolve,2000))
console.log('离线缓存恢复核心文件和媒体工具，账号、作品、草稿和设置样本保持原样，独立窗口重开成功')
