import {readFileSync,unlinkSync} from 'node:fs'
import {join} from 'node:path'
import {writeAtomic} from '../projects.mjs'
import {createHash} from 'node:crypto'
import {resolve} from 'node:path'
import {VideoError} from '../video.mjs'

// 桌面窗口可能因为首选端口已占用而绑定动态端口。客户端仍须通过 /api/identity 核对工作区。
function ticket(root){return join(root,'settings','desktop-port.json')}

export const workspaceId=(root=process.cwd())=>createHash('sha256').update(resolve(root).toLowerCase()).digest('hex')

export function endpoint(root=process.cwd()) {
  return publishedPort(root) ?? Number(process.env.MUSE_VIDEO_PORT??43127)
}

export function publishedPort(root) {
  try {
    const {port,pid}=JSON.parse(readFileSync(ticket(root),'utf8'))
    if(!Number.isInteger(port)||port<1||port>65535||!Number.isSafeInteger(pid)||pid<=0)
      throw new VideoError('工作台端口记录异常，请重新打开桌面窗口')
    process.kill(pid,0)
    return port
  }catch(e){
    if(e.code==='ENOENT'||e.code==='ESRCH')return null
    throw e
  }
}

export function announce(root,url){
  const path=ticket(root)
  writeAtomic(path,{port:Number(new URL(url).port),pid:process.pid})
  return ()=>{
    try{
      if(JSON.parse(readFileSync(path,'utf8')).pid===process.pid)unlinkSync(path)
    }catch(e){
      if(e.code!=='ENOENT')console.error('工作台端口记录未清理，请核对工作区权限')
    }
  }
}
