import {proxyLabel} from './proxy.js'

const pct=new Intl.NumberFormat('zh-CN',{maximumFractionDigits:1})
const counts=new Intl.NumberFormat('zh-CN',{notation:'compact',maximumFractionDigits:2})
const when=value=>new Date(value).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false})
function remaining(q) {
  if(q?.unlimited) return '不限量'
  if(q?.estimatedReset) return '预估 100%'
  const n=q?.remainingPercent
  if(n==null)return '额度待更新'
  return '剩余 '+(n>0&&n<.1?'<0.1':pct.format(n))+'%'
}

const tokenCounts=new Intl.NumberFormat('zh-CN',{notation:'compact',maximumSignificantDigits:15})
function officialLabel(label) {
  const match=/^(\d+(?:\.\d+)?)%\s+used\s+\((\d+(?:\.\d+)?)\s*([KMBT]?)\s+tokens?\s+left\)$/i.exec(label)
  if(!match)return label
  const [,used,value,unit]=match
  const tokens=Number(value)*({'':1,K:1e3,M:1e6,B:1e9,T:1e12})[unit.toUpperCase()]
  if(!Number.isFinite(tokens))return label
  const left=tokenCounts.formatToParts(tokens).map(p=>p.type==='compact'?' '+p.value:p.value).join('')
  return '已使用 '+used+'% · 剩余 '+left+'词元'
}

// 只翻译官网明确给出的词元口径，不从原始余额推导词元数。
export function extraLines(q) {
  if(q?.extraLabel)return [['额外额度',officialLabel(q.extraLabel)]]
  if(q?.extraBalance==null && q?.extraTotal==null)return []
  const balance=q.extraBalance==null?'剩余未知':'剩余 '+counts.format(q.extraBalance)
  const total=q.extraTotal==null?'总量未知':'总量 '+counts.format(q.extraTotal)
  const raw=balance+' / '+total
  if(q.extraUsedPercent==null)return [['额外额度',raw+'（接口原值）']]
  return [['额外额度','已使用 '+pct.format(q.extraUsedPercent)+'%'],['接口原值',raw]]
}

export function accountCards({node,action,icon,signal,phases,control,edit,lock}) {
  // 列表重绘时替换对应卡片的回调，单独切换和统一收起共用同一套状态。
  const expanded=new Map()
  document.addEventListener('click',e=>{
    if(!expanded.size||e.target.closest('.account,dialog,[role="menu"]'))return
    for(const expand of expanded.values())expand(false)
  },{capture:true})
  return function cardFor(alias,n,{state,pending,failures}) {
    const info=state.accountInfo?.find(a=>a.alias===alias)
    const q=info?.quota
    const current=state.alias===alias
    const task=state.tasks?.find(item=>item.alias===alias)
    const phase=task?.phase??(current?state.phase:'idle')
    const card=node('article','account'+(phase==='ready'?' live':''))
    const identity=node('div','identity')
    const avatar=node('div','avatar')
    avatar.dataset.color=String(n%4)
    avatar.append(icon('person'))
    const copy=node('div','copy')
    const title=node('div','account-title')
    const toggle=action(alias,'details-'+alias,()=>expand(!expanded.has(alias)))
    toggle.className='account-toggle'
    const heading=node('h2')
    heading.append(toggle)
    title.append(heading)
    if(info?.signingIn)title.append(signal('connecting','登录中'))
    else if(info?.needsLogin)title.append(signal('review','需重新登录'))
    else if(info?.busy)title.append(signal(phase,phase==='retrying'?'重连中':'制作中'))
    else if(phase!=='idle')title.append(signal(phase,phase==='ready' && state.controlActive?'跟踪中':phases[phase]))
    const quota=node('div','quota-line')
    const plan=q?.planType==='FREE'?'免费版':q?.planType==='PAID'?'付费版':q?.planType
    const status=q?.stale&&q.checkedAt&&(q.unlimited||q.remainingPercent!=null)?'上次'+remaining(q):remaining(q)
    quota.append(node('span','',[plan,status].filter(Boolean).join(' · ')))
    if(q?.remainingPercent!=null){
      const meter=node('span','quota-meter')
      meter.setAttribute('aria-hidden','true')
      const fill=node('span')
      fill.style.width=q.remainingPercent+'%'
      meter.append(fill)
      if(q.stale)meter.classList.add('stale')
      quota.append(meter)
    }
    copy.append(title,quota)
    identity.append(avatar,copy)
    const buttons=node('div','actions')
    const stop=['ready','retrying'].includes(phase)
    const key='acct-'+alias
    const text=pending===key?(stop?'断开中…':'连接中…'):stop?'断开':phase==='error'?'重试':state.alias?'切换':'连接'
    const button=action(text,key,()=>control(key,{action:stop?'disconnect':'connect',alias}),
      !!pending || !!state.controlActive || !!info?.busy || phase==='connecting' || !!info?.signingIn || (!!info?.needsLogin&&!stop))
    button.dataset.menuAction=text
    if(info?.signingIn)button.title='请等待登录完成'
    else if(info?.needsLogin)button.title='请在账号管理中重新登录'
    if(state.controlActive||info?.busy)button.title='任务查询中，暂停查询后可切换'
    const menu=action('•••','manage-'+alias,()=>edit('edit',alias))
    menu.setAttribute('aria-label','管理 '+alias)
    menu.dataset.menuAction='管理账号'
    menu.className='manage'
    lock(menu,current,info)
    buttons.append(button,menu)
    card.append(identity,buttons)
    const error=failures.get(key)||(current&&state.issue)
    if(error)card.append(node('p','error',error))
    const detail=node('div','account-detail')
    detail.id='account-detail-'+n
    toggle.setAttribute('aria-controls',detail.id)
    function line(a,b) {
      const row=node('div','quota-detail')
      row.append(node('span','',a),node('span','',b))
      detail.append(row)
    }
    if(q?.usedPercent!=null&&!q.estimatedReset)line('订阅额度','已使用 '+pct.format(q.usedPercent)+'%')
    if(q?.resetAt)line('重置时间',when(q.resetAt))
    for(const pair of extraLines(q))line(...pair)
    if(q?.checkedAt)line('上次实查',when(q.checkedAt))
    if(q?.error)detail.append(node('p','quota-stale',q.error))
    line('网络',info?.proxyName||proxyLabel(info?.proxyMode))
    if(phase==='ready'&&state.lastSeen)line('最近响应',when(state.lastSeen))
    const config=node('div','account-config')
    for(const [kind,label] of [['rename','改名'],['login','重新登录'],['proxy','代理设置']]){
      const item=action(label,kind+'-'+alias,()=>edit(kind,alias))
      lock(item,current,info)
      config.append(item)
    }
    if(!menu.disabled)detail.append(config)
    card.append(detail)
    card.onclick=e=>{
      if(!e.target.closest('button,.account-detail') && !window.getSelection()?.toString())toggle.click()
    }
    function expand(on) {
      if(on)expanded.set(alias,expand)
      else expanded.delete(alias)
      toggle.setAttribute('aria-expanded',String(on))
      toggle.dataset.menuAction=on?'收起详情':'展开详情'
      detail.hidden=!on
    }
    expand(expanded.has(alias))
    return card
  }
}
