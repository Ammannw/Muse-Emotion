import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdtempDisposableSync,readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {check,accountKey,VideoError} from '../server/video.mjs'
import {downloadVideo} from '../server/download.mjs'

const video=Buffer.from('0000ftypisom...........second half')
const block=(buf,end=false)=>({data:buf.toString('base64'),end})
const broken=()=>{throw Object.assign(Error('lost'),{code:'NETWORK_ERROR'})}

function setup(t){
  const temp=mkdtempDisposableSync(join(tmpdir(),'muse-transfer-'))
  t.after(()=>temp.remove())
  const file={name:'clip.mp4',path:'sandbox://workspace/clip.mp4',byteLen:video.length}
  const state={accountKey:accountKey('a'),sessionId:'chat',baseline:0,marker:'one'}
  const events=[{role:'user',seq:1,text:state.marker,files:[]},{role:'assistant',seq:2,files:[file]}]
  const offsets=[]
  const run=(...steps)=>check({
    async protocolChatHistory(){return {sessionId:state.sessionId,events}},
    async videoRequest(id,method,args){
      assert.equal(id,'a')
      if(method==='video.open')offsets.push(args.offset)
      else assert.equal(method,'video.pull')
      return steps.shift()(args)
    }
  },'a',state,temp.path)
  function open({etag='"v1"',ignore=false,shift=0,bytes=video,end=true,stop=bytes.length}={}){
    return ({offset})=>{
      const start=ignore?0:offset
      return {status:ignore?200:206,etag,length:String(bytes.length-start),
        range:ignore?'':'bytes '+(start+shift)+'-'+(bytes.length-1)+'/'+bytes.length,
        ...block(bytes.subarray(start,stop),end)}
    }
  }
  const cut=async()=>assert.rejects(run(open({stop:13,end:false}),broken),{code:'NETWORK_ERROR'})
  return {run,cut,open,file,state,offsets,dest:join(temp.path,'original.mp4'),dir:temp.path}
}

test('断线后用新连接从已落盘的字节续传，未收齐时不发布原片',async t=>{
  const {run,open,cut,dest,offsets}=setup(t)
  await cut()
  assert.equal(existsSync(dest),false)
  assert.equal((await run(open())).status,'downloaded')
  assert.deepEqual(offsets,[0,13])
  assert.deepEqual(readFileSync(dest),video)
})

test('服务器忽略 Range 回整片，丢弃旧前缀后按整片校验',async t=>{
  const {run,open,cut,dest}=setup(t)
  await cut()
  const next=Buffer.from(video)
  next[9]=87
  await run(open({ignore:true,bytes:next}))
  assert.deepEqual(readFileSync(dest),next)
})

test('内容替换、断点损坏均不能拼接，不覆盖不同的已有原片',async t=>{
  const {run,open,cut,dest,dir,offsets}=setup(t)
  await cut()
  writeFileSync(join(dir,'video.part'),Buffer.alloc(13))
  await cut()
  assert.deepEqual(offsets,[0,0])
  await run(open({etag:'"changed"'}),open({etag:'"changed"'}))
  assert.deepEqual(offsets,[0,0,13,0])
  const previous=Buffer.from('different')
  writeFileSync(dest,previous)
  await assert.rejects(run(open()),VideoError)
  assert.deepEqual(readFileSync(dest),previous)
})

test('响应错位或提前结束时拒绝发布，重试不跨会话使用已存前缀',async t=>{
  const {run,open,cut,state,dest,offsets}=setup(t)
  await cut()
  await assert.rejects(run(open({shift:1})),VideoError)
  state.sessionId='other'
  await assert.rejects(run(open({stop:15})),VideoError)
  assert.equal(offsets.at(-1),0)
  assert.equal(existsSync(dest),false)
})

test('等待响应和读取中都按连续无数据计时，慢速有进展无需重连',async t=>{
  const {dir,dest,open,file,state}=setup(t)
  let clock=0
  const chunks=[
    {awaitingHeaders:true},open({stop:9,end:false})({offset:0}),
    block(video.subarray(9,17)),block(video.subarray(17),true)
  ]
  const marks=[]
  const fleet={async videoRequest(){clock+=40_000;return chunks.shift()}}
  await downloadVideo(fleet,'a',state,file,dir,{now:()=>clock,onProgress:p=>marks.push(p.bytes)})
  assert.deepEqual(marks,[0,9,17,video.length])
  assert.deepEqual(readFileSync(dest),video)
  for(const head of [{awaitingHeaders:true},open({stop:9,end:false})({offset:0})]){
    const empty={async videoRequest(_id,method){
      clock+=30_000
      return method==='video.open'?head:head.awaitingHeaders?head:block(Buffer.alloc(0))
    }}
    await assert.rejects(downloadVideo(empty,'a',state,file,dir,{now:()=>clock}),{code:'DOWNLOAD_IDLE'})
  }
})

test('无校验标识时整片重取，越过已持久化断点的残片不会进入结果',async t=>{
  const {run,open,cut,offsets,dir,dest}=setup(t)
  await assert.rejects(run(open({etag:null,stop:10,end:false}),broken),{code:'NETWORK_ERROR'})
  await cut()
  writeFileSync(join(dir,'video.part'),Buffer.concat([video.subarray(0,13),Buffer.from('partial')]))
  await run(open())
  assert.deepEqual(offsets,[0,0,13])
  assert.deepEqual(readFileSync(dest),video)
  assert.equal(existsSync(join(dir,'video.part.json')),false)
})
