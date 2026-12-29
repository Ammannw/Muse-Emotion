import {test} from 'node:test'
import fs from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import assert from 'node:assert/strict'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempDisposableSync,readFileSync,existsSync,readdirSync,mkdirSync,writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {serve} from '../server/http.mjs'
import {stageForm} from '../server/runs.mjs'
import {review} from '../server/frames.mjs'
import {register} from '../server/projects.mjs'

async function fixture(t,open) {
  const tmp=mkdtempDisposableSync(join(tmpdir(),'me-ingest-'))
  const root=join(tmp.path,'runs')
  const app=await serve({root,open:async()=>open()})
  t.after(async()=>{await app.close();tmp.remove()})
  const post=(path,body)=>fetch(app.url+'/api/'+path,{method:'POST',headers:{'X-Muse-Video':'1'},body})
  return {post,root,dir:tmp.path}
}

test('导入可解码但无 MIME 的中文文件，损坏视频与失败图集不留垃圾',async t=>{
  const {post,root,dir}=await fixture(t)
  const input=join(dir,'sample.mkv')
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=size=32x32:duration=0.2',input],{windowsHide:true})
  const bad=new FormData()
  bad.set('video',new File(['invalid'],'错误.mov',{type:'video/quicktime'}))
  assert.equal((await post('import',bad)).status,409)
  assert.deepEqual(readdirSync(root),['diagnostics.jsonl'])
  assert.equal(JSON.parse(readFileSync(join(root,'diagnostics.jsonl'),'utf8')).scene,'import')
  const form=new FormData()
  form.set('video',new File([readFileSync(input)],'中文样片.mkv'))
  const res=await post('import',form)
  const result=await res.json()
  assert.equal(res.status,201,result.error)
  const source=join(root,result.name,'source')
  assert.ok(readFileSync(input).equals(readFileSync(source)))
  assert.equal(JSON.parse(readFileSync(join(root,result.name,'media-info.json'))).source,'中文样片.mkv')
  mkdirSync(join(root,'broken'))
  writeFileSync(join(root,'broken','original.mp4'),'broken')
  const dest=register(root,'broken',{mode:'import',title:'坏片'})
  await assert.rejects(review(root,'broken'),/图集/)
  assert.equal(readdirSync(dest.dir).some(n=>n.startsWith('.frames-')),false)
})

test('暂存从文件流写入，不能要求整个附件先转为内存数组',async()=>{
  using dir=mkdtempDisposableSync(join(tmpdir(),'me-stream-'))
  const form=new FormData()
  form.set('prompt','draft')
  form.set('files',new File(['bytes'],'场景.png',{type:'image/png'}))
  form.get('files').arrayBuffer=()=>{throw Error('whole buffer')}
  const {plan}=await stageForm(dir.path,form)
  assert.equal(readFileSync(plan.inputs[0].path,'utf8'),'bytes')
})

test('并发提交在暂存前分流，失败时只清理本轮创建的输入',async t=>{
  const started=Promise.withResolvers(), release=Promise.withResolvers()
  const {post,root}=await fixture(t,()=>({
    accounts:()=>[{alias:'演示',id:'demo'}],
    async warm(){started.resolve();await release.promise;throw Error('offline')},
    async close(){}
  }))
  function job(name){
    const form=new FormData()
    form.set('name',name);form.set('prompt','local')
    form.set('alias','演示')
    return post('jobs',form)
  }
  const first=job('one')
  await Promise.race([started.promise,first.then(()=>assert.fail('第一次请求应进入连接'))])
  const second=job('two')
  try{
    const res=await Promise.race([second, new Promise(resolve=>{const timer=setTimeout(()=>resolve(null),2000);timer.unref()})])
    assert.equal(res?.status,409)
    assert.ok(!existsSync(join(root,'two')))
  }finally{release.resolve();await Promise.all([first,second])}
  assert.ok(!existsSync(join(root,'one','input')))
  assert.ok(existsSync(join(root,'one','issues.jsonl')))
})

test('作品索引落盘后档案写失败，已导入的片源仍可播放',async t=>{
  const {post,root,dir}=await fixture(t)
  const input=join(dir,'sample.mkv')
  execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=size=32x32:duration=0.2',input],{windowsHide:true})
  const form=new FormData()
  form.set('video',new File([readFileSync(input)],'导入.mkv'))
  const rename=fs.renameSync
  const mock=t.mock.method(fs,'renameSync',(from,to)=>{
    if(to.endsWith('作品档案.md'))throw Object.assign(Error('busy'),{code:'EBUSY'})
    return rename(from,to)
  })
  syncBuiltinESMExports()
  let response
  try {response=await post('import',form)}
  finally{mock.mock.restore();syncBuiltinESMExports()}
  const projects=join(dir,'projects')
  const project=join(projects,readdirSync(projects).find(p=>p.startsWith('导入-')))
  const {versions:[{name}]}=JSON.parse(readFileSync(join(project,'project.json'),'utf8'))
  assert.ok(existsSync(join(root,name,'original.mp4')))
  assert.deepEqual(readFileSync(join(root,name,'source')),readFileSync(input))
  assert.match((await response.json()).error,/已保存.*作品档案/)
  assert.ok(!readdirSync(project).some(n=>n.startsWith('作品档案.md.')))
})
