import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempDisposableSync, writeFileSync, readFileSync, mkdirSync, renameSync, existsSync } from 'node:fs'
import { register, catalog, detail, annotate, saveProject } from '../server/projects.mjs'
import { serve } from '../server/http.mjs'
import { adopt, exportFile } from '../server/media.mjs'
import { review } from '../server/frames.mjs'
import { legacyGroups } from '../server/legacy.mjs'
import { pickVersion } from '../web/collection/library.js'
import { progress } from '../server/runs.mjs'
import { diagnostics } from '../server/import.mjs'
import { execFileSync } from 'node:child_process'

test('独立 inspect 进程能识别仍在跟踪的制作进程，退出后显示已暂停', t => {
  const tmp=mkdtempDisposableSync(join(tmpdir(),'watch-state-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs'), dir=join(root,'active')
  mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'receipt.json'),JSON.stringify({marker:'MV-fixture',sessionId:'sample',baseline:0}))
  progress(dir,'received','generate')
  const child=code=>execFileSync(process.execPath,['--input-type=module','-e',code,root],
    {encoding:'utf8',windowsHide:true}).trim()
  assert.equal(child("import {detail} from './server/projects.mjs'; console.log(detail(process.argv[1],'active').version.status)"),'received')
  child("import {progress} from './server/runs.mjs';progress(process.argv[1]+'/active','no_video','generate')")
  assert.equal(detail(root,'active').version.status,'paused')
})

test('一个作品两条版本，快照与批注保留来源，改名后仍能定位', t => {
  const tmp = mkdtempDisposableSync(join(tmpdir(),'archives-'))
  t.after(()=>tmp.remove())
  const root = join(tmp.path,'runs')
  const prompt = join(tmp.path,'text')
  writeFileSync(prompt,'第一版')
  const plan = { title:'抬头', prompt, inputs:[{ name:'原图.png',mime:'image/png',path:prompt }] }
  const {dir} = register(root,'demo',plan)
  assert.throws(()=>register(root,'oops',{...plan,parent:'demo',inputs:[...plan.inputs,{path:join(root,'missing')}]}),/素材/)
  writeFileSync(prompt,'下一版')
  annotate(root,'demo',{text:'动作再小些', time:0})
  register(root,'demo2',{...plan,parent:'demo'})
  annotate(root,'demo2',{kind:'rename',title:'抬起头来'})
  assert.equal(catalog(root).length,1)
  assert.equal(detail(root,'demo').version.feedback[0].time,0)
  assert.equal(detail(root,'demo').prompt,'第一版')
  assert.equal(readFileSync(join(dir,'素材','1-原图.png'),'utf8'),'第一版')
  assert.equal(detail(root,'demo2').project.title,'抬起头来')
  assert.equal(detail(root,'demo2').version.number,'V02')
  assert.throws(()=>register(root,'demo',plan),/已使用/)
  register(root,'fork',{...plan,parent:'demo',fork:true})
  assert.equal(catalog(root).length,2)
})

