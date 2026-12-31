import {accountCards} from './accounts/cards.js'
import {dispatchSettings} from './accounts/policy.js'
import {accountProxy} from './accounts/proxy.js'
import {login} from './accounts/login.js'
export {setupProxySettings} from './accounts/proxy.js'

export function setupAccounts({api,refresh,node,action,icon,signal,phases,control,failures,notice}) {
  const bar=document.querySelector('#accountbar')
  const tools=node('div','account-tools')
  const add=action('添加账号','account-add',()=>open('add'))
  add.className='primary'
  const settings=dispatchSettings({api,refresh,node,action})
  const policy=action('自动调度','dispatch',()=>settings(state.policy))
  tools.append(policy,add)
  bar.append(tools)
  const sheet=node('dialog','account-sheet')
  sheet.setAttribute('aria-labelledby','account-title')
  document.body.append(sheet)
  const title=node('h2')
  title.id='account-title'
  const form=node('form')
  form.autocomplete='off'
  const close=action('×','cancel',()=>controller?controller.abort():sheet.close())
  close.setAttribute('aria-label','关闭')
  const heading=node('div','toolbar')
  heading.append(title,close)
  sheet.append(heading,form)
  const labels={add:'添加账号',rename:'更改名称',login:'重新登录',proxy:'网络代理',remove:'移除账号'}
  let controller, state
  const connected=()=>state.controlActive||['ready','retrying','connecting'].includes(state.phase)
  sheet.oncancel=e=>{if(controller){e.preventDefault();if(!close.disabled)controller.abort()}}
  sheet.onclose=()=>form.replaceChildren()
  function open(kind,alias='') {
    if (!sheet.open) sheet.showModal()
    form.replaceChildren()
    title.textContent=kind==='edit'?alias:labels[kind]
    if (kind==='edit') {
      for (const key of ['rename','login','proxy','remove']) {
        const b=action(labels[key],key,()=>open(key,alias))
        b.type='button'
        b.className='manage-choice'
        if(key==='remove'&&connected()){
          b.disabled=true
          b.title='请先断开连接再移除账号'
        }
        b.append(node('span','','›'))
        form.append(b)
      }
      return
    }
    if (alias) form.append(node('p','current-alias',alias))
    const field=(key,label,type='text',value='')=>{
      const l=node('label','',label)
      const control=node(type==='select'?'select':'input')
      if (type!=='select') control.type=type
      control.name=key
      control.value=value
      control.required=true
      control.autocomplete=type==='password'?'new-password':'off'
      l.append(control)
      form.append(l)
      return control
    }
    const isLogin=kind==='login'||kind==='add'
    const submit=node('button','primary',isLogin?'打开无痕窗口':'保存')
    submit.type='submit'
    const feedback=node('p','account-feedback','')
    feedback.setAttribute('role','status')
    if(kind==='rename') field('newAlias','新名称','text',alias)
    if(kind==='add') field('alias','账号名称').placeholder='例如 视频创作 A'
    if(kind==='proxy'||isLogin)accountProxy({state,alias,kind,node,field,action,form})
    if(kind==='remove') {
      feedback.textContent='移除本机登录信息后，该账号的旧任务将无法续查。已保存的原片和 GIF 仍会保留。'
      submit.className='destructive'
      submit.textContent='确认移除'
    }
    const footer=node('div','toolbar')
    const cancel=action(alias?'返回':'取消','dismiss',()=>controller?controller.abort():alias?open('edit',alias):sheet.close())
    cancel.type='button'
    footer.append(cancel,submit)
    const recheck=node('button','primary','重新检查')
    recheck.type='button'
    recheck.hidden=true
    if(isLogin)footer.append(recheck)
    form.append(feedback,footer)
    form.querySelector('input:not(:disabled),select')?.focus()
    form.onsubmit=async e=>{
      e.preventDefault()
      if(controller||kind==='edit'||!submit.isConnected)return
      const input=Object.fromEntries(new FormData(form))
      if(input.mode==='keep')delete input.mode
      if(alias) input.alias=alias
      input.action=kind
      controller=new AbortController()
      submit.disabled=true
      const original=cancel.textContent
      submit.hidden=isLogin
      if(isLogin)cancel.textContent='取消登录'
      cancel.disabled=close.disabled=!isLogin
      feedback.classList.remove('error')
      feedback.textContent=isLogin?'正在打开无痕窗口…':'处理中…'
      const fields=Array.from(form.querySelectorAll('input:enabled,select:enabled,.account-row button:enabled'))
      for(const field of fields)field.disabled=true
      try {
        const result=isLogin?await login(input,{signal:controller.signal,api,feedback,recheck,cancel}):await api('accounts',input)
        sheet.close()
        if(isLogin) {
          failures.delete('acct-'+input.alias.trim())
          notice(result.message)
        }
      } catch(err) {
        feedback.classList.add('error')
        feedback.textContent=controller.signal.aborted?'已请求取消。若已开始保存，请以账号列表为准。':err.message
      } finally {
        controller=null
        for(const field of fields)field.disabled=false
        cancel.textContent=original
        submit.hidden=submit.disabled=close.disabled=cancel.disabled=false
        await refresh()
      }
    }
  }
  function lock(button,current,info) {
    const reason=state.offline?'账号库暂不可用':info?.busy?'请先暂停该账号的制作任务':info?.signingIn?'该账号正在登录':
      current&&connected()?(state.controlActive?'请先暂停查询并断开连接':'请先断开当前连接，再修改配置'):''
    button.disabled=!!reason
    button.title=reason||button.getAttribute('aria-label')||''
  }
  const card=accountCards({node,action,icon,signal,phases,control,edit:open,lock})
  return {
    update(next) {
      state=next
      policy.disabled=!next.policy
      policy.title=next.policy?.strategy==='sequence'?'免费优先 · 按列表顺序':'免费优先 · 高余量轮换'
      add.disabled=!!next.offline
      add.title=next.offline?'账号库暂不可用':''
    },
    list({pending}) {
      // 每列独立排布，展开一张卡时只移动本列后续账号。
      const columns=[]
      state.accounts.forEach((alias,index)=>{
        const column=index%2
        columns[column]??=node('div','account-stack')
        columns[column].append(card(alias,index,{state,pending,failures}))
      })
      return columns
    }
  }
}
