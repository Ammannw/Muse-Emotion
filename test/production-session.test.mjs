import test from 'node:test'
import assert from 'node:assert/strict'
import {accountKey,check,VideoError} from '../server/video.mjs'
import {productionSession} from '../server/production-session.mjs'

const id='fixture-account'
const state={accountKey:accountKey(id),sessionId:'private-session',marker:'MV-private',baseline:5,
  inputs:[{name:'参考图.jpg',size:125}],replyFormat:'status-line'}
const input={name:'参考图.jpg',mime:'image/jpeg',byteLen:125,path:'private-path'}
const request={role:'user',seq:7,text:'制作编号 MV-private（编号不入画，相同编号只制作一次）。\n请让她挥一次手',files:[input]}
const final={role:'assistant',seq:10,text:'制作已停止。\n制作状态：服务繁忙',isFinalReply:true,files:[]}
const mp4={name:'成片.mp4',mime:'video/mp4',byteLen:60,path:'other-private-path'}
const live=(...events)=>({protocolChatHistory:async()=>({sessionId:state.sessionId,events})})

test('只读核查原账号，跨页显示本次公开对话与附件，切掉前后轮次和内部字段',async()=>{
  const calls=[]
  const fleet={async protocolChatHistory(...args){
    calls.push(args)
    return args[3]===8?{sessionId:state.sessionId,events:[
      {...request,seq:5,text:'不可见的上一轮 MV-private'},request
    ]}:{sessionId:state.sessionId,hasMore:true,oldestSeq:8,events:[
      {...final,seq:8,eventName:'message.assistant',isCommentary:true,isFinalReply:false,text:'正在制片。'},
      {...final,seq:9,eventName:'reasoning',isFinalReply:false,text:'不可见的内部事件'},
      {...final,messageId:'不可见标识',card:{url:'不可见地址'},html:'不可见富文本'},
      {...final,seq:11,eventName:'delta.presentation',isFinalReply:false,text:'',files:[mp4]},
      {...final,seq:12,isProactivePush:true,text:'不可见推送'},
      {...request,seq:13,text:'不可见后续用户消息'},
      {...final,seq:14,text:'不可见后续回答',files:[mp4]}
    ]}
  }}
  const result=await productionSession(fleet,id,state)
  assert.deepEqual(calls,[[id,state.sessionId,100,undefined,'live'],[id,state.sessionId,100,8,'live']])
  assert.equal(result.matched,true)
  assert.equal(result.hasVideo,true)
  assert.equal(result.retryReason,undefined)
  assert.deepEqual(result.messages.map(m=>m.text),['请让她挥一次手','正在制片。',final.text,''])
  assert.deepEqual(result.messages.at(-1).files,[{name:mp4.name,mime:mp4.mime,byteLen:60}])
  assert.doesNotMatch(JSON.stringify(result),/不可见|private|messageId|sessionId|accountKey/)
})

test('拒绝账号或会话错配，缺少身份、附件不符和重复编号不推断可重试',async()=>{
  for(const receipt of [{...state,accountKey:undefined},{...state,accountKey:accountKey('other')},{...state,sessionId:''}]){
    await assert.rejects(productionSession({},id,receipt),VideoError)
  }
  await assert.rejects(productionSession({protocolChatHistory:async()=>({sessionId:'different',events:[]})},id,state),/会话/)
  await assert.rejects(productionSession(live({...request,seq:undefined}),id,state),/会话记录不完整/)
  for(const events of [[final],[{...request,files:[]},final],[request,{...request,seq:8},final],
    [request,{...final,files:[null]}],[{...request,text:null},final],
    [request,{...final,files:[mp4,{...mp4,path:'duplicate'}]}],[request,{...final,files:[{...mp4,path:input.path}]}]]){
    const result=await productionSession(live(...events),id,state)
    assert.equal(result.matched,false)
    assert.ok(result.warning)
    assert.equal(result.retryReason,undefined)
  }
})