test('归档收起整个作品，改名、恢复与补拍保留原版本', t => {
  const tmp=mkdtempDisposableSync(join(tmpdir(),'collection-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  const plan={title:'树下',request:'别动镜头'}
  const {dir}=register(root,'one',plan)
  register(root,'two',{...plan,parent:'one'})
  annotate(root,'one',{text:'慢一点'})
  const versions=catalog(root)[0].versions
  const archive=archived=>annotate(root,'one',{kind:'archive',archived})
  assert.throws(()=>archive('false'),/归档/)
  archive(true)
  const at=detail(root,'two').project.archivedAt
  assert.ok(Date.parse(at))
  archive(true)
  annotate(root,'two',{kind:'rename',title:'树影'})
  assert.equal(detail(root,'two').project.archivedAt,at)
  assert.match(readFileSync(join(dir,'..','作品档案.md'),'utf8'),/已归档/)
  archive(false)
  const project=catalog(root)[0]
  assert.equal(project.archivedAt,undefined)
  assert.deepEqual(project.versions,versions)
  assert.equal(project.title,'树影')
  assert.doesNotMatch(readFileSync(join(dir,'..','作品档案.md'),'utf8'),/已归档/)
  archive(true)
  register(root,'fork',{...plan,parent:'one',fork:true})
  assert.ok(detail(root,'two').project.archivedAt)
  assert.equal(detail(root,'fork').project.archivedAt,undefined)
  register(root,'three',{...plan,parent:'two'})
  assert.equal(detail(root,'one').project.archivedAt,undefined)
  assert.equal(detail(root,'three').version.number,'V03')
})

// 有旧档案时固定核对真实映射。公开源码使用空映射，临时注入同结构的双版本样例。
function legacyPair(t) {
  if (legacyGroups.length) {
    const {id,entries:[first,second]}=legacyGroups[0]
    return {id,first:first.name,second:second.name,gif:second.exports[0]}
  }
  const pair={id:'fixture-project',first:'fixture-one',second:'fixture-two',gif:'成品/示例/测试.gif'}
  const group={id:pair.id,title:'示例',entries:[{name:pair.first},{name:pair.second,exports:[pair.gif]}]}
  legacyGroups.push(group)
  t.after(()=>assert.equal(legacyGroups.pop(),group))
  return pair
}

test('旧回执归档只写作品索引，保留原片、回执与原有分组', t=>{
  const {id,first,second}=legacyPair(t)
  const tmp=mkdtempDisposableSync(join(tmpdir(),'legacy-collection-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  const receipt=JSON.stringify({marker:'MV',sessionId:'sample',baseline:0})
  for (const name of [first,second,'legacy-independent']) {
    const path=join(root,name)
    mkdirSync(path,{recursive:true})
    writeFileSync(join(path,'receipt.json'),receipt)
    writeFileSync(join(path,'original.mp4'),name)
  }
  for (const name of [first,'legacy-independent']) {
    annotate(root,name,{kind:'archive',archived:true})
    assert.ok(detail(root,name).project.archivedAt)
    assert.equal(readFileSync(join(root,name,'receipt.json'),'utf8'),receipt)
    assert.equal(readFileSync(join(root,name,'original.mp4'),'utf8'),name)
  }
  assert.equal(catalog(root).length,2)
  assert.equal(detail(root,first).project.id,id)
  assert.equal(detail(root,first).project.id,detail(root,second).project.id)
  annotate(root,second,{kind:'archive',archived:false})
  assert.equal(detail(root,first).project.archivedAt,undefined)
})

test('旧成品目录只证明有导出，手动选用后取消不影响旧原片和导出',t=>{
  const {first,second,gif}=legacyPair(t)
  const tmp=mkdtempDisposableSync(join(tmpdir(),'legacy-selection-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  for(const name of [first,second]) {
    const run=join(root,name)
    mkdirSync(run,{recursive:true})
    writeFileSync(join(run,'receipt.json'),JSON.stringify({marker:'MV',sessionId:'sample',baseline:0}))
    writeFileSync(join(run,'original.mp4'),name)
  }
  const file=join(tmp.path,gif)
  mkdirSync(join(file,'..'),{recursive:true})
  writeFileSync(file,'GIF89a')
  const select=filter=>pickVersion(catalog(root)[0],filter)?.name
  assert.equal(select('finished'),undefined)
  assert.equal(select('video'),second)
  const chosen=adopt(root,second,1)
  assert.equal(select('finished'),second)
  assert.equal(select('video'),undefined)
  assert.throws(()=>annotate(root,first,{kind:'unadopt',index:1}),/成品/)
  assert.throws(()=>annotate(root,second,{kind:'unadopt',index:2}),/成品/)
  assert.equal(select('finished'),second)
  annotate(root,second,{kind:'unadopt',index:1})
  assert.equal(select('finished'),undefined)
  assert.equal(select('video'),second)
  assert.equal(exportFile(root,second,1),file)
  assert.equal(readFileSync(join(tmp.path,chosen.path),'utf8'),'GIF89a')
  assert.equal(readFileSync(join(root,second,'original.mp4'),'utf8'),second)
})

test('零字节的本地导入不计为已生成',t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'empty-import-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  register(root,'empty',{title:'空文件',mode:'import'})
  mkdirSync(join(root,'empty'),{recursive:true})
  writeFileSync(join(root,'empty','original.mp4'),'')
  assert.equal(detail(root,'empty').version.hasVideo,false)
  assert.equal(pickVersion(catalog(root)[0],'pending').name,'empty')
})

test('仅经确认的同一次归档可删除，整件作品中任何一版仍在跟踪都不能删除',t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'delete-work-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  register(root,'first',{title:'夜景'})
  register(root,'second',{parent:'first'})
  const request={kind:'delete',confirmed:true}
  assert.throws(()=>annotate(root,'first',request),/归档/)
  annotate(root,'first',{kind:'archive',archived:true})
  const {project}=detail(root,'first')
  assert.throws(()=>annotate(root,'first',{...request,archivedAt:'old'}),/归档/)
  request.archivedAt=project.archivedAt
  assert.throws(()=>annotate(root,'first',{...request,confirmed:false}),/确认/)
  assert.throws(()=>annotate(root,'first',request,'second'),/跟踪/)
  const dir=join(root,'second')
  mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'receipt.json'),JSON.stringify({marker:'MV',sessionId:'sample',baseline:0}))
  progress(dir,'received','generate')
  assert.throws(()=>annotate(root,'first',request),/跟踪/)
  progress(dir,'paused','generate')
  const {folder}=annotate(root,'first',request)
  assert.equal(folder,'projects/回收站/'+project.id)
  assert.deepEqual(catalog(root),[])
  assert.throws(()=>register(root,'first',{title:'同名'}),/已使用/)
  assert.ok(existsSync(join(dir,'receipt.json')))
  renameSync(join(tmp.path,folder),join(tmp.path,'projects',project.id))
  assert.equal(detail(root,'second').project.versions.length,2)
  assert.equal(detail(root,'first').project.archivedAt,project.archivedAt)
})

test('删除旧作品不会被原回执重建，其他作品、旧版素材、定稿和原片仍可使用',t=>{
  const {first,second,gif}=legacyPair(t)
  const tmp=mkdtempDisposableSync(join(tmpdir(),'delete-legacy-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  for(const name of [first,second,'different']){
    const dir=join(root,name)
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'receipt.json'),JSON.stringify({marker:'MV',sessionId:'sample',baseline:0}))
    writeFileSync(join(dir,'original.mp4'),name)
  }
  const file=join(tmp.path,gif)
  mkdirSync(join(file,'..'),{recursive:true})
  writeFileSync(file,'GIF89a')
  const chosen=adopt(root,second,1)
  annotate(root,first,{kind:'archive',archived:true})
  const {archivedAt}=detail(root,second).project
  annotate(root,second,{kind:'delete',confirmed:true,archivedAt})
  assert.deepEqual(catalog(root).map(p=>p.versions[0].name),['different'])
  assert.equal(readFileSync(file,'utf8'),'GIF89a')
  assert.equal(readFileSync(join(tmp.path,chosen.path),'utf8'),'GIF89a')
  assert.equal(readFileSync(join(root,first,'original.mp4'),'utf8'),first)
  assert.throws(()=>detail(root,second),/不存在/)
})

