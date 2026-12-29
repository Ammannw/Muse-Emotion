import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempDisposableSync, mkdirSync, writeFileSync, readFileSync, existsSync, readdirSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { listDrafts, readDraft, draftFile, writeDraft } from '../server/creation/drafts.mjs'

function setup(t) {
  const temp=mkdtempDisposableSync(join(tmpdir(),'me-drafts-'))
  t.after(()=>temp.remove())
  const root=join(temp.path,'runs')
  const id=randomUUID()
  const job=randomUUID()
  const local={name:'场景.png',mime:'image/png',local:true,role:'场景参考'}
  const file=new File(['local-image'],local.name,{type:local.mime})
  const form={
    job,text:'抬头看云\n再笑',style:'test-style',source:{name:'old',title:'旧作品',number:'V03'},
    discussion:{name:job,key:'key',alias:'测试',status:'pending',turns:[{text:'第一轮',style:'test-style'}]},
    attachments:[{name:'动作.mp4',mime:'video/mp4',index:2,local:false},local],
    production:{alias:'另一个',key:'other'},extra:{future:'兼容'}
  }
  const save=(revision,values,files)=>writeDraft(root,{action:'save',id,revision,form:{...form,...values}},files)
  return {root,home:join(temp.path,'drafts'),id,form,file,save}
}

test('工作区多份草稿独立保存、选择和清空，沿用原讨论和本地附件',async t=>{
  const {root,home,id,form,file,save}=setup(t)
  const receipt=join(home,form.job,'discussion.json')
  mkdirSync(join(home,form.job),{recursive:true})
  writeFileSync(receipt,'{"sessionId":"private-session"}')
  assert.deepEqual(listDrafts(root),{active:null,items:[]})
  assert.deepEqual(await save(0,{},[file]),{id,revision:1})
  const first=readDraft(root,id)
  assert.deepEqual(first,{id,revision:1,form,files:[{index:1,name:file.name,mime:file.type}]})
  assert.doesNotMatch(JSON.stringify(first),/private-session|me-drafts-/)
  assert.throws(()=>draftFile(root,id,0,1),/附件/)
  const asset=draftFile(root,id,1,1)
  assert.equal(asset.mime,file.type)
  assert.equal(readFileSync(asset.path,'utf8'),'local-image')
  const items=listDrafts(root).items
  assert.equal(items.length,1)
  assert.deepEqual(items[0],{id,revision:1,at:items[0].at,title:'抬头看云',count:2})
  assert.equal(new Date(items[0].at).toISOString(),items[0].at)
  const next=randomUUID()
  await writeDraft(root,{action:'save',id:next,revision:0,form:{job:randomUUID(),text:'第二稿',attachments:[]}})
  assert.equal(listDrafts(root).active,next)
  await writeDraft(root,{action:'select',id:null})
  assert.equal(listDrafts(root).active,null)
  await writeDraft(root,{action:'select',id})
  assert.equal(listDrafts(root).active,id)
  const changed={...form.attachments[1],role:'画面参考'}
  await save(1,{text:'新想法',attachments:[form.attachments[0],changed]})
  assert.equal(draftFile(root,id,1,2).path,asset.path)
  assert.throws(()=>draftFile(root,id,1,1),/更新|变化/)
  await save(2,{source:undefined,attachments:[changed]})
  assert.equal(draftFile(root,id,0,3).path,asset.path)
  await writeDraft(root,{action:'discard',id,revision:3})
  assert.equal(existsSync(asset.path),false)
  assert.equal(listDrafts(root).active,null)
  assert.throws(()=>readDraft(root,id),/不存在|清空/)
  assert.equal(readDraft(root,next).form.text,'第二稿')
  assert.equal(readFileSync(receipt,'utf8'),'{"sessionId":"private-session"}')
})

test('更新附件途中重查修订号，过期窗口不能覆盖更新、清空或复活旧稿',async t=>{
  const {root,id,file,save}=setup(t)
  await save(0,{},[file])
  const old=draftFile(root,id,1,1)
  const replaced=new File(['new-image'],file.name,{type:file.type})
  const pending=save(1,{text:'旧窗口'},[replaced])
  await save(1,{text:'已保存'})
  await assert.rejects(pending,/更新|变化/)
  assert.equal(readDraft(root,id).form.text,'已保存')
  assert.equal(readFileSync(old.path,'utf8'),'local-image')
  await assert.rejects(writeDraft(root,{action:'discard',id,revision:1}),/更新|变化/)
  await save(2,{},[replaced])
  assert.equal(existsSync(old.path),false)
  assert.equal(readFileSync(draftFile(root,id,1,3).path,'utf8'),'new-image')
  await writeDraft(root,{action:'discard',id,revision:3})
  await assert.rejects(save(3,{}),/更新|变化|清空/)
})

test('附件不齐、局部写入失败和错配均不替换上版，不留本批素材',async t=>{
  const {root,home,id,file,form,save}=setup(t)
  const local=form.attachments[1]
  await assert.rejects(save(0,{},[]),/附件/)
  await save(0,{},[file])
  const before=readdirSync(join(home,'editor'),{recursive:true}).sort()
  const damaged=new File(['second'],file.name,{type:file.type})
  damaged.stream=()=>{throw Error('private-path')}
  await assert.rejects(save(1,{attachments:[local,local]},[file,damaged]),/附件/)
  await assert.rejects(save(1,{attachments:[{...local,name:'不同.png'}]}),/附件/)
  assert.deepEqual(readdirSync(join(home,'editor'),{recursive:true}).sort(),before)
  assert.deepEqual(readDraft(root,id).form,form)
  await save(1,{attachments:[]},[])
  assert.deepEqual(readDraft(root,id).files,[])
})

test('草稿只读自有附件，拒绝越界、跨工作区、原始回执和目录链接',async t=>{
  const {root,home,id,form,file,save}=setup(t)
  assert.throws(()=>readDraft(root,'../bad'),/草稿/)
  await assert.rejects(save(0,{discussion:{...form.discussion,sessionId:'private'}},[file]),/草稿|讨论/)
  await assert.rejects(save(0,{attachments:[{...form.attachments[1],path:'../discussion.json'}]},[file]),/附件|草稿/)
  await assert.rejects(save(0,{path:home},[file]),/草稿/)
  await save(0,{},[file])
  assert.throws(()=>draftFile(root,id,'../bad',1),/附件/)
  const other=setup(t)
  assert.throws(()=>readDraft(other.root,id),/不存在|清空/)
  await assert.rejects(writeDraft(other.root,{action:'select',id}),/不存在|清空/)
  mkdirSync(other.home,{recursive:true})
  symlinkSync(join(home,'editor'),join(other.home,'editor'),'junction')
  assert.throws(()=>readDraft(other.root,id),/目录|草稿/)
  await assert.rejects(writeDraft(other.root,{action:'discard',id,revision:1}),/目录|草稿/)
  assert.deepEqual(readDraft(root,id).form,form)
})
