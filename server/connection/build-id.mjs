import {createHash} from 'node:crypto'
import {readFileSync,readdirSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'

const root=fileURLToPath(new URL('../../',import.meta.url))
export const version=JSON.parse(readFileSync(join(root,'package.json'),'utf8')).version

// 以实际运行的服务、协议桥和命令入口为准。检出时换行符变化不改变构建身份。
export function fingerprint(base){
  const files=readdirSync(join(base,'server'),{recursive:true})
    .filter(name=>name.endsWith('.mjs')).map(name=>'server/'+name.replaceAll('\\','/'))
  files.push('tools/muse_job.mjs','tools/workbench.mjs','tools/session_bridge.py','tools/video_stream.py','tools/quota_read.py')
  const hash=createHash('sha256')
  for(const name of files.sort()){
    const source=readFileSync(join(base,name),'utf8').replaceAll('\r\n','\n')
    hash.update(name).update('\0').update(source).update('\0')
  }
  return version+'-'+hash.digest('hex').slice(0,24)
}
export const buildId=fingerprint(root)