test('逐帧审片期间保护同作品全部版本，结束后允许移入回收站',async t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'delete-review-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  const {dir}=register(root,'one',{title:'回眸',mode:'import'})
  register(root,'two',{parent:'one'})
  mkdirSync(join(root,'one'),{recursive:true})
  writeFileSync(join(root,'one','original.mp4'),'cached')
  mkdirSync(join(dir,'review'))
  writeFileSync(join(dir,'review','frames.csv'),'frame')
  annotate(root,'two',{kind:'archive',archived:true})
  const {archivedAt}=detail(root,'two').project
  const remove=()=>annotate(root,'two',{kind:'delete',confirmed:true,archivedAt})
  const task=review(root,'one')
  assert.throws(remove,/审片/)
  await task
  const {folder}=remove()
  assert.equal(readFileSync(join(tmp.path,folder,'V01','review','frames.csv'),'utf8'),'frame')
})

test('采用的导出移走后仍可从定稿副本展示和下载，动态路径不改写档案',t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'adopted-gif-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  const {project,version,dir}=register(root,'one',{title:'回眸'})
  const path='projects/'+project.id+'/V01/exports/demo.gif'
  mkdirSync(join(dir,'exports'))
  writeFileSync(join(tmp.path,path),'GIF89a')
  version.exports.push({path})
  saveProject(root,project)
  const chosen=adopt(root,'one',1)
  renameSync(join(tmp.path,path),join(tmp.path,'moved.gif'))
  assert.equal(detail(root,'one').version.exports[0].availablePath,chosen.path)
  assert.equal(exportFile(root,'one',1),join(tmp.path,chosen.path))
  annotate(root,'one',{text:'继续'})
  const raw=JSON.parse(readFileSync(join(dir,'..','project.json'),'utf8'))
  assert.equal(raw.versions[0].exports[0].path,path)
  assert.equal('availablePath' in raw.versions[0].exports[0],false)
  annotate(root,'one',{kind:'unadopt',index:1})
  assert.equal(detail(root,'one').project.adopted,undefined)
  assert.equal(exportFile(root,'one',1),join(tmp.path,chosen.path))
  assert.equal(pickVersion(catalog(root)[0],'finished'),undefined)
  assert.equal(adopt(root,'one',1).path,chosen.path)
  renameSync(join(tmp.path,chosen.path),join(tmp.path,'gone.gif'))
  assert.equal(detail(root,'one').version.exports[0].availablePath,null)
  assert.equal(pickVersion(catalog(root)[0],'finished'),undefined)
  assert.throws(()=>exportFile(root,'one',1),/原位置/)
})

