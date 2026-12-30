import {spawn} from 'node:child_process'
import {enterWorkspace} from './paths.mjs'
import {acquireService} from './connection/service.mjs'
import {join} from 'node:path'
import {explanation,reportFailure} from './diagnostics.mjs'

enterWorkspace()
try {
  const service=await acquireService()
  console.log('Muse Emotion  '+service.url+'   ·   Ctrl+C 退出')
  let closing
  function stop(){
    closing ??= service.close().catch(error=>{
      console.error(explanation(error))
      process.exitCode=1
    })
  }
  for(const event of ['SIGINT','SIGTERM','SIGHUP'])process.once(event,stop)
  if(process.argv.includes('--desktop')){
    process.stdin.once('end',stop)
    process.stdin.resume()
  }
  if(process.argv.includes('--open')){
    const browser=spawn('explorer.exe',[service.url],{windowsHide:true,stdio:'ignore'})
    browser.on('error',()=>console.error('请在浏览器打开 '+service.url))
    browser.unref()
  }
  if(service.closed)service.closed.then(()=>{
    if(!closing){
      const failure=Object.assign(Error('工作台服务已断开'),{code:'SERVICE_DISCONNECTED'})
      console.error(reportFailure(join(process.cwd(),'runs'),'disconnect',failure,{operation:'service.pipe'}))
      process.exitCode=2
      process.stdin.pause()
    }
  })
}catch(error){
  if(process.argv.includes('--desktop'))console.log('MUSE_START_ERROR '+explanation(error).replace(/[\r\n]+/g,' '))
  console.error(explanation(error))
  process.exitCode=1
}
