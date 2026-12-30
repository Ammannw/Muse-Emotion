import { existsSync, openAsBlob, readFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { publishedPort, workspaceId } from '../server/connection/endpoint.mjs'
import { explanation } from '../server/desk.mjs'
import { acquireService, verifyService } from '../server/connection/service.mjs'
import { VideoError } from '../server/video.mjs'
import { pending } from '../server/runs.mjs'

export { proxyEndpoint } from '../server/studio.mjs'
export { startVideoSession, matchTurn, inspect } from '../server/video.mjs'

let url

export async function request(path, body) {
  const options = { redirect: 'error', headers: { 'X-Muse-Video': '1', 'X-Muse-Workspace': workspaceId() } }
  if (body) {
    options.method = 'POST'
    if (body instanceof FormData) options.body = body
    else {
      options.body = JSON.stringify(body)
      options.headers['Content-Type'] = 'application/json'
    }
  }
  const res = await fetch(url + path, options)
  if ((path==='/api/jobs/free'||path==='/api/jobs/deliver') && res.status===404)
    throw new VideoError('请升级并重新打开工作台，旧版不支持仅用免费额度，未自动改用普通提交')
  const data = await res.json()
  if (!res.ok && data.code==='REFERENCE_CHECK')
    throw new VideoError('尚未发送给 Muse。'+data.error+' 核对无误后，可在清单中加入 '+JSON.stringify({referenceChecked:data.error})+' 中的字段，再执行原命令。')
  if (!res.ok) throw new VideoError(data.error || '工作台请求失败')
  return data
}

export async function serverState(refresh=false) {
  // 未登记时只探测显式指定的端口，避免请求其他程序占用的默认端口。
  const port = publishedPort(process.cwd()) ?? Number(process.env.MUSE_VIDEO_PORT || 0)
  if (!port) return null
  url = 'http://127.0.0.1:' + port
  let identity
  try {
    identity=await request('/api/identity')
  } catch (e) {
    if (e.cause?.code === 'ECONNREFUSED') return null
    throw e
  }
  verifyService(identity)
  return {...await request(refresh ? '/api/state?refresh=1' : '/api/state'),shared:identity.shared}
}

// 脚本只使用现有服务或登记自己的服务。桌面中途打开时接管使用期，避免重复取锁。
export async function withWorkbench(state,fn) {
  if(state&&!state.shared)return fn(url)
  const service=await acquireService({prewarm:false})
  url=service.url
  try{return await fn(url)}
  // 释放本次 CLI 租约即可。后台服务在有未完成任务时由监督器继续托管，
  // 避免命令退出把原任务直接关闭成暂停。
  finally{await service.close({wait:false})}
}

// 进度只写 stderr，供脚本读取的 stdout 仍是原结果。只输出受信文案，不转发会话和账号信息。
function progress() {
  let last, since, notified, received=false
  return (status, state, stopped=false) => {
    let message
    const downloading=state?.stage==='download' && !stopped
    if (!received && (downloading || ['received','no_video','downloaded'].includes(status))) {
      received=true
      console.error('Muse 已收件')
    }
    if (stopped) {
      if (status==='downloaded') return console.error('原片已下载')
      const reason=new Map([
        ['paused','查询已暂停'], ['failed','制作失败'], ['unknown','结果未知'], ['exhausted','额度用尽'],
        ['review','原片待核对'], ['missing','原片缺失'], ['invalid','本地记录异常']
      ]).get(status) ?? '未确认取片'
      return console.error(reason+'，本地已停止跟踪，请核对原任务，勿重复提交')
    }
    if (status==='verifying') message='核查原会话与迟到附件'
    else if (state?.phase==='retrying') {
      const issue=String(state.issue||'')
      if (downloading && issue.includes('超时')) message='视频下载超时，正在重连原会话'
      else if (issue.includes('视频传输中断') || issue.includes('视频下载连接中断')) message='视频传输中断，正在重连原会话'
      else if (issue.includes('会话回查超时')) message='会话回查超时，正在重连原会话'
      else if (issue.includes('Muse 工作区暂不可用')) message='Muse 工作区暂不可用，正在重连原会话'
      else if (issue.includes('协议桥接进程中断')) message='协议桥接进程中断，正在重连原会话'
      else message='连接中断，正在重连原会话'
    }
    else if (downloading) {
      const {bytes,total}=state.transfer||{}
      message=total ? '正在下载原片 '+Math.floor(bytes*10/total)*10+'%' : '正在下载并核对附件'
    }
    else if (status==='no_video') message='已有回复，等待附件。可查看制作会话核对工具结果，勿重复提交'
    else if (status==='received') message='等待 Muse 回片'
    else message='正在核对收件'
    const now=Date.now()
    if (message!==last) {
      last=message
      since=notified=now
      console.error(message)
    } else if (now-notified>=30_000) {
      notified=now
      console.error(message+'，状态已持续 '+Math.floor((now-since)/1000)+' 秒')
    }
  }
}

async function remote(action, dir, plan) {
  let name = basename(dir)
  const track=!['fetch','send'].includes(action)
  let result
  if (track) console.error(plan?'正在提交制作请求':action==='recover'?'正在核查原会话，确认后继续制作':'正在续查原会话')
  if (!plan) result = await request('/api/control', { action: action==='recover'?'recover':'resume', name, background:track })
  else {
    const form = new FormData()
    form.set('name', name)
    form.set('alias', plan.alias || '')
    form.set('mode','agent')
    if(plan.referenceChecked)form.set('referenceChecked',plan.referenceChecked)
    for (const key of ['request','character','parent']) if (plan[key]) form.set(key,plan[key])
    if (plan.fork) form.set('fork','1')
    form.set('title', plan.title || name)
    form.set('prompt', readFileSync(plan.prompt, 'utf8'))
    for (const f of plan.inputs) {
      form.append('files', await openAsBlob(f.path, { type: f.mime }), f.name)
      form.append('roles', f.role || '')
    }
    // 独立入口让旧版服务拒绝此请求，避免忽略限制后按普通任务发出。
    const route = action==='submit' && !plan.singleAttempt ? '/api/jobs/deliver' :
      action==='submit'||plan.freeOnly===true ? '/api/jobs/free' : '/api/jobs'
    result = await request(route, form)
    if (action === 'send') {
      await sleep(3500)
      const state = await request('/api/state')
      return state.jobs.find(j => j.name === name) ?? result
    }
  }
  if (!track) return result
  let update=progress()
  if (result.name && result.name!==name) {
    name=result.name
    console.error('已新开版本，正在跟踪 '+name)
  }
  if (pending.has(result.status)) update(result.status)
  for (;;) {
    const state = await request('/api/state')
    // 只跟随本次实际替换的任务，不能把并行的无关任务误作本次回片。
    const seen=new Set([name])
    const tracking=()=>state.activeTasks?.includes(name) ?? (state.active===name)
    while(!tracking() && (action==='submit'||action==='recover')) {
      const next=state.jobs.find(j=>j.replaces===name && !seen.has(j.name))
      if(!next)break
      name=next.name
      seen.add(name)
      update=progress()
      console.error('已新开版本，正在跟踪 '+name)
    }
    const job=state.jobs.find(j=>j.name===name) ?? result
    const current=state.tasks?.find(item=>item.name===name) ?? (state.tasks ? {} : state)
    if (!tracking()) {
      update(job.status,current,true)
      if (current.phase === 'error' && current.issue) throw new VideoError(current.issue)
      return job
    }
    update(job.status==='failed'||job.status==='exhausted'?'verifying':job.status,current)
    await sleep(2000)
  }
}

export async function run(action, folder, manifest) {
  const service = await serverState()
  if (['connect', 'disconnect', 'status', 'pause'].includes(action)) {
    if (!service) throw new VideoError('请先启动工作台')
    if (action === 'status') return console.log(JSON.stringify(service))
    return console.log(JSON.stringify(await request('/api/control', { action, name: folder, alias: folder })))
  }
  if (!folder || !['send','run','fetch','submit','resume','recover'].includes(action))
    throw new VideoError('用法 node tools/muse_job.mjs send|run|fetch runs/任务目录 [briefs/任务.json]')
  const dir = resolve(folder)
  if (dirname(dir) !== resolve('runs')) throw new VideoError('工作台任务请使用 runs 下的一级目录')
  const sent = existsSync(join(dir, 'receipt.json'))
  if (['recover','resume'].includes(action)&&!sent)throw new VideoError('未找到原任务回执')
  if (['send','submit'].includes(action) && sent) throw new VideoError('已有回执，只能用 fetch 或 run 续查')
  let plan
  if (action !== 'fetch' && !sent) {
    if (!manifest) throw new VideoError('新任务需要制作清单')
    plan = JSON.parse(readFileSync(manifest, 'utf8').replace(/^\uFEFF/,''))
    if (action==='submit' && plan.alias===undefined)plan.alias=''
    if (typeof plan.alias!=='string'||(!plan.alias.trim() && action!=='submit'))throw new VideoError('外部提交须指定账号别名')
    plan.alias=plan.alias.trim()
    if (Object.hasOwn(plan,'singleAttempt') && typeof plan.singleAttempt!=='boolean')throw new VideoError('singleAttempt 必须为 true 或 false')
    if (Object.hasOwn(plan,'freeOnly') && typeof plan.freeOnly!=='boolean') throw new VideoError('freeOnly 必须为 true 或 false')
    plan.mode='agent'
    plan.rule=process.env.MUSE_VIDEO_RULE
  }
  const result = await withWorkbench(service,()=>remote(action,dir,plan))
  if (!result) throw new VideoError('未找到任务，请核对本地回执')
  const { status, message } = result
  if (status === 'unconfirmed') process.exitCode = 3
  else if (['invalid', 'review', 'paused', 'missing'].includes(status)) process.exitCode = 1
  else if (status !== 'downloaded' && !(action === 'send' && ['received', 'no_video'].includes(status))) process.exitCode = 2
  return {action,name:result.name||basename(dir),status,message}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const {enterWorkspace,program}=await import('../server/paths.mjs')
  // 从程序目录启动时跟随设置，外部调用方显式指定的工作区继续生效。
  if(resolve(program)===process.cwd())enterWorkspace()
  run(...process.argv.slice(2)).then(result=>{if(result)console.log(JSON.stringify(result))}).catch(e => { console.error(explanation(e)); process.exitCode = 1 })
}
