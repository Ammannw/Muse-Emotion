import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempDisposableSync,readFileSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { stageForm } from '../server/runs.mjs'
import { prepare,context,previewDirect } from '../server/guide.mjs'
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