test('公开消息内的链接签名、认证信息、私有路径、内部思考和元数据不进入视图',async()=>{
  const result=await productionSession(live(request,{...final,text:[
    '请看 https://example.test/file?signature=私密',
    'Authorization: Bearer 私密', 'Cookie: session=私密', 'token=私密', 'a-private@example.com',
    'C:\\sample\\私密\\movie.mp4', '/mnt/data/私密/shot.png', '<think>私密</think>保留此句。',
    'sessionId=私密','message_id:私密','代理密码：私密',
    '提示词 0–1s @Image1 靠窗。'
  ].join('\n'),files:[{name:'C:\\私密\\结果.txt?signature=私密',mime:'text/plain',path:'私密'}]}),id,state)
  assert.doesNotMatch(JSON.stringify(result),/私密|a-private|example\.com/)
  assert.match(result.messages.at(-1).text,/保留此句。/)
  assert.match(result.messages.at(-1).text,/0–1s @Image1 靠窗。/)
  assert.equal(result.messages.at(-1).files[0].name,'结果.txt')
})

test('会话核查和实际取片共享恢复判据，只有明确且没有歧义的本轮结论允许恢复',async()=>{
  for(const [extra,reason] of [
    [[final],'busy'], [[{...final,text:'制作状态: 额度用尽'}],'exhausted'],
    [[{...final,text:'制作状态：明确失败'}]], [[{...final,text:'制作状态：结果未知'}]],
    [[{...final,text:'如果服务繁忙，立即停止'}]], [[{...final,isCommentary:true}]],
    [[{...final,isFinalReply:false}]], [[{...final,text:'制作状态：服务繁忙\n制作状态：结果未知'}]],
    [[{...final,eventName:'reasoning'}]], [[{...final,text:'例子\n~~~\n制作状态：服务繁忙\n~~~'}]],
    [[final,{...request,seq:12,text:'催进度'}]], [[final,{...final,seq:12,text:'仍在制作'}]],
    [[{...final,files:[{name:'其他格式.webm',mime:'video/webm',path:'other'}]}]]
  ]){
    const fleet=live(request,...extra)
    const view=await productionSession(fleet,id,state)
    const fetched=await check(fleet,id,state,'.')
    assert.equal(view.retryReason,reason)
    assert.equal(fetched.retryReason,reason)
    if(!reason)assert.equal(Object.hasOwn(fetched,'retryReason'),false)
  }
})

test('空会话、只有上传回显和错轮提示不同，不显示未经核实的正文或允许重发',async()=>{
  for(const [events,reason] of [[[],/没有新消息/],[[{...request,text:''}],/附件回显/],[[{...request,text:'另一个人'}],/其他消息/]]){
    const result=await productionSession(live(...events),id,state)
    assert.match(result.warning,reason)
    assert.deepEqual(result.messages,[])
    assert.equal(result.retryReason,undefined)
  }
})

test('原片先到、提交稿迟到，仅补取文字，重复核对不重写和下载视频',async()=>{
  const {mkdtempDisposableSync,readFileSync,writeFileSync}=await import('node:fs')
  const {tmpdir}=await import('node:os')
  const {join}=await import('node:path')
  using tmp=mkdtempDisposableSync(join(tmpdir(),'muse-proof-'))
  const at=filename=>join(tmp.path,filename)
  writeFileSync(at('original.mp4'),'original')
  const file={path:'workspace/jobs/submitted_prompt.txt',name:'submitted_prompt.txt',mime:'text/plain',byteLen:5}
  const events=[request,{...final,files:[mp4]}]
  const calls=[]
  const fleet={...live(...events),protocolMedia:async(_,path,mime)=>{calls.push([path,mime]);return {buffer:Buffer.from('hello')}}}
  assert.equal((await productionSession(fleet,id,state,tmp.path)).status,'unverified')
  Object.assign(fleet,live(...events,{...final,seq:11,files:[file]}))
  for(let i=0;i<2;i++)assert.equal((await productionSession(fleet,id,state,tmp.path)).status,'captured')
  assert.deepEqual(calls,[[file.path,'text/plain']])
  assert.equal(readFileSync(at('original.mp4'),'utf8'),'original')
  assert.equal(readFileSync(at('submitted_prompt.txt'),'utf8'),'hello')
})
