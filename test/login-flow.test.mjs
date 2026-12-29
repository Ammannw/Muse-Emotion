import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempDisposableSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {serve} from '../server/http.mjs'
import {manage} from '../server/accounts.mjs'
import {createInterface} from 'node:readline'
import {Readable} from 'node:stream'

async function harness(t, manage, driver={}) {
  const tmp=mkdtempDisposableSync(join(tmpdir(),'login-flow-'))
  const app=await serve({root:join(tmp.path,'runs'),open:async()=>({
    accounts:()=>[],manage,async close(){},...driver
  })})
  t.after(async()=>{await app.close();tmp.remove()})
  const send=(body,path='',signal)=>fetch(app.url+'/api/accounts'+path,{
    method:'POST',signal,body:JSON.stringify(body),
    headers:{'X-Muse-Video':'1','content-type':'application/json',accept:'application/x-ndjson'}
  })
  const lines=res=>{
    assert.match(res.headers.get('content-type'),/application\/x-ndjson/)
    const rows=createInterface({input:Readable.fromWeb(res.body)})[Symbol.asyncIterator]()
    return async()=>JSON.parse((await rows.next()).value)
  }
  return {send,lines,check:id=>send({id},'/recheck')}
}
test('外部粘贴和复制链接不再是登录入口，旧请求不会意外打开窗口',async t=>{
  let called=0
  const studio={accounts(){called++;throw Error('不应读取或修改账号库')}}
  const {send}=await harness(t,input=>manage(studio,input))
  for(const fields of [{method:'link'},{method:'cookie'},{cookie:'fixture'}]){
    const res=await send({action:'add',alias:'甲',...fields})
    assert.equal(res.status,409)
    assert.match((await res.json()).error,/隔离|无痕/)
  }
  assert.equal(called,0)
})

test('同一窗口重检具有独立的一次性请求标识，不触发第二次登录', {timeout:8000},async t=>{
  let opened=0
  const reads=[]
  const {send,lines,check}=await harness(t,async({signal,login})=>{
    opened++
    login.progress('waiting','请登录')
    await login.waitForCheck('稍后再试',signal)
    await login.waitForCheck('再检查',signal)
    return {message:'验证完成',alias:'甲'}
  },{
    accounts:()=>[{alias:'甲',id:'verified'}],
    quota:async id=>{reads.push(id);return {planType:'FREE',usedPercent:12}}
  })
  const next=lines(await send({action:'login',alias:'甲'}))
  assert.equal((await next()).phase,'waiting')
  const a=await next()
  assert.equal(a.phase,'pending')
  assert.ok(a.retry)
  assert.equal((await check('not-pending')).status,409)
  assert.equal((await check(a.retry)).status,200)
  const b=await next()
  assert.notEqual(b.retry,a.retry)
  assert.equal((await check(a.retry)).status,409)
  assert.deepEqual(reads,[])
  assert.equal((await check(b.retry)).status,200)
  assert.equal((await next()).phase,'quota')
  assert.deepEqual(await next(),{done:true,message:'验证完成'})
  assert.equal(opened,1)
  assert.deepEqual(reads,['verified'])
})

test('关闭登录请求就撤销对应的重检，错误中不返回底层信息', {timeout:8000},async t=>{
  const stopped=Promise.withResolvers()
  const {send,lines,check}=await harness(t,async({signal,login,alias})=>{
    if(alias==='乙')throw Error('sensitive-transport-error')
    try {await login.waitForCheck('等待用户',signal)}
    finally{stopped.resolve()}
  })
  const res=await send({action:'add',alias:'甲'})
  assert.match(res.headers.get('content-type'),/application\/x-ndjson/)
  const reader=res.body.getReader()
  const entry=JSON.parse(new TextDecoder().decode((await reader.read()).value))
  await reader.cancel()
  await stopped.promise
  assert.equal((await check(entry.retry)).status,409)
  const error=await send({action:'add',alias:'乙'})
  const body=await error.text()
  assert.ok(JSON.parse(body).error)
  assert.doesNotMatch(body,/sensitive-transport-error/)
})
