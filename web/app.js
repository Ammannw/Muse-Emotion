import { exportsPanel, records } from './collection/records.js'
import { sessionViewer } from './collection/production-session.js'
import { workspaceFetch } from './workspace.js'
import {setupEnvironment} from './environment.js'
import { mountComposer } from './compose.js'
import {mountCharacters} from './creation/characters.js'
import {mountDirectory} from './directory.js'
import { ask } from './dialog.js'
import { mountCutter } from './cutter.js'
import { revision } from './revision.js'
import { setupAccounts, setupProxySettings } from './accounts.js'
import { mountCollection } from './collection/library.js'
import { installMenus, notice } from './collection/menu.js'
const $ = s => document.querySelector(s)
const grid = $('#grid')
const paths = {
  close: 'M6 6l12 12M6 18 18 6',
  person: 'M12 13a5 5 0 1 0 0-10 5 5 0 1 0 0 10M3.8 21c1-8 15.4-8 16.4 0',
  wait: 'M12 3a9 9 0 1 0 0 18 9 9 0 1 0 0-18M12 7v5l3 2',
  movie: 'M15 10l6-4v12l-6-4M6 5h6a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3',
  play: 'M7 4.8a.6.6 0 0 1 .9-.5l11.4 7.2a.6.6 0 0 1 0 1L7.9 19.7a.6.6 0 0 1-.9-.5z'
}
const phases = { local: '本地模式', idle: '', ready: '已连接', connecting: '连接中', retrying: '重连中', error: '连接异常' }
const labels = {
  unsent:'未提交', unchecked: '未取回', unknown: '结果未知', downloaded: '已取回', review: '待核对', paused: '已暂停',
  failed: '生成失败', exhausted: '额度用尽', invalid: '记录异常', missing: '原片缺失',
  unconfirmed: '确认收件中', received: '已收件', no_video: '等待回片', verifying:'正在核查原会话'
}
const tones = {
  ready: 'ok', downloaded: 'ok', connecting: 'work', retrying: 'work', unconfirmed: 'work',verifying:'work',
  received: 'work', no_video: 'work', unknown: 'warn', review: 'warn', exhausted: 'warn',
  invalid: 'error', error: 'error', failed: 'error', missing: 'error'
}
let libraryIssues=[]
let state, view = 'home', signature, pending, sequence = 0, projects = [], characters = []
const failures = new Map()

function node(tag, css, text) {
  const e = document.createElement(tag)
  if (css) e.className = css
  if (text) e.textContent = text
  return e
}
function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  const path = document.createElementNS(svg.namespaceURI, 'path')
  path.setAttribute('d', paths[name])
  svg.append(path)
  return svg
}
function signal(status, text) {
  const row = node('span', 'signal')
  row.dataset.tone = tones[status] || ''
  row.append(node('i'), document.createTextNode(text))
  return row
}
function action(text, key, fn, disabled = false) {
  const button = node('button', '', text)
  button.disabled = disabled
  button.dataset.key = key
  button.onclick = () => fn(button)
  return button
}
function showMessage(el, text = '') {
  el.textContent = text
  el.hidden = !text
}
function warningList(items){
  return items.map(({path,line,message})=>node('li','',[path+(line?' · 第 '+line+' 行':''),message].join(' · ')))
}
function catalogWarnings(items){
  const panel=$('#catalog-warning')
  const key=JSON.stringify(items)
  if(panel.dataset.key!==key){
    panel.dataset.key=key
    panel.querySelector('summary').textContent=items.length+' 处作品记录需要检查'
    panel.querySelector('ul').replaceChildren(...warningList(items))
  }
  panel.hidden=!items.length||!['home','tasks'].includes(view)
}
function renderTaskList() {
  const panel = $('#task-list')
  const items = $('#task-items')
  if (!panel || !items) return
  const tasks = state?.tasks || []
  panel.hidden = view !== 'home' || !tasks.length
  items.replaceChildren()
  for (const task of tasks) {
    const row = node('div','task-row')
    const copy = node('div','task-copy')
    copy.append(node('strong','',task.alias || task.name),
      node('small','',task.stage === 'download' ? waitingLabel(task.name,'received') :
        (task.issue || (task.phase === 'retrying' ? '正在重连' : '正在跟踪原会话'))))
    const pause = action('暂停查询','task-pause-'+task.name,async button=>{
      button.disabled=true
      button.textContent='暂停中…'
      try { await api('control',{action:'pause',name:task.name}); await refresh() }
      catch(error) { showProblem(error.message); button.disabled=false;button.textContent='暂停查询' }
    })
    row.append(copy,pause)
    items.append(row)
  }
}
function showProblem(text) {
  $('#problem span').textContent = text || ''
  $('#problem').hidden = !text
}
let previousCatalog
async function api(path, body, retry=true) {
  const options = { headers: {} }
  if (body) {
    options.method = 'POST'
    if (body instanceof FormData) options.body = body
    else {
      options.headers['Content-Type'] = 'application/json'
      options.body = JSON.stringify(body)
    }
  }
  const catalog=path==='projects?report=1'
  const cached=catalog && previousCatalog
  if(cached?.etag)options.headers['If-None-Match']=cached.etag
  const res = await workspaceFetch('/api/' + path, options)
  if(cached&&res.status===304)return cached
  const data = await res.json()
  // MEDIA_REQUIRED 只会在本地备料或本地媒体操作中返回。不要重试已提交的生成。
  if(!res.ok && data.code==='MEDIA_REQUIRED' && retry){
    if(await environment.prepare())return api(path,body,false)
    data.error='视频工具尚未就绪，可在「设置 → 关于」中配置。'
  }
  if (!res.ok) throw Object.assign(Error(data.error),{status:res.status,code:data.code,submission:data.submission})
  return catalog?{etag:res.headers.get('etag'),data}:data
}

