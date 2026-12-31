import test from 'node:test'
import assert from 'node:assert/strict'
import {join,dirname} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempDisposableSync,readFileSync,writeFileSync,renameSync,symlinkSync,readdirSync} from 'node:fs'
import {stageForm,progress,receipt} from '../server/runs.mjs'
import {register,locate,annotate} from '../server/projects.mjs'
import {prepare} from '../server/guide.mjs'
import {submit} from '../server/video.mjs'
import {retryPlan} from '../server/retry-plan.mjs'
import {sampleVideo} from './video-fixture.mjs'

async function fixture(t,mode='agent',withFiles=true) {
  const temp=mkdtempDisposableSync(join(tmpdir(),'muse-retry-'))
  t.after(()=>temp.remove())
  const root=join(temp.path,'runs')
  const form=new FormData()
  const direction='0–1 秒，听见铃声。\n@Image1 看一眼。'
  for (const [k,v] of Object.entries({name:'first',alias:'甲',title:'铃声',character:'团子',mode,
    prompt:mode==='direct'?direction:'只制作本轮。\n=== 视频提示词 ===\n'+direction}))form.set(k,v)
  if (withFiles) {
    const motion=join(temp.path,'motion.mp4')
    sampleVideo(motion)
    form.append('files',new File([readFileSync(motion)],'示例 动作.mp4',{type:'video/mp4'}))
    form.append('roles','保留场景与动作')
    form.append('files',new File(['sheet'],'造型.png',{type:'image/png'}))
    form.append('roles','替换角色')
  }
  const {name,plan}=await stageForm(root,form)
  plan.freeOnly=true
  await prepare(root,form,plan)
  const sent=[],files=[]
  const fleet={
    protocolSessions:async()=>({sessions:[]}),
    protocol:{ensureGroupSession:async()=> 'session-'+sent.length},
    protocolChatHistory:async(_,sessionId)=>({events:[],sessionId,maxSeq:0}),
    uploads:{async saveBuffer(name,mime,bytes){files.push([name,mime,bytes.toString()]);return {id:name}}},
    async sendProtocolChat(id,input){sent.push({id,...input});return {sent:true}}
  }
  async function issue(task,request,alias) {
    const copy={...request,alias}
    await submit(fleet,alias,join(root,task),copy,reserve=>register(root,task,copy,reserve))
    progress(join(root,task),'failed','generate')
  }
  await issue(name,plan,plan.alias)
  return {root,name,plan,issue,sent,files,...locate(root,name)}
}

for (const mode of ['agent','direct']) test(mode+' 换号只用本版归档稿和素材，创建新会话并保留任务链',async t=>{
  const {root,name,plan,run,dir,issue,sent,files}=await fixture(t,mode)
  const before=receipt(run)
  const expected=readFileSync(plan.prompt,'utf8')
  renameSync(join(run,'input'),join(run,'已移走'))
  writeFileSync(join(run,'submitted_prompt.txt'),'此文仅为远端回传内容')
  annotate(root,name,{kind:'rename',title:'新标题'})
  const next=await retryPlan(root,name)
  assert.deepEqual(readdirSync(root),[name])
  assert.notEqual(next.name,name)
  assert.equal(next.plan.parent,name)
  assert.equal(next.plan.mode,mode)
  assert.equal(next.plan.title,'新标题')
  assert.equal(next.plan.character,plan.character)
  assert.equal(next.plan.freeOnly,true)
  assert.equal(next.plan.replyFormat,before.replyFormat)
  assert.equal(next.plan.request,plan.request)
  assert.equal(next.plan.creative,plan.creative)
  assert.equal(next.plan.rule,plan.rule)
  for (const key of ['sessionId','marker','alias','accountKey','baseline','fork']) assert.ok(!(key in next.plan))
  assert.deepEqual(next.plan.inputs.map(f=>f.role),plan.inputs.map(f=>f.role))
  assert.equal(next.plan.prompt,join(dir,'发包提示词.txt'))
  assert.equal(readFileSync(next.plan.prompt,'utf8'),expected)
  await issue(next.name,next.plan,'乙')
  assert.equal(sent[1].id,'乙')
  assert.equal(sent[1].text.slice(sent[1].text.indexOf('\n')+1),expected)
  assert.deepEqual(files.slice(2),files.slice(0,2))
  const latest=locate(root,next.name)
  assert.equal(latest.version.number,'V02')
  assert.equal(latest.project.versions[0].name,name)
  assert.deepEqual(receipt(run),before)
  assert.notEqual(receipt(latest.run).marker,before.marker)
  assert.notEqual(receipt(latest.run).sessionId,before.sessionId)
  await assert.rejects(retryPlan(root,name),/更新版本/)
  const third=await retryPlan(root,next.name)
  assert.equal(third.plan.parent,next.name)
  assert.equal(third.plan.prompt,join(latest.dir,'发包提示词.txt'))
})

test('已明确耗尽仍能接续纯文字制作，已有原片和不确定状态阻止重复发包',async t=>{
  const {root,name,run}=await fixture(t,'agent',false)
  for (const status of ['unknown','paused','no_video','review','unconfirmed','received']) {
    progress(run,status,'generate')
    await assert.rejects(retryPlan(root,name),/核对/)
  }
  progress(run,'exhausted','generate')
  assert.deepEqual((await retryPlan(root,name)).plan.inputs,[])
  writeFileSync(join(run,'original.mp4'),'late')
  await assert.rejects(retryPlan(root,name),/原片/)
})

test('缺失或越界的归档稿和素材均在提交前失败，不借用原始文件或其他版本',async t=>{
  const {root,name,dir,run}=await fixture(t)
  const projectFile=join(dirname(dir),'project.json')
  const data=JSON.parse(readFileSync(projectFile))
  const prompt=join(dir,'发包提示词.txt')
  renameSync(prompt,prompt+'.missing')
  await assert.rejects(retryPlan(root,name),/发送稿/)
  renameSync(prompt+'.missing',prompt)
  const input=data.versions[0].inputs[0]
  const original=input.path
  input.path='runs/first/receipt.json'
  writeFileSync(projectFile,JSON.stringify(data))
  await assert.rejects(retryPlan(root,name),/范围|素材/)
  input.path=original
  writeFileSync(projectFile,JSON.stringify(data))
  const folder=join(dir,'素材')
  renameSync(folder,folder+'.missing')
  await assert.rejects(retryPlan(root,name),/素材/)
  symlinkSync(folder+'.missing',folder,'junction')
  await assert.rejects(retryPlan(root,name),/范围|素材/)
  assert.deepEqual(readdirSync(root),[name])
  assert.ok(receipt(run).marker)
})

test('清单和回执的附件顺序、名称或大小改变后停止，不会把不同素材交给其他账号',async t=>{
  const {root,name,dir,run}=await fixture(t)
  const file=join(run,'receipt.json')
  const original=receipt(run)
  const swapped=structuredClone(original)
  swapped.inputs.reverse()
  writeFileSync(file,JSON.stringify(swapped))
  await assert.rejects(retryPlan(root,name),/素材/)
  writeFileSync(file,JSON.stringify(original))
  writeFileSync(join(dir,'素材','1-示例 动作.mp4'),'changed!')
  await assert.rejects(retryPlan(root,name),/素材/)
})
