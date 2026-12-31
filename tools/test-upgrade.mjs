// 旧包仅作输入。全部安装、故障模拟和用户资料均在本次临时目录。
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {execFileSync,spawn,spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {setTimeout as delay} from 'node:timers/promises'
import {chmodSync,existsSync,mkdirSync,mkdtempDisposableSync,readFileSync,readdirSync,renameSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,relative,resolve} from 'node:path'

const version=JSON.parse(readFileSync(new URL('../package.json',import.meta.url))).version
const baseline='1.0.1'
const originalDigest='33156be33577a1bb2b6e63e7bf9cc97b2dfc7e9792080035b4c6ce6ae0771d93'
const installer=(v,edition='Setup')=>{
  const name='Muse-Emotion-'+v+'-'+edition+'-x64.exe'
  if(v===version)return resolve('release',name)
  const folder=process.env.MUSE_UPGRADE_DIR
  if(folder)return resolve(folder,name)
  const cached=resolve('desktop/build/upgrade-from',name)
  if(existsSync(cached))return cached
  const direct=resolve('release',name)
  if(existsSync(direct))return direct
  const archive=resolve('archive','release-snapshots')
  if(!existsSync(archive))return direct
  const matches=readdirSync(archive,{recursive:true}).filter(path=>basename(path)===name)
  if(matches.length>1)throw Error('找到多个旧包，请用 MUSE_UPGRADE_DIR 明确指定')
  return matches.length ? join(archive,matches[0]) : direct
}
const previous=process.env.MUSE_UPGRADE_FROM || baseline
const old=installer(previous,previous.startsWith('0.')?'Setup':'Standard'),next=installer(version,'Standard')
if(!existsSync(old))throw Error('缺少旧安装包 '+basename(old)+'。请按 docs/build-preview.md 准备，或设置 MUSE_UPGRADE_DIR')
if(previous===baseline && !process.env.MUSE_UPGRADE_DIR)
  assert.equal(createHash('sha256').update(readFileSync(old)).digest('hex'),originalDigest,'旧包与首次发布的 1.0.1 标准版不符')
assert.ok(old!==next && existsSync(next),'请先构建待验收的标准版安装包')
console.log('升级输入',basename(old),'->',basename(next))
using tmp=mkdtempDisposableSync(join(tmpdir(),'muse-upgrade-'))
const base=tmp.path, app=join(base,'测试 程序'), local=join(base,'Local'), user=join(local,'Muse Video')
const system=process.env.SystemRoot, os=join(system,'System32')
const env={SystemRoot:system,WINDIR:system,ComSpec:join(os,'cmd.exe'),PATH:os,
  USERPROFILE:base,LOCALAPPDATA:local,APPDATA:join(base,'Roaming'),TEMP:base,TMP:base,
  MUSE_VIDEO_ACCOUNTS:join(user,'Accounts'),MUSE_STUDIO_DIR:join(base,'absent')}
const options={env,cwd:base,windowsHide:true,encoding:'utf8',timeout:120000}
for(const path of [local,env.APPDATA])mkdirSync(path)

function check(result,expected) {
  if(result.error)throw result.error
  const log=join(base,'Muse-Video-Setup-'+result.pid+'.log')
  const reason=existsSync(log)?readFileSync(log,'utf8'):result.stderr
  assert.equal(result.status,expected?1:0,reason)
  if(expected)assert.match(reason,expected)
}
const staging=()=>readdirSync(base).filter(n=>n.startsWith('.muse-'))
function run(setup,target=app,expected,remove=false) {
  check(spawnSync(setup,[...(remove?['--uninstall']:[]),'--isolated',target],options),expected)
  assert.deepEqual(staging(),[],'安装临时或备份目录未清理')
}
async function upgrade() {
  const child=spawn(next,['--isolated',app],options)
  const exited=once(child,'exit')
  try{
    while(!staging().length && child.exitCode===null && child.signalCode===null)await delay(30)
    assert.ok(staging().length,'没有观察到升级暂存目录')
    check(spawnSync(next,['--isolated',app],options),/安装程序正在运行/)
  }finally{
    const [status]=await exited
    check({pid:child.pid,status})
  }
  assert.deepEqual(staging(),[])
}

function fingerprint() {
  const digest=createHash('sha256')
  const files=readdirSync(app,{recursive:true,withFileTypes:true}).filter(f=>f.isFile())
    .map(f=>join(f.parentPath,f.name)).sort()
  for(const path of files)digest.update(path).update(readFileSync(path))
  return digest.digest('hex')
}
const installed=()=>JSON.parse(readFileSync(join(app,'package.json'))).version
const node=join(app,'runtime','node.exe')
async function whileOpen(exe,args,expected) {
  const child=spawn(exe,args,{...options,stdio:['pipe','pipe','inherit']})
  const exited=once(child,'exit')
  try {
    const [line]=await Promise.race([once(child.stdout,'data'),exited])
    assert.match(String(line),/ready/)
    run(next,app,expected)
  } finally {
    child.stdin.end()
    assert.equal((await exited)[0],0)
  }
}

const foreign=join(base,'其他程序')
mkdirSync(foreign)
writeFileSync(join(foreign,'installed.flag'),'')
writeFileSync(join(foreign,'other.txt'),'原件')
run(next,foreign,/不是可升级/)
assert.equal(readFileSync(join(foreign,'other.txt'),'utf8'),'原件')
run(old)
assert.equal(installed(),previous)
const alias=join(base,'链接')
symlinkSync(app,alias,'junction')
run(next,alias,/链接/)
const uninstaller=join(app,'Uninstall.ps1')
const original=readFileSync(uninstaller)
writeFileSync(uninstaller,Buffer.concat([original,Buffer.from('\r\n# changed')]))
run(next,app,/卸载记录/)
writeFileSync(uninstaller,original)
// 选用本轮实际随包分发的新增文件，旧包可能已经包含之前用来测试冲突的模块。
const collision=['server','web'].flatMap(folder=>readdirSync(resolve(folder),{recursive:true,withFileTypes:true})
  .filter(entry=>entry.isFile() && (folder==='server'?entry.name.endsWith('.mjs'):entry.name.endsWith('.js')))
  .map(entry=>join(app,relative(resolve(),join(entry.parentPath,entry.name)))))
  .find(file=>!existsSync(file))
if(!collision)throw Error('碰撞验证需要旧包中不存在的新文件，请检查旧包版本')
mkdirSync(dirname(collision),{recursive:true})
writeFileSync(collision,'用户已有文件',{flag:'wx'})
run(next,app,/已有内容同名/)
assert.equal(readFileSync(collision,'utf8'),'用户已有文件')
renameSync(collision,join(app,'server','用户原件.txt'))
const retained=new Map([
  [join(app,'server','用户原件.txt'),'用户已有文件'],
  [join(app,'说明.txt'),'私人文件'],
  [join(user,'Workspace','runs','sample','original.mp4'),'原片样本'],
  [join(user,'Workspace','projects','sample','project.json'),JSON.stringify({id:'sample',title:'示例',versions:[{name:'sample',mode:'import'}]})],
  [join(user,'Workspace','settings','creation.json'),'{"custom":[],"guidance":"保留指导"}'],
  [join(user,'Workspace','drafts','editor','index.json'),'{"active":null,"items":[]}']
])
for(const [file,content] of retained){
  mkdirSync(dirname(file),{recursive:true})
  writeFileSync(file,content)
}
function verifyRetained(){
  for(const [file,value] of retained)assert.equal(readFileSync(file,'utf8'),value,file)
}
function account(create=false){
  const result=spawnSync(node,['--disable-warning=ExperimentalWarning','--input-type=module','-e',[
    "import {openStudio} from './server/studio.mjs'",
    'const db=await openStudio()',
    'try {',
    create?"await db.fleet.create({name:'升级示例',tags:[],driver:'protocol'})":'',
    'console.log(JSON.stringify(db.accounts().map(a=>a.alias)))',
    '} finally {await db.close()}'
  ].join('\n')],{...options,cwd:app})
  assert.equal(result.status,0,result.stderr)
  assert.deepEqual(JSON.parse(result.stdout),['升级示例'])
}
function openWorkspace(){
  const result=spawnSync(node,[join(app,'tools/workbench.mjs'),'context'],options)
  assert.equal(result.status,0,result.stderr)
  const context=JSON.parse(result.stdout)
  assert.equal(context.projects[0].title,'示例')
  assert.equal(context.styles.guidance,'保留指导')
}
account(true)
const before=fingerprint()
await whileOpen(node,['-e','console.log("ready");process.stdin.resume()'],/运行|占用/)
assert.equal(fingerprint(),before)
console.log('拒绝其他产品、目录链接、旧卸载脚本改写、新增文件冲突及运行中的后台。')
env.LOCK_FILE=join(app,'web','index.html')
await whileOpen(join(os,'WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-Command',
  "$lock=[IO.File]::Open($env:LOCK_FILE,'Open','Read','Read'); try { [Console]::WriteLine('ready'); [Console]::ReadLine() } finally { $lock.Dispose() }"
],/已恢复原版本/)
assert.equal(fingerprint(),before,'回滚后的程序文件与升级前不一致')
verifyRetained()
openWorkspace()
account()
console.log('锁定旧版页面文件，交换中途失败后所有原文件逐字节一致。')
// 旧版托管文件可能带 Windows 只读标记。升级完成后仍应清掉自身的旧程序副本。
chmodSync(join(app,'web','index.html'),0o444)
await upgrade()
console.log('旧程序含只读资源，升级后临时目录与旧程序备份均已清理。')
assert.equal(installed(),version)
verifyRetained()
openWorkspace()
account()
if (['0.9.4','1.0.1','1.0.2'].includes(previous)){
  const custom=join(app,'runtime/media/user.txt')
  writeFileSync(custom,'手动存放的文件')
  retained.set(custom,'手动存放的文件')
  let source='Standard'
  for(const target of ['Lite','Full','Standard','Full','Lite','Standard']){
    run(installer(version,target))
    assert.equal(installed(),version)
    assert.equal(existsSync(join(app,'runtime/media/ffmpeg.exe')),target!=='Lite')
    assert.equal(existsSync(join(app,'runtime/media/licenses/GPLv3.txt')),target!=='Lite')
    const media=JSON.parse(execFileSync(node,[join(app,'tools/workbench.mjs'),'env'],options)).media
    assert.equal(media.ready,target!=='Lite')
    assert.ok(readFileSync(join(app,'Repair.exe')).equals(readFileSync(installer(version,target==='Lite'?'Lite':'Standard'))))
    verifyRetained()
    openWorkspace()
    account()
    console.log(source+' -> '+target+' 读取账号和作品，核对媒体状态、修复包及自有文件。')
    source=target
  }
}
const database=join(user,'Accounts','fleet.db')
const originalDb=readFileSync(database)
run(next,app,null,true)
assert.ok(!existsSync(node) && !existsSync(join(app,'installed.flag')) && !existsSync(uninstaller))
assert.ok(readFileSync(database).equals(originalDb),'卸载改写了隔离账号库')
verifyRetained()
console.log('旧版已原地升级到 '+version+'，新版读取原工作区，卸载保留未知文件、账号样本、作品、草稿和设置。')
