import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempDisposableSync,existsSync,readFileSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {spawn,execFile} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {promisify} from 'node:util'
import {pathToFileURL} from 'node:url'
import {randomBytes} from 'node:crypto'

test('桌面、网页服务和独立命令只允许一个账号库所有者，先开的入口退出后另一个仍可用', {timeout:30000},async t=>{
  const temp=mkdtempDisposableSync(join(tmpdir(),'me-owner-'))
  const dir=temp.path,store=join(dir,'accounts')
  const env={...process.env, MUSE_VIDEO_ACCOUNTS:store, MUSE_VAULT_BACKEND:'env',MUSE_VAULT_KEY:randomBytes(32).toString('hex'),MUSE_VIDEO_PORT:'0'}
  // 和 CLI 夹具相同，项目版启动默认切换到源码目录；测试保持独立的工作目录。
  const setup=join(dir,'isolate.mjs')
  writeFileSync(setup,"process.chdir=()=>{}")
  const children=[]
  t.after(async()=>{
    for(const p of children)p.stdin.end()
    await Promise.all(children.map(p=>p.done))
    temp.remove()
  })
  const start=async()=>{
    const p=spawn(process.execPath,['--import',pathToFileURL(setup).href,'--disable-warning=ExperimentalWarning',resolve('server/index.mjs'),'--desktop'],{cwd:dir,windowsHide:true,env})
    children.push(p)
    p.done=once(p,'exit')
    const read=createInterface({input:p.stdout})
    const [line]=await Promise.race([once(read,'line'),p.done])
    p.url=String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    assert.ok(p.url,'服务未就绪')
    return p
  }
  const [a,b]=await Promise.all([start(),start()])
  assert.equal(a.url,b.url)
  const lock=join(store,'fleet.lock')
  const pid=JSON.parse(readFileSync(lock,'utf8')).pid
  const owner=a,peer=b
  assert.ok(Number.isInteger(pid)&&pid>0&&pid!==a.pid&&pid!==b.pid)
  assert.equal((await fetch(owner.url+'/api/state')).status,200)
  await assert.rejects(promisify(execFile)(process.execPath,['--input-type=module','-e',
    "import {openWorkbench} from '"+new URL('../server/studio.mjs',import.meta.url).href+"';try{await openWorkbench()}catch(e){console.error(e.code);process.exitCode=1}"
  ],{env,cwd:dir,windowsHide:true}), /STUDIO_BUSY/)
  owner.stdin.end()
  assert.equal((await owner.done)[0],0)
  assert.equal(JSON.parse(readFileSync(lock,'utf8')).pid,pid)
  const check=async()=>JSON.parse((await promisify(execFile)(process.execPath,[resolve('tools/muse_job.mjs'),'status'],{cwd:dir,windowsHide:true,env})).stdout)
  assert.equal((await fetch(a.url+'/api/state')).status,200)
  assert.ok(existsSync(join(dir,'settings','desktop-port.json')))
  assert.deepEqual((await check()).accounts,[])
  peer.stdin.end()
  for(const proc of children)assert.equal((await proc.done)[0],0)
  assert.equal(existsSync(lock),false)
  assert.equal(existsSync(join(dir,'settings','desktop-port.json')),false)
})

