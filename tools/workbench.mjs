import { enterWorkspace } from '../server/paths.mjs'
import { existsSync,readFileSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { serverState,withWorkbench,request,run } from './muse_job.mjs'
import { context } from '../server/guide.mjs'
import { annotate, detail } from '../server/projects.mjs'
import { review } from '../server/frames.mjs'
import { directory } from '../server/runs.mjs'
import { explanation } from '../server/desk.mjs'
import { VideoError } from '../server/video.mjs'

enterWorkspace()
const root = resolve('runs')
const [cmd,name,arg,scope,at] = process.argv.slice(2)
const read = file => readFileSync(file,'utf8').replace(/^\uFEFF/,'')
// 这里只公开别名和套餐快照，不回显库内标识、代理或整个后台状态。
function usage({alias,quota:q,needsLogin},live=false) {
  const source=!q?'unknown':q.error||q.stale?'stale':q.estimatedReset?'estimated':live?'live':'cached'
  return {alias,source,needsLogin,planType:q?.planType,unlimited:q?.unlimited,
    remainingPercent:q?.remainingPercent,checkedAt:q?.checkedAt,resetAt:q?.resetAt,
    extraLabel:q?.extraLabel,error:q?.error||undefined}
}
async function main() {
  if (!cmd || cmd === 'help') return { handbook:'handbook/README.md', commands:'env context accounts quota inspect session submit resume recover review report feedback export adopt' }
  if(cmd==='env'){
    const {environment,mediaTools}=await import('../server/environment.mjs')
    if(!name)return environment()
    if(name==='install')return mediaTools.install()
    if(name==='use'&&arg)return mediaTools.use(resolve(arg))
    if(name==='auto')return mediaTools.auto()
    throw new VideoError('用法：agent.cmd env [install | use 目录 | auto]')
  }
  if (cmd === 'accounts' || cmd === 'quota') {
    if (cmd==='quota' && !name?.trim())throw new VideoError('请指定一个账号别名')
    const current=await serverState(true)
    async function query(){
      if(cmd==='quota')return usage(await request('/api/control',{action:'quota',alias:name.trim()}),true)
      const state=current || await serverState()
      return {accounts:state.accounts,connected:state.phase==='ready'?state.alias:null,active:state.active,
        usage:state.accountInfo?.map(item=>usage(item))}
    }
    return current?query():withWorkbench(null,query)
  }
  if (cmd === 'context') return context(root,name)
  const dir = directory(root,name)
  switch (cmd) {
    case 'inspect': return detail(root,name)
    case 'session': {
      const state=await serverState()
      return withWorkbench(state,()=>request('/api/production-session',{name}))
    }
    case 'submit':
    case 'recover':
    case 'resume': {
      const sent = existsSync(join(dir,'receipt.json'))
      if (cmd==='submit') {
        if (sent) throw new VideoError('已有回执，请用 resume 续查')
        if (!arg) throw new VideoError('缺少发包清单')
        const plan = JSON.parse(read(arg))
        if (!plan.title || !plan.request || !plan.prompt || !Array.isArray(plan.inputs))
          throw new VideoError('请提供 title、request、prompt 与 inputs')
        if (!read(plan.prompt).trim() || read(plan.prompt).includes('【替换成完整英文')) throw new VideoError('请先完成发包稿')
      } else if (!sent) throw new VideoError('没有回执，无法续查')
      const result=await run(cmd,dir,arg)
      return {...result,next:result.status==='downloaded'?'review':'inspect'}
    }
    case 'review': return review(root,name)
    case 'report': return (await import('../server/review-report.mjs')).report(root,name,arg)
    case 'feedback': return annotate(root,name,{text:arg,scope,time:at===undefined?null:Number(at)})
    case 'export': return (await import('../server/media.mjs')).exportGif(root,name,arg?JSON.parse(read(arg)):{})
    case 'adopt': return (await import('../server/media.mjs')).adopt(root,name,Number(arg))
    default: throw new VideoError('请读 handbook/README.md')
  }
}
try {console.log(JSON.stringify(await main(),null,['submit','recover','resume'].includes(cmd)?0:2))}
catch(e) {
  console.error(e.code==='ENOENT' ? '输入文件不存在' : e instanceof SyntaxError ? 'JSON 格式错误' : explanation(e))
  process.exitCode=1
}
