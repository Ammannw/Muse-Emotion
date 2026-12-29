import test from 'node:test'
import assert from 'node:assert/strict'
import { pickVersion, pickGif } from '../web/collection/library.js'

const adopted={name:'one',exports:[{path:'first.gif'}],status:'downloaded',hasVideo:true}
const next={name:'two',exports:[{path:'later.gif'}],status:'downloaded',hasVideo:true}
const waiting={name:'three',exports:[],status:'unknown',hasVideo:false}
const project={title:'旅程',character:'鲸鱼',versions:[adopted,next,waiting],adopted:{name:'one',index:1}}
const tabs=['finished','pending','video']

function only(p,filter,version,active) {
  assert.deepEqual(tabs.filter(tab=>pickVersion(p,tab,active)),[filter])
  assert.equal(pickVersion(p,filter,active),version)
}

test('只有手动选中的可用导出进入成品，补拍中或失败也不重复列出',()=>{
  only(project,'finished',adopted,'three')
  only({...project,versions:[adopted,next]},'finished',adopted)
  only({...project,adopted:{name:'one'}},'pending',waiting)
  only({...project,adopted:{name:'one',index:2}},'pending',waiting)
  const missing={...adopted,exports:[{path:'lost.gif',availablePath:null}]}
  only({...project,versions:[missing,next]},'video',next)
  only({...project,versions:[{...adopted,exports:[{}]},next]},'video',next)
  assert.equal(pickVersion(project,'archive'),undefined)
})

test('最近作品可继续跟踪补拍，成品始终打开已选的那一版',()=>{
  assert.equal(pickVersion(project,'recent','three'),waiting)
  assert.equal(pickVersion(project,'finished','three'),adopted)
  assert.equal(pickVersion(project,'recent'),adopted)
  assert.equal(pickVersion({...project,archivedAt:'2026-12-28'},'recent','three'),undefined)
})

test('未定稿一律看最新版，旧原片、已有 GIF、跟踪旧版都不改变归属',()=>{
  const p={...project,adopted:undefined}
  only(p,'pending',waiting,'three')
  const failed={...waiting,status:'failed'}
  only({...p,versions:[next,failed]},'pending',failed)
  const missing={...waiting,status:'downloaded'}
  only({...p,versions:[next,missing]},'pending',missing)
  only({...p,versions:[waiting,next]},'video',next,'three')
  const raw={...next,exports:[]}
  only({...p,versions:[raw]},'video',raw)
  assert.equal(pickVersion(p,'pending',null,'旅'),waiting)
  assert.equal(pickVersion(p,'pending',null,'鲸鱼'),waiting)
  assert.equal(pickVersion(p,'pending',null,'其他'),undefined)
})

test('已归档只在独立归档入口出现，按标题与角色均能找回',()=>{
  const archived={...project,archivedAt:new Date().toISOString()}
  for(const tab of tabs) {
    assert.equal(pickVersion(archived,tab),undefined)
    assert.equal(pickVersion(archived,tab,null,'鲸鱼'),undefined)
  }
  assert.equal(pickVersion(archived,'archive'),adopted)
  assert.equal(pickVersion(archived,'archive',null,'鲸鱼'),adopted)
  assert.equal(pickVersion(archived,'archive',null,'旅'),adopted)
  assert.equal(pickVersion(archived,'archive',null,'其他'),undefined)
  assert.equal(pickVersion({...archived,adopted:undefined},'archive'),waiting)
})

test('成品先取采用的准确序号，未采用时按跨版本导出时间挑选，跳过已丢失的文件',()=>{
  const one={...adopted,exports:[{path:'a.gif',at:'2026-01-01'},{path:'b.gif',at:'2026-04-01'}]}
  const two={...next,exports:[{path:'c.gif',at:'2026-03-01'},{path:'lost.gif',at:'2026-05-01',availablePath:null}]}
  const p={...project,versions:[one,two,waiting],adopted:{name:'two',index:1}}
  assert.equal(pickVersion(p,'finished','three'),two)
  assert.equal(pickGif(p).path,'c.gif')
  assert.equal(pickGif(p).adopted,true)
  assert.equal(pickGif(p,false).version,one)
  delete p.adopted
  only(p,'pending',waiting)
  assert.equal(pickGif(p).index,2)
  assert.equal(pickGif(p).path,'b.gif')
  assert.equal(pickGif(p).adopted,false)
  assert.equal(pickVersion({...p,versions:[waiting]},'finished'),undefined)
  assert.equal(pickGif({versions:[adopted,{...two,exports:[{path:'old1.gif'},{path:'old2.gif'}]}]}).path,'old2.gif')
})
