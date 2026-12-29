import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempDisposableSync,mkdirSync,writeFileSync,readFileSync,existsSync,symlinkSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {workspaceFolder,resolveFolder} from '../server/workspace-folder.mjs'
import {serve} from '../server/http.mjs'

function put(dir,name,value=name){
  mkdirSync(join(dir,name,'..'),{recursive:true})
  writeFileSync(join(dir,name),value)
}

test('切换工作目录需要本机选择与确认，保留原作品、草稿、角色和未知文件，重启后指向新目录',async()=>{
  using temp=mkdtempDisposableSync(join(tmpdir(),'muse-change-'))
  const root=join(temp.path,'old'),parent=join(temp.path,'资料 空间'),config=join(temp.path,'home','workspace.json')
  mkdirSync(parent)
  const names=['runs/run/original.mp4','projects/book/V01/exports/1.gif','成品/猫/a.gif','drafts/editor/index.json',
    'assets/characters/猫.png','settings/creation.json','briefs/素材.txt','参考/样图.jpg','用户自建.txt']
  for(const n of [...names,'settings/desktop-port.json'])put(root,n)
  const folder=workspaceFolder({root,config,pick:async()=>parent})
  const app=await serve({root:join(root,'runs'),folder,open:async()=>({accounts:()=>[]})})
  const post=async data=>{
    const response=await fetch(app.url+'/api/workspace',{method:'POST',headers:{'X-Muse-Video':'1'},body:JSON.stringify(data)})
    return {status:response.status,...await response.json()}
  }
  try{
    assert.equal((await post({action:'move',target:parent})).status,409)
    const plan=await post({action:'choose'})
    assert.equal(plan.target,join(parent,'Muse Emotion'))
    assert.ok(!existsSync(config))
    assert.equal((await post({action:'move',token:'invalid'})).status,409)
    const result=await post({action:'move',token:plan.token})
    assert.equal(result.status,200,JSON.stringify(result))
    assert.equal(resolveFolder(root,config),plan.target)
    for(const n of names)for(const base of [root,plan.target])assert.equal(readFileSync(join(base,n),'utf8'),n)
    assert.ok(!existsSync(join(plan.target,'settings/desktop-port.json')))
    const write=await fetch(app.url+'/api/notes',{method:'POST',headers:{'X-Muse-Video':'1'},body:'{}'})
    assert.match((await write.json()).error,/重新打开/)
    assert.equal((await post({action:'move',token:plan.token})).status,409)
  }finally{await app.close()}
})

test('项目版只迁移工作数据。拒绝嵌套、同名目标与目录链接，失败时保持旧指向',async()=>{
  using temp=mkdtempDisposableSync(join(tmpdir(),'muse-protect-'))
  const root=join(temp.path,'program'),config=join(root,'desktop/runtime/workspace.json')
  put(root,'runs/test/original.mp4')
  put(root,'server/private.mjs')
  const folder=parent=>workspaceFolder({root,config,project:true,pick:async()=>parent})
  await assert.rejects(folder(root).choose(),/内部|重叠/)
  const chosen=folder(temp.path)
  const plan=await chosen.choose()
  put(plan.target,'owned.txt','private')
  await assert.rejects(chosen.move(plan.token),/已存在/)
  assert.equal(readFileSync(join(plan.target,'owned.txt'),'utf8'),'private')
  const elsewhere=join(temp.path,'fresh')
  mkdirSync(elsewhere)
  const second=folder(elsewhere),next=await second.choose()
  await second.move(next.token)
  assert.ok(!existsSync(join(next.target,'server')))
  assert.ok(existsSync(join(next.target,'runs/test/original.mp4')))
  const other=join(temp.path,'other')
  mkdirSync(other)
  symlinkSync(plan.target,join(next.target,'runs/link'),'junction')
  const unsafe=workspaceFolder({root:next.target,config,pick:async()=>other})
  await assert.rejects(async()=>unsafe.move((await unsafe.choose()).token),/链接/)
  assert.equal(resolveFolder(root,config),next.target)
  put(temp.path,'bad.json','{')
  assert.throws(()=>resolveFolder(root,join(temp.path,'bad.json')),/工作目录/)
})