function media(name) { return '/api/video/' + encodeURIComponent(name) }
function timeText(input) {
  if (!input) return ''
  const d = new Date(input)
  if (Number.isNaN(+d)) return ''
  return d.toLocaleString('zh-CN', { month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', hour12:false })
}
function activeNames() {
  return new Set(state?.activeTasks || (state?.active ? [state.active] : []))
}
function slotAvailable(){
  return activeNames().size < (state?.taskLimit ?? state?.policy?.maxParallel ?? 1)
}
function activeTask(name) {
  return state?.tasks?.find(task => task.name === name)
}

const environment=setupEnvironment(api)
const accountsUI=setupAccounts({api,refresh,node,action,icon,signal,phases,control,failures,notice})
const composer=mountComposer($('#composer'),{api,submitted: async name=>{
  await refresh()
  await openVersion(name,{follow:name})
}})
const proxyPanel=setupProxySettings({container:$('#proxy-settings'),api,refresh,node,action})
composer.mountPrompts($('#prompt-settings'))
const portraits=mountCharacters({api,refresh,composer})
const directory=mountDirectory({api,composer})
if(window.chrome?.webview){
  $('#open-folders').hidden=false
  for(const item of document.querySelectorAll('[data-folder]'))
    item.onclick=()=>window.chrome.webview.postMessage({action:'open-'+item.dataset.folder})
}
$('.settings-tabs').onclick=e=>{
  const tab=e.target.closest('[data-setting]')
  if(!tab)return
  if(tab.dataset.setting==='about')environment.refresh()
  if(tab.dataset.setting==='directory')directory.refresh()
  for(const b of $('.settings-tabs').children)b.setAttribute('aria-pressed',b===tab)
  for(const panel of document.querySelectorAll('[data-pane]'))panel.hidden=panel.dataset.pane!==tab.dataset.setting
}
let selected, selectedState, following, detailSeq = 0
const session=sessionViewer({api,node,action,received:async name=>{
  await refresh()
  if(selected===name)await openVersion(name,{follow:null})
}})
function versionState(project,v){
  return JSON.stringify([v.status,v.message,state?.activeTasks,slotAvailable(),project.versions.map(item=>[item.name,item.status])])
}

function waitingLabel(name,status){
  const task=activeTask(name)
  const taskState=task || (name===state?.active ? state : null)
  if(taskState?.stage==='download'){
    if(taskState.phase==='retrying')return '正在重连'
    const {bytes,total}=taskState.transfer||{}
    if(total && bytes===total)return '核对原片'
    return total?'下载中 · '+Math.floor(100*bytes/total)+'%':'正在下载'
  }
  return labels[status]||'待核对'
}

const library=mountCollection({node,icon,action,signal,labels,media,timeText,api,refresh,render,openVersion,showProblem})
installMenus(showProblem)

function render() {
  for(const id of ['home','tasks','people','settings']) $('#'+id).setAttribute('aria-pressed',id===view || id==='tasks'&&view==='detail')
  $('#studio').hidden=view!=='home'
  $('#browse').hidden=!['tasks','people'].includes(view)
  $('#detail').hidden=view!=='detail'
  $('#preferences').hidden=view!=='settings'
  $('#jobbar').hidden=view!=='tasks'
  $('#accountbar').hidden=view!=='people'
  $('#diagnostics').hidden=view!=='people'
  grid.setAttribute('aria-label',view==='tasks'?'作品':'账号')
  if (!state) return
  renderTaskList()
  catalogWarnings(libraryIssues)
  if(view==='home'){composer.update(state,characters);portraits(characters)}
  accountsUI.update(state)
  proxyPanel.update(state)
  $('#app-version').textContent=state.version||''
  $('#accountbar>span').textContent=state.accounts.length || ''
  const c=$('#connection')
  const allExpired=state.phase==='idle'&&state.accountInfo?.length&&state.accountInfo.every(a=>a.needsLogin)
  const phase=state.phase==='idle' && !state.accounts.length ? 'local' : state.phase
  c.dataset.tone=tones[phase]||''
  c.querySelector('span').textContent=allExpired?'请登录':phase==='ready'?state.alias:phases[phase]
  c.hidden=phase==='idle' && !allExpired
  c.title=phase==='local'?(state.issue||'添加账号'):[state.alias,phases[phase]].filter(Boolean).join(' · ')
  if (allExpired) c.title='请在账号页重新登录'
  if(view==='settings')return
  if(view==='detail'){
    const waiting=$('#detail .waiting[data-task]')
    if(waiting)waiting.textContent=waitingLabel(waiting.dataset.task,waiting.dataset.status)
  }
  const next=JSON.stringify([view,library.query(),view==='people'?null:previousCatalog?.etag||projects,pending,[...failures],state.accounts,state.accountInfo,state.alias,state.phase,state.active,state.activeTasks,state.tasks,state.taskLimit,state.deliveryRoot,state.issue,view==='people'?state.lastSeen:null])
  if(next===signature) return
  signature=next
  if (view==='detail') {
    const project=projects.find(p=>p.versions.some(v=>v.name===selected))
    const v=project?.versions.find(x=>x.name===selected)
    if(!v)return
    // 只有正跟随的一轮制作可以自动跳到下一版。手选版本、暂停和收起都会结束跟随。
    if(project.archivedAt||v.status==='paused')following=null
    const latest=following&&project.versions.findLast(x=>x.deliveryRoot===following)
    if(latest&&latest.name!==selected)openVersion(latest.name,{follow:following})
    else if(selectedState!==versionState(project,v))openVersion(selected,{follow:following})
    return
  }
  if(view==='home')return
  const items=view==='tasks'?library.list(projects,state):accountsUI.list({pending})
  const focused=grid.contains(document.activeElement)&&document.activeElement.dataset.key
  grid.replaceChildren(...items)
  if(focused) Array.from(grid.querySelectorAll('button')).find(b=>b.dataset.key===focused)?.focus({preventScroll:true})
  showMessage($('#empty'),items.length?'':view==='tasks'?library.empty():
    state.offline?'':'添加账号后即可使用 Muse')
}

let cleanup
async function openVersion(name,{follow}={}) {
  const token=++detailSeq
  const host=$('#detail')
  try {
    const d=await api('projects?name='+encodeURIComponent(name))
    if(token!==detailSeq) return
    cleanup?.()
    cleanup=null
    const {project:p,version:v}=d
    selected=v.name
    selectedState=versionState(p,v)
    following=follow===undefined ? (activeNames().has(name) ? v.deliveryRoot||activeTask(name)?.deliveryRoot||name : null) : follow
    view='detail'
    render()
    const row=node('div','toolbar')
    row.append(action('‹  作品','back',()=>{library.focus(projects.find(item=>item.id===p.id));switchView('tasks')}),node('h1','',p.title))
    const pick=node('select','versions')
    pick.setAttribute('aria-label','作品版本')
    for (const ver of p.versions) pick.add(new Option([ver.number,ver.label,labels[ver.status]||'待核对'].filter(Boolean).join(' · '),ver.name))
    pick.value=v.name
    pick.onchange=()=>openVersion(pick.value,{follow:null})
    row.append(pick,node('span','spacer'))
    host.replaceChildren(row)
    const area=node('div','focus')
    const options=node('div','options')
    const status=node('div','heading')
    const active=activeNames().has(v.name)
    status.append(signal(v.status,labels[v.status]||'待核对'),node('span','meta',v.alias))
    let resume
    if(!['unsent','invalid','downloaded'].includes(v.status) && v.mode!=='import'){
      const button=action(active?'暂停查询':'续查','resume',async()=>{
        button.disabled=true
        following=null
        try {await api('control',{action:active?'pause':'resume',name,background:true});await refresh();if(selected===name)await openVersion(name,{follow:null})}
        catch(e){showProblem(e.message);button.disabled=false}
      },state?.phase==='local'||!slotAvailable()&&!active)
      if(!active)resume=button
      button.title=state?.phase==='local'?state.issue:active?'暂停本机查询':'核对原会话并取回迟到附件'
      status.append(button)
    }
    if (v.status!=='downloaded') options.append(status)
    if(active){
      const abandon=action('放弃跟踪','abandon',async b=>{
        if(!await ask('停止本机跟踪并归档？','云端任务可能继续，之后仍可在原作品续查。','放弃跟踪',{danger:true}))return
        following=null
        b.disabled=true
        try{
          await api('control',{action:'pause',name})
          await api('notes',{name,kind:'archive',archived:true})
          await refresh()
          switchView('home')
        }catch(error){showProblem(error.message);b.disabled=false}
      })
      const abandonRow=node('div','abandon')
      abandonRow.append(abandon)
      options.append(abandonRow)
    }
    if(v.message)options.append(node('p',active?'meta':'error',v.message))
    if(d.canRecover&&!active&&slotAvailable()){
      const recover=action('继续制作','recover',async b=>{
        if(!await ask('继续制作？','先核查原会话。如仍未收到视频，自动换号并制作新版本。','继续制作'))return
        if(selected!==name||!b.isConnected)return
        b.disabled=true
        if(resume)resume.disabled=true
        b.textContent='正在核查…'
        try{
          const next=await api('control',{action:'recover',name})
          await refresh()
          if(selected===name)await openVersion(next.name,{follow:name})
        }catch(e){
          showProblem(e.message)
          b.disabled=false
          if(resume)resume.disabled=false
          b.textContent='继续制作'
        }
      },state?.phase==='local')
      recover.title='先核查原会话，确认无片后换号另开新版'
      recover.className='primary'
      options.append(recover)
    }
    if(v.hasVideo && v.status==='downloaded') {
      const video=node('video','source')
      video.src=media(name);video.muted=true;video.controls=true;video.loop=true
      area.append(video)
    } else {
      const waiting=node('div','waiting',waitingLabel(name,v.status))
      waiting.dataset.task=name
      waiting.dataset.status=v.status
      area.append(waiting)
    }
    const wrap=node('div','workspace')
    const side=node('aside','output')
    side.append(options)
    wrap.append(area,side)
    host.append(wrap)
    records(host,d,{node,action,icon,timeText})
    const onExport=exportsPanel(side,d,{node,action,api,showProblem,refresh,load:record=>cleanup?.load(record)})
    const video=area.querySelector('video')
    const revise=async fork=>{
      if (await composer.revise(d,fork)) { switchView('home'); composer.focus() }
    }
    if(d.hasReceipt)row.append(action('制作会话','production-session',()=>{
      video?.pause()
      session.open(d,resume,revise)
    }))
    session.update(name,resume,revise)
    revision({host,row,video,d,api,refresh,media,revise})
    library.detail(d,row)
    if(video) cleanup=mountCutter({name,area,options,video,api,detail:d,refresh:onExport})
    scrollTo(0,0)
  } catch(e){showProblem(e.message)}
}

async function refresh(reloadAccounts = false) {
  const id = ++sequence
  try {
    const accountState=api(view==='home'&&composer.needsJobs?'state'+(reloadAccounts?'?refresh=1':''):'state?brief=1'+(reloadAccounts?'&refresh=1':'')).catch(e=>
      e.code==='STUDIO_MISSING' ? {accounts:[],phase:'local',issue:e.message} :
        {accounts:[],phase:'error',issue:e.message,offline:true})
    const [next,all,names]=await Promise.all([accountState,
      view==='tasks'||view==='detail'?api('projects?report=1'):null,
      view==='home'?api('characters'):characters])
    if (id !== sequence) return
    state = next
    if(all){
      previousCatalog=all
      projects=all.data.projects
      libraryIssues=all.data.warnings
    }
    characters=names
    $('#add').disabled=false
    showProblem(next.offline?next.issue:null)
    render()
  } catch (e) {
    if (id !== sequence) return
    showProblem(e.message)
    $('#connection').hidden = false
    $('#connection span').textContent = '不可用'
    $('#connection').title = '查看账号'
    $('#connection').dataset.tone = 'error'
    $('#add').disabled = true
    if (!state) showMessage($('#empty'))
  }
}
async function control(key, body) {
  if (pending) return
  pending = key
  failures.clear()
  render()
  try { await api('control', body) }
  catch (e) { failures.set(key, e.message) }
  finally { pending = null; await refresh() }
}
function switchView(name) {
  detailSeq++
  cleanup?.()
  cleanup=null
  $('#detail').replaceChildren()
  selected=null
  following=null
  view = name
  scrollTo(0,0)
  failures.clear()
  render()
  if (name === 'people') $('#diagnostics').open=false
  refresh(name==='people')
}

$('#diagnostics').ontoggle=async()=>{
  if(!$('#diagnostics').open)return
  const host=$('#diagnostics div')
  try {
    const {groups,warnings,recent}=await api('diagnostics?report=1')
    const table=node('table')
    const head=node('tr')
    for(const key of ['本机账号','任务','已取回','结果未知','连接','提交','核对','生成','下载','其他'])
      head.append(node('th','',key))
    table.append(head)
    for(const g of groups){
      const tr=node('tr')
      for(const val of [g.alias,g.tasks,g.video,g.unknown,g.connection,g.submit,g.check,g.generate,g.download,g.other])
        tr.append(node('td','',String(val||0)))
      table.append(tr)
    }
    host.replaceChildren(table)
    if(warnings.length){
      const list=node('ul','local-warnings')
      list.append(...warningList(warnings))
      host.append(list)
    }
    if(recent.length){
      const list=node('ul','local-events')
      for(const {at,scene,message,stage,operation,code,retryAttempt} of recent){
        const details=[message,stage,operation,code,retryAttempt>0?'第 '+retryAttempt+' 次重连':''].filter(Boolean).join(' · ')
        const row=node('li')
        row.append(node('time','',timeText(at)),node('strong','',scene),node('span','',details))
        list.append(row)
      }
      host.append(list)
    }
  }catch(e){host.textContent=e.message}
}
$('#import').onclick=()=>$('#local').click()
$('#local').onchange=async e=>{
  const file=e.target.files[0]
  if(!file)return
  const form=new FormData()
  form.set('video',file)
  e.target.value=''
  const b=$('#import')
  b.disabled=true
  b.textContent='导入中…'
  try {
    const result=await api('import',form)
    await refresh()
    await openVersion(result.name)
  }catch(err){showProblem(err.message)}
  finally{b.disabled=false;b.textContent='导入视频'}
}
$('#home').onclick=()=>{switchView('home');composer.focus()}
$('#add').onclick=async()=>{if(await composer.newDraft())$('#home').click()}
$('#tasks').onclick=()=>{library.reset();switchView('tasks')}
$('#settings').onclick=()=>switchView('settings')
$('#people').onclick=$('#connection').onclick=()=>switchView('people')
$('#refresh').onclick=()=>refresh(true)
async function poll(firstLoad = false) {
  if (!document.hidden) await refresh(firstLoad)
  setTimeout(poll, state?.activeTasks?.length || state?.active || pending ? 1500 : 5000)
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh() })
poll(true)