test('工作区改变时仍以原账号库为准，关闭中的最后一个入口能交给新进程', {timeout:30000}, async()=>{
  using tmp=mkdtempDisposableSync(join(tmpdir(),'me-handoff-'))
  const root=tmp.path
  const preload=join(root,'slow.mjs')
  writeFileSync(preload,`
    import {Desk} from '${new URL('../server/desk.mjs',import.meta.url).href}'
    import {writeFileSync} from 'node:fs'
    import {setTimeout as delay} from 'node:timers/promises'
    const close=Desk.prototype.close
    Desk.prototype.close=async function(){
      writeFileSync('shutdown.flag','waiting')
      await delay(350)
      return close.call(this)
    }
  `)
  const script=`
    import {mkdirSync,existsSync} from 'node:fs'
    import {setTimeout as delay} from 'node:timers/promises'
    import assert from 'node:assert/strict'
    import {acquireService} from '${new URL('../server/connection/service.mjs',import.meta.url).href}'
    import {serverState} from '${new URL('../tools/muse_job.mjs',import.meta.url).href}'
    mkdirSync('workspace')
    process.chdir('workspace')
    assert.equal(await serverState(),null)
    const a=await acquireService()
    let b
    try {
      assert.ok(existsSync('../accounts/fleet.lock'))
      const done=a.close()
      while(!existsSync('shutdown.flag'))await delay(15)
      b=await acquireService()
      await done
      assert.deepEqual((await serverState()).accounts,[])
      assert.equal(existsSync('accounts'),false)
    } finally {await a.close();await b?.close()}
  `
  await promisify(execFile)(process.execPath,['--input-type=module','-e',script],{cwd:root,windowsHide:true,
    timeout:15000,env:{...process.env,MUSE_VIDEO_PORT:'0',MUSE_VIDEO_ACCOUNTS:'accounts',
      MUSE_VAULT_BACKEND:'env',MUSE_VAULT_KEY:randomBytes(32).toString('hex'),
      NODE_OPTIONS:'--import='+pathToFileURL(preload).href}})
})

test('服务身份拒绝无指纹及旧实现，任务代码变化和纯换行差异分别处理',async()=>{
  const {buildId,version,verifyService}=await import('../server/connection/service.mjs')
  const {fingerprint}=await import('../server/connection/build-id.mjs')
  const {accountDir}=await import('../server/paths.mjs')
  const {workspaceId}=await import('../server/connection/endpoint.mjs')
  const {cpSync}=await import('node:fs')
  const identity={app:'muse-video',version,workspace:workspaceId(),store:workspaceId(accountDir)}
  assert.throws(()=>verifyService(identity),{code:'SERVICE_BUILD_MISMATCH'})
  using tmp=mkdtempDisposableSync(join(tmpdir(),'me-build-'))
  for(const folder of ['server','tools'])cpSync(resolve(folder),join(tmp.path,folder),{recursive:true})
  const file=join(tmp.path,'server/desk.mjs')
  const source=readFileSync(file,'utf8')
  writeFileSync(file,source.replace(/\r?\n/g,'\r\n'))
  assert.equal(fingerprint(tmp.path),buildId)
  writeFileSync(file,source+'\n// changed\n')
  assert.throws(()=>verifyService({...identity,buildId:fingerprint(tmp.path)}),{code:'SERVICE_BUILD_MISMATCH'})
  verifyService({...identity,buildId})
})

test('最后一个客户端退出后监督器保留进行中任务，终态后自动释放账号库', {timeout:20000},async()=>{
  using tmp=mkdtempDisposableSync(join(tmpdir(),'me-supervisor-'))
  const preload=join(tmp.path,'task.mjs')
  writeFileSync(preload,[
    "import {ProductionPool} from '"+new URL('../server/production-pool.mjs',import.meta.url).href+"'",
    "import {existsSync} from 'node:fs'",
    "const state=ProductionPool.prototype.state",
    "ProductionPool.prototype.state=function(){return existsSync('finished')?state.call(this):{activeTasks:['pending']}}"
  ].join('\n'))
  const script=[
    "import {acquireService} from '"+new URL('../server/connection/service.mjs',import.meta.url).href+"'",
    "import {existsSync,writeFileSync} from 'node:fs'",
    "import {setTimeout as delay} from 'node:timers/promises'",
    "import assert from 'node:assert/strict'",
    "const service=await acquireService({port:0,prewarm:false})",
    "try{await service.close({wait:false});await service.closed;await delay(1150)",
    "assert.ok(existsSync('accounts/fleet.lock'));assert.ok((await fetch(service.url+'/api/identity')).ok)}",
    "finally{writeFileSync('finished','done')}",
    "while(existsSync('accounts/fleet.lock'))await delay(30)",
    "assert.equal(existsSync('settings/desktop-port.json'),false)"
  ].join('\n')
  await promisify(execFile)(process.execPath,['--input-type=module','-e',script],{cwd:tmp.path,windowsHide:true,timeout:15000,
    env:{...process.env,MUSE_VIDEO_ACCOUNTS:'accounts',MUSE_VAULT_BACKEND:'env',MUSE_VAULT_KEY:randomBytes(32).toString('hex'),
      NODE_OPTIONS:'--import='+pathToFileURL(preload).href}})
})

