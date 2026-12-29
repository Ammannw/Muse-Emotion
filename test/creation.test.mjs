import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readFileSync, writeFileSync, mkdirSync, mkdtempDisposableSync } from 'node:fs'
import { stageForm } from '../server/runs.mjs'
import { prepare, context, previewDirect } from '../server/guide.mjs'
import { register,annotate } from '../server/projects.mjs'
import { styles, saveStyles } from '../server/creation/styles.mjs'
import { discuss } from '../server/creation/discussion.mjs'
import { accountKey } from '../server/video.mjs'
import { serve } from '../server/http.mjs'

function fixture(t) {
  const temp=mkdtempDisposableSync(join(tmpdir(),'mv-draft-'))
  t.after(()=>temp.remove())
  const root=join(temp.path,'runs')
  const events=[], sent=[], selected=[]
  const fleet={
    protocolSessions:async()=>({sessions:[]}),
    protocol:{ensureGroupSession:async()=>'discussion'},
    protocolChatHistory:async(_,sessionId)=>({sessionId,events,maxSeq:events.at(-1)?.seq || 0}),
    async sendProtocolChat(id,input) {
      sent.push(input)
      events.push({seq:events.length+1,role:'user',text:input.text,files:[]})
      return {sent:true,sessionId:input.sessionId}
    }
  }
  const name='文字草稿'
  const use=(input,fn)=>{
    selected.push(input)
    return fn(fleet,{id:'fake-account',alias:'模拟账号'})
  }
  const ask=body=>discuss(root,{name,...body},use)
  return {root,fleet,events,sent,selected,ask}
}

test('讨论只发送文字，排除进度和主动推送，续查与重复操作不会重复发送',async t=>{
  const {root,events,sent,selected,ask}=fixture(t)
  const first={action:'send',step:0,text:'星豆醒来',alias:'模拟账号',roles:['角色人设']}
  assert.equal((await ask(first)).status,'pending')
  assert.ok(!sent[0].attachmentIds?.length)
  assert.match(sent[0].text,/只.*文字/)
  assert.match(sent[0].text,/角色人设/)
  assert.doesNotMatch(sent[0].text,/模拟账号|submitted_prompt|内置视频工具/)
  await assert.rejects(()=>ask({...first,step:1}),/上一轮/)
  await ask(first)
  assert.equal(sent.length,1)
  events.push({role:'assistant',seq:2,isCommentary:true,text:'稍等'},{role:'assistant',seq:3,isProactivePush:true,text:'其他'})
  assert.equal((await ask({action:'check'})).status,'pending')
  events.push({role:'assistant',seq:4,isFinalReply:false,text:'写到一半'})
  assert.equal((await ask({action:'check'})).status,'pending')
  events.push({role:'assistant',seq:5,isFinalReply:true,text:'先抖耳，再抬头。'})
  const ready=await ask({action:'check'})
  assert.equal(ready.status,'replied')
  assert.equal(ready.turns[0].reply,'先抖耳，再抬头。')
  assert.ok(!ready.sessionId && !ready.accountKey)
  assert.deepEqual(await discuss(root,{name:'文字草稿',action:'read'}),ready)
  await ask({action:'send',step:1,text:'尾巴也跟着动'})
  assert.equal(sent[1].sessionId,sent[0].sessionId)
  assert.ok(selected.at(-1).accountKey)
  events.push({role:'assistant',seq:7,isFinalReply:true,text:'轻甩一次。'})
  assert.equal((await ask({action:'check'})).turns[1].reply,'轻甩一次。')
  assert.equal(sent.length,2)
})

test('文本发送断线后仍能按原账号和会话找回结果，换账号不得误读',async t=>{
  const {ask,root,fleet,events,sent}=fixture(t)
  const original=fleet.sendProtocolChat
  fleet.sendProtocolChat=async (...args)=>{await original(...args);throw Error('模拟断线')}
  const body={action:'send',step:0,text:'小猫摇头'}
  await assert.rejects(()=>ask(body),/模拟断线/)
  assert.equal((await ask(body)).status,'pending')
  events.push({role:'assistant',seq:2,isFinalReply:true,text:'尾巴收住'})
  await assert.rejects(()=>discuss(root,{name:'文字草稿',action:'check'},(_,fn)=>fn(fleet,{id:'other'})),/账号/)
  assert.equal((await ask({action:'check'})).status,'replied')
  assert.equal(sent.length,1)
})