function addReceipt(root,name) {
  const dir=join(root,name)
  mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'receipt.json'),JSON.stringify({marker:'MV',sessionId:'private-session',baseline:0,alias:'模拟账号'}))
}

test('损坏的作品只报告相对路径，保留好作品且不从旧回执重建或覆盖坏档', t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'bad-index-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  const {first,second}=legacyPair(t)
  register(root,'good',{title:'好作品'})
  const bad=register(root,'invalid',{title:'坏结构'})
  const broken=join(bad.dir,'..','project.json')
  bad.version.feedback=[null]
  writeFileSync(broken,JSON.stringify(bad.project))
  for(const name of [first,second,'loose','untouched','invalid'])addReceipt(root,name)
  const paths=['projects/'+bad.project.id+'/project.json']
  for(const name of [first,'loose']){
    annotate(root,name,{kind:'archive',archived:true})
    const {project}=detail(root,name)
    const file='projects/'+project.id+'/project.json'
    paths.push(file)
    writeFileSync(join(tmp.path,file),'{"private-title": "private-text"')
    assert.throws(()=>annotate(root,name,{kind:'rename',title:'误写'}),/不存在|无法读取/)
    assert.throws(()=>saveProject(root,project),/无法读取/)
    assert.match(readFileSync(join(tmp.path,file),'utf8'),/private-text/)
  }
  const warnings=[]
  const list=catalog(root,undefined,warnings)
  assert.deepEqual(list.map(p=>p.versions[0].name).sort(),['good','untouched'])
  assert.deepEqual(warnings.map(w=>w.path).sort(),paths.sort())
  assert.doesNotMatch(JSON.stringify(warnings),/private-|bad-index-/)
  annotate(root,'good',{text:'可以继续'})
  assert.equal(detail(root,'good').version.feedback[0].text,'可以继续')
})

test('普通作品的索引损坏时，多个版本的回执不再被另建作品，修好后仍归原作品',async t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'bad-regular-index-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  const {first}=legacyPair(t)
  const {project,dir}=register(root,'one',{title:'多版作品'})
  const next=register(root,'two',{parent:'one'})
  register(root,'good',{title:'好作品'})
  for(const name of ['one','two',first,'loose'])addReceipt(root,name)
  const file=join(dir,'..','project.json')
  const original=readFileSync(file)
  const app=await serve({root,open:()=>assert.fail('读取与归档作品不应连接账号')})
  t.after(()=>app.close())
  const list=async()=>(await fetch(app.url+'/api/projects?report=1')).json()
  const archive=name=>fetch(app.url+'/api/notes',{method:'POST',
    headers:{'X-Muse-Video':'1','Content-Type':'application/json'},
    body:JSON.stringify({name,kind:'archive',archived:true})})
  const names=data=>data.projects.flatMap(p=>p.versions.map(v=>v.name)).sort()
  assert.equal((await list()).projects.length,4)
  writeFileSync(file,'{"private-text"')
  const broken=await list()
  assert.deepEqual(names(broken),[first,'good','loose'].sort())
  assert.deepEqual(broken.warnings.map(w=>w.path),['projects/'+project.id+'/project.json'])
  assert.doesNotMatch(JSON.stringify(broken.warnings),/private-text/)
  for(const name of ['one','two']){
    const response=await archive(name)
    assert.equal(response.status,409)
    assert.match((await response.json()).error,/不存在|无法读取/)
    assert.throws(()=>register(root,name,{}),/已使用/)
  }
  // 旧版本目录没有任务标记时，保留已知作品和明确分组，暂缓归属不明的回执。
  const marker=join(next.dir,'task.json')
  renameSync(marker,join(tmp.path,'missing'))
  const old=await list()
  assert.deepEqual(names(old),[first,'good'].sort())
  assert.match(old.warnings[0].message,/归属不明/)
  assert.throws(()=>annotate(root,'two',{kind:'archive',archived:true}),/不存在|无法读取/)
  renameSync(join(tmp.path,'missing'),marker)
  assert.deepEqual(names(await list()),[first,'good','loose'].sort())
  writeFileSync(file,original)
  const repaired=await list()
  assert.deepEqual(repaired.warnings,[])
  assert.deepEqual(names(repaired),[first,'good','loose','one','two'].sort())
  assert.equal(detail(root,'two').project.id,project.id)
  assert.ok((await archive('two')).ok)
  assert.ok(detail(root,'one').project.archivedAt)
})