test('后台异常终止后重开，原回执只续查不补发，正常退出不误报', {timeout:30000},async t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'me-crash-'))
  const root=tmp.path, preload=join(root,'local.mjs')
  // 保留真实账号库锁、桌面进程、服务管道与 HTTP，只替换隔离进程里的上游。
  writeFileSync(preload,`
    import {ProductionPool} from '${new URL('../server/production-pool.mjs',import.meta.url).href}'
    import {writeFileSync,existsSync,readFileSync} from 'node:fs'
    process.chdir=()=>{}
    ProductionPool.prototype.start=function(){
      const driver=this.driver
      driver.accounts=()=>[{id:'mock',alias:'测试'}]
      driver.quota=async()=>({planType:'FREE',usedPercent:0})
      driver.warm=driver.drop=driver.ping=async()=>{}
      Object.defineProperty(driver,'fleet',{value:{
        protocolSessions:async()=>({sessions:[]}),protocol:{ensureGroupSession:async()=>'isolated'},
        async protocolChatHistory(id,sessionId){
          const events=existsSync('sent')?[{role:'user',seq:1,text:readFileSync('sent','utf8'),files:[]},
            {role:'assistant',seq:2,text:'制作状态：明确失败',isFinalReply:true,files:[]}]:[]
          return {events,sessionId,maxSeq:events.length}
        },
        async sendProtocolChat(id,{text}){writeFileSync('sent',text,{flag:'wx'});return {sent:true}}
      }})
      setInterval(()=>{if(existsSync('crash')&&!existsSync('crashed')){
        writeFileSync('crashed','1');process.exit(77)
      }},30).unref()
    }
  `)
  const env={...process.env,MUSE_VIDEO_ACCOUNTS:join(root,'accounts'),MUSE_VIDEO_PORT:'0',
    MUSE_VAULT_BACKEND:'env',MUSE_VAULT_KEY:randomBytes(32).toString('hex'),NODE_OPTIONS:'--import='+pathToFileURL(preload).href}
  const start=async()=>{
    const p=spawn(process.execPath,[resolve('server/index.mjs'),'--desktop'],{cwd:root,env,windowsHide:true})
    p.done=once(p,'exit')
    t.after(async()=>{p.stdin.end();await p.done})
    const [line]=await Promise.race([once(createInterface({input:p.stdout}),'line'),p.done])
    const url=String(line).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    assert.ok(url,String(line))
    p.api=async(path,body)=>{
      const response=await fetch(url+'/api/'+path,body?{method:'POST',body,headers:{'X-Muse-Video':'1'}}:{})
      const data=await response.json()
      assert.ok(response.ok,data.error)
      return data
    }
    return p
  }
  try{
    const a=await start(), form=new FormData()
    form.set('prompt','模拟制作');form.set('name','interrupted')
    assert.equal((await a.api('jobs',form)).status,'unconfirmed')
    const receipt=()=>readFileSync(join(root,'runs/interrupted/receipt.json'),'utf8')
    const before=receipt()
    writeFileSync(join(root,'crash'),'1')
    assert.equal((await a.done)[0],2)
    const b=await start()
    try{
      const state=await b.api('state')
      assert.deepEqual(state.activeTasks,[])
      assert.equal(state.jobs[0].status,'paused')
      assert.equal(state.jobs[0].tracking,false)
      const result=await b.api('control',JSON.stringify({action:'resume',name:'interrupted'}))
      assert.equal(result.status,'failed')
      assert.equal(receipt(),before)
      assert.match(state.jobs[0].message,/中断.*续查/)
    }finally{b.stdin.end();await b.done}
    assert.equal((await b.done)[0],0)
    assert.equal(existsSync(join(root,'accounts/fleet.lock')),false)
    const {recentFailures}=await import('../server/diagnostics.mjs')
    assert.deepEqual(recentFailures(join(root,'runs')).map(x=>x.code),['SERVICE_DISCONNECTED'])
  }finally{t.after(()=>tmp.remove())}
})
