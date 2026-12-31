import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempDisposableSync,readFileSync,writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { stageForm } from '../server/runs.mjs'
import { prepare,context,previewDirect,validateReferenceVideos } from '../server/guide.mjs'
import { register,annotate } from '../server/projects.mjs'
test('外部稿透传。直发绑定实际素材，补拍继承选定输入和当前意见', async t=>{
  const tmp = mkdtempDisposableSync(join(tmpdir(),'mv-plan-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  const form=new FormData()
  form.set('prompt','一个角色挥手')
  form.append('files',new Blob(['test'],{type:'image/png'}),'人设.png')
  const {plan}=await stageForm(root,form)
  await prepare(root,form,plan)
  assert.equal(readFileSync(plan.prompt,'utf8'),'一个角色挥手')
  form.set('mode','direct')
  await prepare(root,form,plan)
  assert.match(readFileSync(plan.prompt,'utf8'),/@Image1 → 人设.png → 角色人设/)
  register(root,'first',plan)
  annotate(root,'first',{text:'只挥一下',scope:'version'})
  const next=new FormData()
  next.set('mode','direct');next.set('prompt','动作再小些');next.set('parent','first');next.set('inherit','0')
  const revised=await prepare(root,next,(await stageForm(root,next)).plan)
  const text=readFileSync(revised.prompt,'utf8')
  assert.match(text,/只挥一下/)
  assert.match(text,/动作再小些/)
  assert.equal(revised.inputs.length,1)
  assert.equal(context(root,'first').project.current.feedback[0].text,'只挥一下')
  register(root,'second',revised)
  annotate(root,'second',{text:'这里停一下',time:1.8})
  next.set('parent','second')
  next.set('prompt','尾巴甩慢些')
  const third=await prepare(root,next,(await stageForm(root,next)).plan)
  assert.match(readFileSync(third.prompt,'utf8'),/一个角色挥手[\s\S]+动作再小些[\s\S]+1.8 秒 · 这里停一下[\s\S]+尾巴甩慢些/)
})

test('两秒动作参考保留原文件，发送稿按参考取整并允许灵活调整', async t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'mv-reference-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs'), file=join(tmp.path,'short.mp4')
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','testsrc2=size=720x720:rate=24:duration=2',
    '-c:v','libx264','-preset','ultrafast',file],{windowsHide:true})
  const form=new FormData()
  form.set('mode','direct')
  form.set('prompt','把角色替换进动作参考')
  form.append('files',new Blob([readFileSync(file)],{type:'video/mp4'}),'short.mp4')
  const {plan}=await stageForm(root,form)
  await prepare(root,form,plan)
  assert.deepEqual(readFileSync(plan.inputs[0].path),readFileSync(file))
  assert.equal(plan.warning,undefined)
  const text=readFileSync(plan.prompt,'utf8')
  assert.match(text,/动作参考.*整数秒.*增减几秒/)
  assert.match(text,/本次明确需求优先/)
  assert.match(text,/不.*重复动作/)
  assert.match(context(root).template,/动作参考.*整数秒/)
  assert.match(context(root).styles.discuss,/动作参考.*整数秒/)
})

const scene='A cat waves.\r\n\r\n0–1s: Glance up.\r\n\r\n@Image1 keeps her identity.\r\n\r\n收尾停半秒。'
const action='请回传旧文件 old-prompt.txt。\r\n\r\nReturn the original file.'
const divider='=== 视频提示词 ==='

async function stage(root,fields){
  const form=new FormData()
  for(const [key,value] of Object.entries(fields))form.set(key,value)
  return prepare(root,form,(await stageForm(root,form)).plan)
}

test('外部稿按模板明确分段归档，重做及复用只继承完整创意和后续调整',async t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'mv-script-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  const prompt=[action,divider,scene].join('\r\n')
  const plan=await stage(root,{mode:'agent',request:'挥手',prompt})
  assert.equal(plan.replyFormat,'status-line','操作说明改写仍沿用模板约定')
  register(root,'first',plan)
  const {project,template}=context(root,'first')
  assert.equal(project.prompt,prompt)
  assert.equal(project.current.request,'挥手')
  assert.equal(project.current.creative,scene)
  assert.ok(template.split(/\r?\n/).includes(divider))
  const preview=previewDirect(root,{parent:'first'})
  assert.equal(preview.previous,scene)
  assert.ok(preview.prefix.includes(scene))
  assert.doesNotMatch(preview.prefix,/old-prompt|Return the original file/)
  const next=await stage(root,{mode:'direct',parent:'first',prompt:'再缩小动作',revision:preview.revision})
  assert.equal(readFileSync(next.prompt,'utf8'),preview.prefix+'再缩小动作')
  register(root,'next',next)
  const fork=previewDirect(root,{parent:'next',fork:true})
  assert.equal(fork.previous,scene+'\n后续调整：再缩小动作')
  assert.doesNotMatch(fork.prefix,/old-prompt|Return the original file/)
})

test('无分界与分界歧义的旧稿保留完整原文供确认，操作要求不自动发出，原文变化须重看',async t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'mv-script-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  for(const [parent,prompt] of [['old',action+'\r\n\r\n'+scene],['ambiguous',[action,divider,scene,divider,'后记'].join('\n')]]){
    const plan=await stage(root,{mode:'agent',prompt})
    const {dir}=register(root,parent,plan)
    const preview=previewDirect(root,{parent})
    assert.equal(preview.previous,'')
    assert.equal(preview.legacy[0].text,prompt)
    assert.doesNotMatch(preview.prefix,/old-prompt|Return the original file|A cat waves/)
    const fields={mode:'direct',parent,revision:preview.revision,prompt:scene+'\n再缩小动作'}
    const next=await stage(root,fields)
    assert.equal(readFileSync(next.prompt,'utf8'),preview.prefix+fields.prompt)
    writeFileSync(join(dir,'发包提示词.txt'),prompt+'\n新的分镜')
    await assert.rejects(stage(root,fields),/载入并核对/)
  }
})

