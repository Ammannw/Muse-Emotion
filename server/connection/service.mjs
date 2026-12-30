import {fork} from 'node:child_process'
import {createServer,createConnection} from 'node:net'
import {once} from 'node:events'
import {fileURLToPath} from 'node:url'
import {join,resolve} from 'node:path'
import {accountDir,activeFolder} from '../paths.mjs'
import {VideoError} from '../video.mjs'
import {announce,workspaceId} from './endpoint.mjs'
import {explanation,reportFailure} from '../diagnostics.mjs'
import {buildId,version} from './build-id.mjs'
export {buildId,version}

// 同一账号库只有一个进程拥有服务。系统管道既负责冷启动仲裁也代表各入口的使用期。
const file=fileURLToPath(import.meta.url)
const pipeName='muse-emotion-'+workspaceId(accountDir)
const pipe=process.platform==='win32'?'\\\\.\\pipe\\'+pipeName:'\0'+pipeName

export function verifyService(identity,root=process.cwd()){
  if(identity?.app!=='muse-video'||identity.workspace!==workspaceId(root))
    throw new VideoError('工作台属于其他工作区，请核对启动目录')
  if(identity.store!==workspaceId(accountDir)||identity.version!==version)
    throw new VideoError('工作台账号库或版本不一致，请重新打开对应版本')
  if(identity.buildId!==buildId)
    throw Object.assign(new VideoError('后台构建版本不一致，请关闭旧工作台后重试'),{code:'SERVICE_BUILD_MISMATCH'})
}

async function connect(root) {
  const client=createConnection(pipe)
  const closed=new Promise(resolve=>client.once('close',resolve))
  let input=''
  client.setEncoding('utf8')
  try{
    const id=await new Promise((done,fail)=>{
      client.once('error',fail)
      client.once('close',()=>fail(new VideoError('工作台在启动期间退出')))
      client.on('data',chunk=>{
        input+=chunk
        if(!input.includes('\n'))return
        try{done(JSON.parse(input))}catch{fail(new VideoError('工作台启动信息无效'))}
      })
    })
    if(id.released){client.end();return null}
    if(id.error)throw new VideoError(id.error)
    verifyService(id,root)
    if(!Number.isInteger(id.port)||id.port<1||id.port>65535)throw new VideoError('工作台端口无效')
    return {url:'http://127.0.0.1:'+id.port,closed,close({wait=true}={}){
      if(!client.destroyed)client.write('release')
      return wait ? closed : Promise.resolve()
    }}
  }catch(error){
    client.destroy()
    if(error.code==='ENOENT'||error.code==='ECONNREFUSED')return null
    throw error
  }
}

export async function acquireService({root=process.cwd(),port=Number(process.env.MUSE_VIDEO_PORT??43127),prewarm=true}={}){
  const current=await connect(root)
  if(current)return current
  const processOwner=fork(file,[String(port),String(prewarm)],{
    cwd:root,env:{...process.env,MUSE_VIDEO_ACCOUNTS:accountDir},detached:true,windowsHide:true,execArgv:['--disable-warning=ExperimentalWarning'],
    stdio:['ignore','ignore','ignore','ipc']
  })
  processOwner.unref()
  try{
    const [result]=await Promise.race([once(processOwner,'message'),once(processOwner,'exit')])
    if(!result?.ready)throw new VideoError(result?.error||'工作台服务启动失败')
    const service=await connect(root)
    if(!service&&result.contended)return acquireService({root,port,prewarm})
    if(!service)throw new VideoError('工作台启动后未能接入')
    return service
  }finally{if(processOwner.connected)processOwner.disconnect()}
}

async function host(port,prewarm) {
  const root=process.cwd()
  const users=new Set()
  let bootstrap=true,closing,app,pendingDriver,cleanup,supervisor
  const ready=Promise.withResolvers()
  const listener=createServer(socket=>{
    if(closing){
      // 等到旧服务释放账号库、停止监听，再让新入口选出下一任后台。
      socket.on('error',()=>socket.destroy())
      closing.then(()=>socket.end('{"released":true}\n'),
        error=>socket.end(JSON.stringify({error:explanation(error)})+'\n'))
      return
    }
    users.add(socket)
    const release=async()=>{
      if(!users.delete(socket))return
      try{await idle()}
      catch(error){console.error(explanation(error));process.exitCode=1}
      finally{socket.end()}
    }
    socket.once('data',release)
    socket.once('close',release)
    socket.on('error',()=>socket.destroy())
    ready.promise.then(info=>{if(!socket.destroyed)socket.write(JSON.stringify(info)+'\n')})
  })
  async function idle(){
    if(bootstrap||users.size)return
    // 客户端可以退出，但未完成任务必须继续由服务端 Desk 监督、重连和取片。
    // 任务全部结束后由监督器再次调用 idle，避免服务永久占用账号库。
    // 启动阶段如果账号库初始化失败，app.desk() 可能再次等待同一个失败的
    // opening Promise。pendingDriver 仍在时直接走清理路径，避免服务无法退出。
    const desk=pendingDriver ? undefined : await app?.desk?.()
    const state=desk?.state?.()
    if(users.size || state?.working || state?.activeTasks?.length || state?.active)return
    if(!closing)closing=(async()=>{
      try{
        if(supervisor){clearInterval(supervisor);supervisor=undefined}
        cleanup?.()
        try{await app?.close()}
        finally{await pendingDriver?.close()}
      }finally{listener.close()}
    })().catch(error=>{
      throw new VideoError(reportFailure(join(root,'runs'),'shutdown',error),{cause:error})
    })
    return closing
  }
  try{
    listener.listen(pipe)
    await once(listener,'listening')
  }catch(error){
    if(error.code!=='EADDRINUSE')throw error
    // 同时启动的另一个入口取得服务所有权。发起方接入同一个管道。
    if(process.connected)process.send({ready:true,contended:true})
    return
  }
  const leave=()=>{bootstrap=false;idle().catch(error=>{console.error(explanation(error));process.exitCode=1})}
  try{
    const {openWorkbench}=await import('../studio.mjs')
    const {serve}=await import('../http.mjs')
    // Desk 构造成功后才由 app.close 接手。调度记录损坏等启动失败仍需释放账号库。
    const driver=pendingDriver=await openWorkbench(undefined,undefined,{retain:true})
    const listen=port=>serve({root:join(root,'runs'),port,open:async()=>driver,shared:true,prewarm,folder:activeFolder(root)})
    try {app=await listen(port)}
    catch(e){if(e.code!=='EADDRINUSE')throw e;app=await listen(0)}
    await app.desk()
    pendingDriver=undefined
    if(process.env.MUSE_VIDEO_SMOKE!=='1')cleanup=announce(root,app.url)
    ready.resolve({app:'muse-video',workspace:workspaceId(root),store:workspaceId(accountDir),
      port:Number(new URL(app.url).port),version,buildId})
    supervisor=setInterval(()=>{
      if(!users.size) idle().catch(error=>{console.error(explanation(error));process.exitCode=1})
    },1000)
    supervisor.unref?.()
    if(process.connected){
      process.once('disconnect',leave)
      process.send({ready:true})
    }else leave()
  }catch(error){
    const message={error:reportFailure(join(root,'runs'),'startup',error)}
    ready.resolve(message)
    if(process.connected)process.send(message)
    leave()
  }
}

if(process.argv[1]&&resolve(process.argv[1])===file&&process.send)
  host(Number(process.argv[2]),process.argv[3]==='true').catch(error=>{
    const message=reportFailure(join(process.cwd(),'runs'),'startup',error)
    if(process.connected)process.send({error:message})
    process.exitCode=1
  })
