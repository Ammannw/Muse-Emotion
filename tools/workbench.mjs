import { accountDir,enterWorkspace } from '../server/paths.mjs'
import { existsSync,readFileSync,openAsBlob,mkdtempDisposableSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename,extname,join,resolve } from 'node:path'
import { readPlan,agentForm,serverState,withWorkbench,request,run } from './muse_job.mjs'
import {mentions,materialRole} from '../web/creation/materials.js'
import { context,convertMotion,prepare,inputOf,roles } from '../server/guide.mjs'
import { annotate, detail } from '../server/projects.mjs'
import { review } from '../server/frames.mjs'
import { directory,jobs,stageForm,receipt } from '../server/runs.mjs'
import { explanation } from '../server/desk.mjs'
import { VideoError } from '../server/video.mjs'

enterWorkspace()
const root = resolve('runs')
const [cmd,name,arg,scope,at] = process.argv.slice(2)
const read = file => readFileSync(file,'utf8').replace(/^\uFEFF/,'')
// 这里只公开别名和套餐快照，不回显库内标识、代理或整个后台状态。
function usage({alias,quota:q,needsLogin,busy,signingIn},live=false) {
  const source=!q?'unknown':q.error||q.stale?'stale':q.estimatedReset?'estimated':live?'live':'cached'
  return {alias,source,needsLogin,busy,signingIn,planType:q?.planType,unlimited:q?.unlimited,
    remainingPercent:q?.remainingPercent,checkedAt:q?.checkedAt,resetAt:q?.resetAt,
    extraLabel:q?.extraLabel,error:q?.error||undefined}
}
const commands={
  help:'',env:'[install | use 目录 | auto]',context:'[任务名]',status:'',diagnostics:'[任务名]',
  accounts:'',quota:'账号别名',drafts:'',draft:'草稿ID',discussion:'讨论名 [check | send 文字清单.json]',
  plan:'制作清单.json',submit:'新任务名 制作清单.json',inspect:'任务名',session:'任务名 [--cached]',retrieve:'任务名 候选附件key',evidence:'任务名',
  pause:'任务名',resume:'任务名',recover:'任务名',motion:'输入.gif 输出.mp4',import:'本地视频',
  clip:'任务名',preview:'任务名 [剪辑.json]',review:'任务名',report:'任务名 报告文件',
  feedback:'任务名 文字 [范围] [秒数]',export:'任务名 [剪辑.json]',adopt:'任务名 导出序号'
}
function manifest(path){
  if(!path)throw new VideoError('缺少发包清单')
  const plan=readPlan(path,'submit')
  if(!plan.title||!plan.request||!plan.prompt||!Array.isArray(plan.inputs))
    throw new VideoError('请提供 title、request、prompt 与 inputs')
  const text=read(plan.prompt)
  if(!text.trim()||text.includes('【替换成完整英文'))throw new VideoError('请先完成发包稿')
  return plan
}
function tasks(state){
  return {activeTasks:state.activeTasks,taskLimit:state.taskLimit,working:state.working,
    tasks:state.tasks?.map(({name,alias,phase,stage,transfer,retryAt,issue,deliveryRoot})=>
      ({name,alias,phase,stage,transfer,retryAt,issue,deliveryRoot}))}
}
function discussionView({name,alias,status,turns}){
  return {name,alias,status,step:turns.length,turns:turns.map(({text,reply,style})=>({text,reply,style}))}
}
async function main() {
  if(!cmd||cmd==='help')return {handbook:'handbook/README.md',workspace:process.cwd(),commands:Object.keys(commands).join(' '),usage:commands,
    plan:{title:'标题',request:'需求',prompt:'完整稿.txt',inputs:[{name:'角色.png',path:'素材.png',mime:'image/png',role:'角色人设'}]},
    discussion:{step:0,text:'讨论文字',roles:['角色人设']}}
  if(cmd==='status'){
    const state=await serverState()
    if(!state)return {running:false,jobs:jobs(root)}
    return {running:true,phase:state.phase,issue:state.issue,active:state.active,...tasks(state),jobs:state.jobs,usage:state.accountInfo?.map(item=>usage(item))}
  }
  if(cmd==='diagnostics'){
    if(name){
      const {taskDiagnostics}=await import('../server/diagnostics.mjs')
      const row=jobs(root).find(item=>item.name===name)
      const dir=directory(root,name)
      const receiptExists=existsSync(join(dir,'receipt.json'))
      const info=row&&row.status!=='invalid'?detail(root,name):undefined
      const nextActions=[]
      if(info?.version.hasVideo){
        nextActions.push('review','clip')
        if(info.hasReceipt&&!info.actual)nextActions.push('evidence')
      }
      else if(info?.hasReceipt){
        nextActions.push('session')
        if(!row.tracking)nextActions.push('resume')
        if(info.canRecover)nextActions.push('recover')
      }
      return {name,status:row?.status??(receiptExists?'invalid':'unrecorded'),receiptExists,
        tracking:row?.tracking??null,stage:row?.stage,message:row?.message,checked:row?.checked,
        canRecover:!!info?.canRecover,nextActions,...taskDiagnostics(dir)}
    }
    const {diagnostics}=await import('../server/import.mjs')
    const {recentFailures}=await import('../server/diagnostics.mjs')
    const warnings=[]
    return {groups:diagnostics(root,warnings),warnings,recent:recentFailures(root)}
  }
  if(cmd==='drafts'||cmd==='draft'){
    const {listDrafts,readDraft,draftFile}=await import('../server/creation/drafts.mjs')
    if(cmd==='drafts')return listDrafts(root)
    const {id,revision,form}=readDraft(root,name)
    const {job,text,style,source,edited,uncertain,pendingJob,pausedStep}=form
    const {discuss}=await import('../server/creation/discussion.mjs')
    const latest=await discuss(root,{action:'read',name:job})
    const discussion=latest.status==='empty'?form.discussion:latest
    const tokens=mentions(text||'',roles(root).map(c=>c.name))
    const portraits=[...new Set([...(form.portraits||[]),...tokens.map(t=>t.name)])]
    const inputs=form.attachments.map(({name,mime,local,index},i)=>({name,mime,
      role:materialRole(form.attachments[i],i,form.attachments,portraits.length),
      path:local?draftFile(root,id,i,revision).path:inputOf(root,source.name,index).path}))
    return {id,revision,job,text,style,source,portraits,inputs,uncertain,pendingJob,pausedStep,edited:edited?.text,
      alias:form.choice?.alias,producer:form.production?.alias,discussion:discussion&&discussionView(discussion)}
  }
  if(cmd==='plan'){
    const source=manifest(name)
    using temp=mkdtempDisposableSync(join(tmpdir(),'muse-plan-'))
    const form=await agentForm('preview',source)
    const {plan}=await stageForm(temp.path,form)
    plan.freeOnly=true
    await prepare(temp.path,form,plan)
    return {title:plan.title,alias:plan.alias,request:plan.request,parent:plan.parent,fork:plan.fork,character:plan.character,
      singleAttempt:source.singleAttempt===true,prompt:read(plan.prompt),
      inputs:plan.inputs.map(({name,mime,role},i)=>({name,mime,role,originalName:source.inputs[i].name,path:resolve(source.inputs[i].path)}))}
  }
  if(cmd==='motion'){
    if(!name||!arg||extname(name).toLowerCase()!=='.gif'||extname(arg).toLowerCase()!=='.mp4')
      throw new VideoError('用法 agent.cmd motion 输入.gif 输出.mp4')
    if(existsSync(arg))throw new VideoError('输出文件已存在，请另选文件名')
    return {path:await convertMotion(resolve(name),resolve(arg))}
  }
  if(cmd==='import'){
    if(!name)throw new VideoError('请选择本地视频')
    const form=new FormData()
    form.set('video',await openAsBlob(resolve(name)),basename(name))
    return (await import('../server/import.mjs')).importVideo(root,form)
  }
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
        ...tasks(state),usage:state.accountInfo?.map(item=>usage(item))}
    }
    return current?query():withWorkbench(null,query)
  }
  if (cmd === 'context') return context(root,name)
  const dir = directory(root,name)
  switch (cmd) {
    case 'inspect': return detail(root,name)
    case 'pause': {
      const state=await serverState()
      if(!state)throw new VideoError('后台未运行，没有可暂停的跟踪任务')
      return request('/api/control',{action:'pause',name})
    }
    case 'discussion': {
      const {discuss}=await import('../server/creation/discussion.mjs')
      if(!arg||arg==='read')return discussionView(await discuss(root,{name,action:'read'}))
      if(!['check','send'].includes(arg))throw new VideoError('讨论仅支持 read、check 和 send')
      const input={name,action:arg}
      if(arg==='send'){
        if(!scope)throw new VideoError('请提供讨论文字清单')
        const {step,text,roles,style,alias}=JSON.parse(read(scope))
        if(!Number.isSafeInteger(step)||step<0)throw new VideoError('请提供已读讨论轮数 step')
        Object.assign(input,{step,text,roles,style,alias})
      }
      const current=await serverState()
      return withWorkbench(current,async()=>{
        if(input.alias&&input.step===0){
          const state=current||await request('/api/state')
          input.accountKey=state.accountInfo?.find(a=>a.alias===input.alias)?.key
          if(!input.accountKey)throw new VideoError('无法核对讨论账号，请刷新账号列表')
        }
        return discussionView(await request('/api/discussion',input))
      })
    }
    case 'clip':return (await import('../server/media.mjs')).clip(root,name)
    case 'preview': {
      const {preview,previewFile}=await import('../server/media.mjs')
      const {url,...result}=await preview(root,name,arg?JSON.parse(read(arg)):{})
      return {...result,path:previewFile(root,name,new URLSearchParams(url.split('?')[1]).get('key'))}
    }
    case 'evidence': {
      if(!existsSync(join(dir,'original.mp4')))throw new VideoError('请先取回原片，再补取留稿')
      const state=await serverState()
      return withWorkbench(state,()=>request('/api/control',{action:'evidence',name}))
    }
    case 'retrieve': {
      if(!arg)throw new VideoError('请用 session 查看候选附件，再提供对应的 key')
      const state=await serverState()
      return withWorkbench(state,async()=>{
        const result=await request('/api/control',{action:'retrieve',name,candidate:arg})
        if(result.status!=='downloaded')process.exitCode=1
        return {...result,next:result.status==='downloaded'?'review':'diagnostics'}
      })
    }
    case 'session': {
      if(arg==='--cached'){
        const data=receipt(dir)
        const {DatabaseSync}=await import('node:sqlite')
        const {accountKey}=await import('../server/video.mjs')
        const {cachedSession}=await import('../server/production-session.mjs')
        const {local}=await import('../server/video-error.mjs')
        return local('无法读取本地会话缓存',()=>{
          const db=new DatabaseSync(join(accountDir,'fleet.db'),{readOnly:true})
          try{
            const rows=db.prepare('SELECT accountId FROM protocol_chat_cache WHERE sessionId=?').all(data.sessionId)
            const owner=rows.find(r=>accountKey(r.accountId)===data.accountKey)
            if(!owner)throw new VideoError('本机没有匹配原账号的会话缓存')
            return cachedSession({one:(sql,...values)=>db.prepare(sql).get(...values)},owner.accountId,data)
          }finally{db.close()}
        })
      }
      if(arg)throw new VideoError('仅查看本机记录请用 session 任务名 --cached')
      const state=await serverState()
      return withWorkbench(state,()=>request('/api/production-session',{name}))
    }
    case 'submit':
    case 'recover':
    case 'resume': {
      const sent = existsSync(join(dir,'receipt.json'))
      if (cmd==='submit') {
        if (sent) throw new VideoError('已有回执，请用 resume 续查')
        manifest(arg)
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
  const error=e.code==='ENOENT'?'输入文件不存在':e instanceof SyntaxError?'JSON 格式错误':explanation(e)
  if(['submit','recover','retrieve','resume'].includes(cmd)){
    const submission=['not_sent','receipt'].includes(e.submission)?e.submission:'unknown'
    console.error(JSON.stringify({error,action:cmd,name,submission,code:e.code,next:'diagnostics'}))
  }else console.error(error)
  process.exitCode=1
}