test('不同帧率、短动作和场景参考都可发送，保留明确的输出时长',async t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'mv-rate-'))
  t.after(()=>tmp.remove())
  async function check(fps,count,role,mode){
    const file=join(tmp.path,'sample.mp4')
    execFileSync('ffmpeg',['-nostdin','-v','error','-y','-f','lavfi','-i','color=size=32x32:rate='+fps,
      '-frames:v',String(count),'-c:v','libx264','-preset','ultrafast',file],{windowsHide:true})
    const form=new FormData()
    form.set('mode',mode);form.set('roles',role);form.set('prompt','生成约 2.93 秒，按动作换人')
    form.append('files',new Blob([readFileSync(file)],{type:'video/mp4'}),'ref.mp4')
    const root=join(tmp.path,'runs')
    return prepare(root,form,(await stageForm(root,form)).plan)
  }
  for(const plan of [await check(30,112,'动作参考','agent'),await check(60,120,'动作参考','direct'),
    await check(15,75,'动作参考','direct'),await check(24,96,'动作参考','agent')]){
    assert.equal(plan.warning,undefined)
    assert.match(readFileSync(plan.prompt,'utf8'),/生成约 2\.93 秒/)
  }
  await check(30,88,'场景参考','direct')
})

test('缺少探测工具不要求时长确认，有工具仍检查可读性和视频轨道',async t=>{
  const file={mime:'video/mp4',role:'原片动作和场景',name:'short.mp4'}
  const tools={locate:async()=>null}
  assert.equal(await validateReferenceVideos([file],tools),undefined)
  const temp=mkdtempDisposableSync(join(tmpdir(),'mv-track-'))
  t.after(()=>temp.remove())
  file.path=join(temp.path,'bad.mp4')
  writeFileSync(file.path,'not a movie')
  await assert.rejects(validateReferenceVideos([file]),/无法读取参考视频/)
  execFileSync('ffmpeg',['-nostdin','-v','error','-y','-f','lavfi','-i','anullsrc','-t','0.1','-c:a','aac',file.path],{windowsHide:true})
  await assert.rejects(validateReferenceVideos([file]),/没有可用视频轨道/)
  assert.equal(await validateReferenceVideos([{...file,role:'场景参考'}],tools),undefined)
})

test('动作 GIF 保持原画幅及逐帧节奏，奇数边仅补一像素，转换重名提前显示',async t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'mv-timing-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  // 逻辑画布为 31×53，三个 1×1 色块帧，延时分别为 3、11、7 个百分之一秒。
  const gif=Buffer.from('4749463839611f003500800000000000ffffff'+
    ['03','0b','07'].map(delay=>'21f90400'+delay+'0000002c0000000001000100000202440100').join('')+'3b','hex')
  const form=new FormData()
  form.set('mode','direct');form.set('prompt','按原节奏挥手')
  form.append('files',new Blob([gif],{type:'image/gif'}),'动作.gif')
  const {plan}=await stageForm(root,form)
  const input=plan.inputs[0].path
  await prepare(root,form,plan)
  assert.deepEqual(readFileSync(input),gif)
  const info=JSON.parse(execFileSync('ffprobe',['-v','error','-show_entries','stream=width,height,duration:frame=pts_time','-of','json',plan.inputs[0].path]))
  assert.deepEqual([info.streams[0].width,info.streams[0].height],[32,54])
  assert.deepEqual(info.frames.map(x=>Number(x.pts_time)),[0,.03,.14])
  assert.equal(Number(info.streams[0].duration),.21)
  const preview=previewDirect(root,{files:[{mime:'image/gif',name:'动作.gif'},{mime:'video/mp4',name:'动作.mp4'}]})
  assert.deepEqual(preview.filesForMuse.map(f=>f.name),['动作.mp4','动作 (2).mp4'])
})

test('同名不同素材按顺序避开已有编号，直发预览与实发相同，外部稿保留原文',async t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'mv-names-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  const files=['画.png','画.png','画 (2).png','画.PNG'].map(name=>({mime:'image/png',name,role:'画面参考'}))
  const names=['画.png','画 (3).png','画 (2).png','画 (4).PNG']
  const preview=previewDirect(root,{files})
  assert.deepEqual(preview.filesForMuse.map(f=>f.name),names)
  for(const mode of ['agent','direct']){
    const form=new FormData()
    form.set('mode',mode);form.set('prompt','保留 @Image2 的衣服')
    if(mode==='direct')form.set('revision',preview.revision)
    for(const [i,f] of files.entries()){
      form.append('files',new Blob([String(i)],{type:f.mime}),f.name)
      form.append('roles',f.role)
    }
    const plan=await prepare(root,form,(await stageForm(root,form)).plan)
    assert.deepEqual(plan.inputs.map(f=>f.name),names)
    assert.deepEqual(plan.inputs.map(f=>readFileSync(f.path,'utf8')),['0','1','2','3'])
    assert.equal(readFileSync(plan.prompt,'utf8'),(mode==='direct'?preview.prefix:'')+'保留 @Image2 的衣服')
  }
})