test('讨论首发核对账号和别名，原名被占用后仍锁定原讨论，不外发身份摘要',async t=>{
  const {ask,root,fleet,sent,selected,events}=fixture(t)
  const key=accountKey('fake-account')
  const first={action:'send',step:0,text:'抬头',alias:'模拟账号',accountKey:key}
  await assert.rejects(()=>ask({...first,accountKey:accountKey('other')}),/账号/)
  await assert.rejects(()=>ask({...first,alias:'改名前的别名'}),/账号/)
  assert.equal(sent.length,0)
  const result=await ask(first)
  assert.equal(result.key,key)
  assert.equal(selected.at(-1).accountKey,key)
  assert.equal((await ask({action:'read'})).key,key)
  assert.ok(!sent[0].text.includes(key))
  events.push({role:'assistant',seq:2,isFinalReply:true,text:'先动眼神'})
  await ask({action:'check'})
  const next={...first,text:'再抬手',step:1}
  await assert.rejects(()=>ask({...next,accountKey:accountKey('other')}),/账号/)
  await assert.rejects(()=>discuss(root,{name:'文字草稿',...next},(_,fn)=>fn(fleet,{id:'other',alias:'模拟账号'})),/账号/)
  assert.equal(sent.length,1)
  const continued=await discuss(root,{name:'文字草稿',...next},(selection,fn)=>{
    assert.equal(selection.accountKey,key)
    return fn(fleet,{id:'fake-account',alias:'新名字'})
  })
  assert.equal(continued.key,key)
  assert.equal(continued.alias,'新名字')
  assert.equal(sent[1].sessionId,sent[0].sessionId)
})

test('草稿非文字回复停止等待，不作为生成方案或视频回片',async t=>{
  const {events,ask,sent}=fixture(t)
  await ask({action:'send',step:0,text:'设计一个动作'})
  events.push({role:'assistant',seq:2,isFinalReply:true,text:'一条文字建议'},
    {role:'assistant',seq:3,eventName:'delta.presentation',files:[{name:'unrelated.mp4'}]})
  const result=await ask({action:'check'})
  assert.equal(result.status,'failed')
  assert.doesNotMatch(result.turns[0].reply,/unrelated/)
  assert.equal(sent.length,1)
})

test('预览锁定全局指导、批注与角色内容，提交使用核对过的本地副本',async t=>{
  const {root}=fixture(t)
  const folder=join(root,'..','assets','characters')
  mkdirSync(folder,{recursive:true})
  const file=join(folder,'星豆.png')
  writeFileSync(file,'角色甲')
  const options={characters:['星豆'],style:'anime-live'}
  const preview=()=>previewDirect(root,options)
  const submit=async({revision})=>{
    const form=new FormData()
    form.set('mode','direct')
    form.set('characters','星豆')
    form.set('prompt','微笑')
    form.set('style',options.style)
    form.set('revision',revision)
    return prepare(root,form,(await stageForm(root,form)).plan)
  }
  const settings=preview()
  assert.equal(settings.material[0].character,'星豆')
  assert.equal(settings.material[0].name,'星豆.png')
  saveStyles(root,{guidance:'结尾收住动作'})
  await assert.rejects(()=>submit(settings),/载入并核对/)
  const who=preview()
  writeFileSync(file,'角色乙')
  await assert.rejects(()=>submit(who),/载入并核对/)
  const old=preview()
  register(root,'prior',{mode:'import',title:'旧作'})
  annotate(root,'prior',{text:'表演要小幅度',scope:'global'})
  await assert.rejects(()=>submit(old),/载入并核对/)
  const confirmed=preview()
  const plan=await submit(confirmed)
  assert.match(readFileSync(plan.prompt,'utf8'),/结尾收住动作[\s\S]+表演要小幅度/)
  writeFileSync(file,'角色丙')
  assert.equal(readFileSync(plan.inputs[0].path,'utf8'),'角色乙')
})

test('全局指导和所选风格应用于讨论与生成，外部 Agent 可读取且完整稿逐字保留',async t=>{
  const {root,ask,sent}=fixture(t)
  const saved=saveStyles(root,{guidance:'突出眼神',pack:{name:'旧照片',description:'手工上色银盐相片'}})
  const style=saved.packs.find(p=>p.name==='旧照片').id
  assert.deepEqual(styles(root),saved)
  assert.deepEqual(context(root).styles,saved)
  await ask({action:'send',step:0,text:'小猫摇头',style})
  assert.match(sent[0].text,/突出眼神/)
  assert.match(sent[0].text,/手工上色银盐相片/)
  const form=new FormData()
  form.set('mode','direct')
  form.set('prompt','小猫摇头')
  form.set('style',style)
  const {plan}=await stageForm(root,form)
  const result=readFileSync((await prepare(root,form,plan)).prompt,'utf8')
  assert.match(result,/突出眼神/)
  assert.match(result,/手工上色银盐相片/)
  assert.doesNotMatch(result,/真实摄影背景/)
  assert.match(result,/submitted_prompt/)
  form.set('mode','agent')
  const agent=await prepare(root,form,(await stageForm(root,form)).plan)
  assert.equal(readFileSync(agent.prompt,'utf8'),'小猫摇头')
  assert.throws(()=>saveStyles(root,{guidance:'',pack:{id:'anime-live',name:'覆盖',description:'测试'}}),/内置/)
  assert.throws(()=>saveStyles(root,{guidance:'',pack:{name:'旧照片',description:'测试'}}),/重名|同名/)
})