test('回收站单件索引损坏时仍隔离全部已删版本，保留散回执，修复移回即恢复', t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'bad-bin-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  register(root,'good',{title:'好作品'})
  register(root,'one',{title:'删除作品'})
  register(root,'two',{parent:'one'})
  for(const name of ['one','two','untouched'])addReceipt(root,name)
  annotate(root,'one',{kind:'archive',archived:true})
  const {project}=detail(root,'one')
  const {folder}=annotate(root,'two',{kind:'delete',confirmed:true,archivedAt:project.archivedAt})
  const file=join(tmp.path,folder,'project.json')
  const previous=readFileSync(file)
  writeFileSync(file,'private-error')
  const warnings=[]
  assert.deepEqual(catalog(root,undefined,warnings).map(p=>p.versions[0].name).sort(),['good','untouched'])
  assert.deepEqual(warnings.map(w=>w.path),[folder+'/project.json'])
  assert.doesNotMatch(JSON.stringify(warnings),/private-|bad-bin-/)
  assert.throws(()=>register(root,'two',{title:'复用'}),/已使用/)
  writeFileSync(file,JSON.stringify({...project,versions:project.versions.slice(0,1)}))
  const mismatch=[]
  assert.deepEqual(catalog(root,undefined,mismatch).map(p=>p.versions[0].name).sort(),['good','untouched'])
  assert.equal(mismatch[0].path,folder+'/project.json')
  writeFileSync(file,previous)
  renameSync(join(tmp.path,folder),join(tmp.path,'projects',project.id))
  assert.equal(detail(root,'two').project.id,project.id)
})

test('回收站目录本身不可读时，不把可能已删除的旧分组重建出来',t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'unreadable-bin-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  const {first}=legacyPair(t)
  register(root,'good',{title:'好作品'})
  addReceipt(root,first)
  writeFileSync(join(tmp.path,'projects','回收站'),'private-error')
  const warnings=[]
  assert.deepEqual(catalog(root,undefined,warnings).map(p=>p.versions[0].name),['good'])
  assert.equal(warnings[0].path,'projects/回收站')
})

test('旧回收站无可用索引时保留已登记作品及其他已知分组，暂缓归属不明的旧回执', t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'legacy-bin-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  const {first}=legacyPair(t)
  register(root,'good',{title:'好作品'})
  addReceipt(root,first)
  addReceipt(root,'unknown')
  const dir=join(tmp.path,'projects','回收站','unknown-project')
  mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'project.json'),'{')
  const warnings=[]
  assert.deepEqual(catalog(root,undefined,warnings).map(p=>p.versions[0].name).sort(),[first,'good'].sort())
  assert.equal(warnings[0].path,'projects/回收站/unknown-project/project.json')
  assert.match(warnings[0].message,/回执/)
  assert.throws(()=>register(root,'unknown',{}),/已使用/)
  register(root,'new',{title:'新作品'})
  assert.equal(detail(root,'new').project.title,'新作品')
})

test('诊断隔离坏行和打不开的文件，保留后续阶段与行号，不输出原文', t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'bad-log-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  addReceipt(root,'sample')
  writeFileSync(join(root,'sample','issues.jsonl'),[
    '{"stage":"connect"}','private-text','','{"stage":{}}','null','{"stage":"confirm"}','{"stage":"future"}'
  ].join('\r\n'))
  mkdirSync(join(root,'issues.jsonl'))
  const warnings=[]
  const result=diagnostics(root,warnings)
  assert.equal(result.length,1)
  assert.equal(result[0].connection,1)
  assert.equal(result[0].check,1)
  assert.equal(result[0].other,1)
  assert.deepEqual(warnings.map(w=>[w.path,w.line]),[
    ['runs/issues.jsonl',undefined],...([2,4,5].map(line=>['runs/sample/issues.jsonl',line]))
  ])
  assert.doesNotMatch(JSON.stringify({result,warnings}),/private-|bad-log-/)
})