test('旧创作页发送和未确认的直发请求不会连接账号或触发生成',async t=>{
  const {root}=fixture(t)
  let warmed=0
  const app=await serve({root,open:async()=>({
    accounts:()=>[{id:'synthetic',alias:'演示'}],warm:async()=>{warmed++},close:async()=>{}
  })})
  t.after(()=>app.close())
  const form=new FormData()
  form.set('mode','direct')
  form.set('prompt','来一版')
  for(const value of ['', '0']){
    if(value)form.set('confirmed',value)
    const response=await fetch(app.url+'/api/jobs',{method:'POST',headers:{'X-Muse-Video':'1'},body:form})
    assert.equal(response.status,409)
    assert.match((await response.json()).error,/请先确认/)
    assert.equal(warmed,0)
  }
})

test('通用导演稿覆盖实景融合与关键拍，说明文字和制作约束各走各的会话',async t=>{
  const {root,ask,sent}=fixture(t)
  const initial=styles(root)
  const live=initial.packs.find(p=>p.id===initial.default)
  for(const detail of ['真实摄影','遮挡','接触','重心','眼神','回弹','循环'])assert.ok(live.description.includes(detail),detail)
  const preview=previewDirect(root,{style:live.id})
  for(const detail of ['英文','@Video1','@Image1','原始 MP4','4 秒','不付费','一次','禁止重试','制作状态'])assert.ok(preview.prefix.includes(detail),detail)
  await ask({action:'send',step:0,text:'小猫抬头'})
  assert.ok(sent[0].text.includes(live.description))
  assert.ok(sent[0].text.includes(initial.rules.discuss))
  assert.ok(!sent[0].text.includes(initial.rules.direct))
  assert.ok(!preview.prefix.includes(initial.rules.discuss))
  assert.ok(!previewDirect(root,{style:'clay'}).prefix.includes(live.description))
})

test('旧版设置可继续编辑，分层提示词增删改不覆盖其他层，弹窗过时不覆盖新版',async t=>{
  const {root,ask,sent}=fixture(t)
  const folder=join(root,'..','settings')
  mkdirSync(folder,{recursive:true})
  const old={guidance:'旧版偏好',custom:[{id:'paper',name:'纸片',description:'撕纸边缘'}]}
  writeFileSync(join(folder,'creation.json'),JSON.stringify(old))
  const first=styles(root)
  assert.equal(first.guidance,old.guidance)
  const changed=saveStyles(root,{revision:first.revision,pack:{id:'anime-live',name:'实景表情',description:'柔和窗光'}})
  assert.throws(()=>saveStyles(root,{revision:first.revision,guidance:'覆盖旧稿'}),/已更新/)
  assert.equal(changed.packs.find(p=>p.id==='paper').description,'撕纸边缘')
  const saved=saveStyles(root,{discuss:'先问节拍',direct:'按三段编排',note:{scope:'direct',name:'脚步',text:'脚下稳'}})
  const note=saved.notes[0]
  await ask({action:'send',step:0,text:'抬手'})
  assert.match(sent[0].text,/先问节拍/)
  assert.match(sent[0].text,/旧版偏好/)
  assert.match(sent[0].text,/柔和窗光/)
  assert.doesNotMatch(sent[0].text,/按三段编排|脚下稳/)
  const preview=previewDirect(root,{})
  assert.match(preview.prefix,/按三段编排/)
  assert.match(preview.prefix,/脚下稳/)
  assert.doesNotMatch(preview.prefix,/先问节拍/)
  saveStyles(root,{note:{...note,text:'仅脚尖动'}})
  assert.match(previewDirect(root,{}).prefix,/仅脚尖动/)
  assert.notEqual(preview.revision,previewDirect(root,{}).revision)
  saveStyles(root,{remove:note.id})
  assert.doesNotMatch(previewDirect(root,{}).prefix,/仅脚尖动/)
  saveStyles(root,{remove:'paper'})
  assert.throws(()=>previewDirect(root,{style:'paper'}),/不可用/)
  const restored=saveStyles(root,{revision:styles(root).revision,pack:first.packs[0],direct:'',discuss:''})
  assert.equal(restored.packs[0].description,first.packs[0].description)
  assert.ok(previewDirect(root,{}).prefix.includes(first.rules.direct))
})

test('预览逐字匹配发包正文，动作 GIF 按实际视频名和类型编号',async t=>{
  const {root}=fixture(t)
  const file={name:'手势.png',mime:'image/png',role:'画面参考'}
  const form=new FormData()
  form.set('mode','direct')
  form.set('prompt','抬手')
  form.append('files',new Blob(['image'],{type:file.mime}),file.name)
  form.append('roles',file.role)
  const preview=previewDirect(root,{files:[file]})
  form.set('revision',preview.revision)
  const plan=await prepare(root,form,(await stageForm(root,form)).plan)
  assert.equal(readFileSync(plan.prompt,'utf8'),preview.prefix+'抬手')
  const motion=previewDirect(root,{files:[{name:'动作.gif',mime:'image/gif',role:'动作参考'},file]})
  assert.match(motion.prefix,/@Video1 → 动作.mp4 → 动作参考\n@Image1 → 手势.png → 画面参考/)
})
