import { ask } from '../dialog.js'

const example='http://127.0.0.1:7890'
const protocols='HTTP、HTTPS 或 SOCKS5（登录时不支持 SOCKS5 用户名和密码）'
const presetValue=id=>'preset:'+id
const summary=proxy=>proxy?.presets?.find(item=>item.id===proxy.presetId)?.name || proxy?.display || '直连'

// 历史模式只按其用途展示。重登保持原设置时不回写模式和地址。
const addressMode=mode=>mode==='clash'?'static':mode
export const proxyLabel=mode=>({inherit:'默认代理',direct:'直连',static:'独立代理'}[addressMode(mode)]||mode||'默认代理')

function proxyOptions(mode,proxy) {
  mode.add(new Option('直连','direct'))
  for(const {id,name} of proxy?.presets||[])mode.add(new Option(name,presetValue(id)))
  mode.add(new Option('指定地址','static'))
}

export function accountProxy({state,alias,kind,node,field,action,form}) {
  const info=state.accountInfo?.find(a=>a.alias===alias)
  const current=info?.presetId?presetValue(info.presetId):addressMode(info?.proxyMode||'inherit')
  const mode=field('mode','网络代理','select')
  const defaults=summary(state.defaultProxy)
  if(kind==='login')mode.add(new Option('保持原设置 · '+(info?.proxyName||proxyLabel(current)),'keep'))
  mode.add(new Option('跟随默认 · '+defaults,'inherit'))
  proxyOptions(mode,state.defaultProxy)
  mode.value=kind==='login'?'keep':current
  const row=node('div','account-row')
  const label=kind==='proxy'?'应用默认代理':'使用默认代理'
  const useDefault=action(label,'use-default-proxy',()=>{
    mode.value='inherit'
    mode.onchange()
    if(kind==='proxy')form.requestSubmit()
  })
  useDefault.type='button'
  row.append(node('span','field-hint','默认 · '+defaults),useDefault)
  form.append(row)
  const url=field('url','代理地址','password')
  url.placeholder=example
  const guide=node('p','field-hint',protocols)
  form.append(guide)
  mode.onchange=()=>{
    url.disabled=url.parentElement.hidden=guide.hidden=mode.value!=='static'
    url.value=''
    row.hidden=mode.value==='inherit' || (mode.value==='keep'&&current==='inherit')
  }
  mode.onchange()
}

function editPreset({node,save},preset) {
  const dialog=node('dialog','account-sheet proxy-editor')
  const title=preset?'编辑出口':'添加出口'
  dialog.setAttribute('aria-label',title)
  const form=node('form')
  form.autocomplete='off'
  form.innerHTML=`
    <label>节点名称<input name="nodeName" required></label>
    <label>代理地址<input name="url" type="password" autocomplete="new-password"></label>
    <p class="field-hint">${protocols}</p>
    <p class="account-feedback" role="status"></p>
    <div class="toolbar">
      <button type="button" data-key="delete-preset">删除</button>
      <button type="button" data-key="cancel-preset">取消</button>
      <button type="submit" class="primary">保存</button>
    </div>`
  const {nodeName,url}=form.elements
  const status=form.querySelector('[role=status]')
  const remove=form.querySelector('[data-key=delete-preset]')
  const cancel=form.querySelector('[data-key=cancel-preset]')
  nodeName.value=preset?.name||''
  url.required=!preset
  url.placeholder=preset?'留空保留 '+preset.display:example
  remove.hidden=!preset
  cancel.onclick=()=>dialog.close()
  if(preset)status.textContent='改址或删除后，已应用的代理仍使用原地址。'
  let saving=false
  async function commit(input) {
    if(saving)return
    saving=true
    for(const field of form.elements)field.disabled=true
    try {
      await save(input)
      dialog.close()
    } catch(error) {
      status.classList.add('error')
      status.textContent=error.message
    } finally {
      saving=false
      for(const field of form.elements)field.disabled=false
    }
  }
  remove.onclick=async()=>{
    if(await ask('删除出口「'+preset.name+'」？','已应用的代理仍使用原地址。','删除出口',{danger:true}))
      commit({action:'removeProxyPreset',presetId:preset.id})
  }
  form.onsubmit=event=>{
    event.preventDefault()
    commit({action:'saveProxyPreset',presetId:preset?.id,name:nodeName.value,url:url.value})
  }
  dialog.append(node('h2','',title),form)
  dialog.oncancel=event=>{if(saving)event.preventDefault()}
  dialog.onclose=()=>dialog.remove()
  document.body.append(dialog)
  dialog.showModal()
}

export function setupProxySettings({container,api,refresh,node,action}) {
  const form=node('form','default-proxy')
  form.autocomplete='off'
  form.innerHTML=`
    <div class="proxy-fields">
      <label for="default-mode">默认代理</label>
      <select id="default-mode" name="mode"></select>
      <input type="password" name="url" aria-label="代理地址" autocomplete="new-password" required placeholder="${example}">
      <button type="submit" class="primary">保存</button>
    </div>
    <p class="proxy-protocols">${protocols}</p>
    <p role="status"></p>`
  const {mode,url}=form.elements
  const status=form.querySelector('[role=status]')
  const guide=form.querySelector('.proxy-protocols')
  const submit=form.querySelector('[type=submit]')
  const heading=node('div','toolbar proxy-heading')
  const add=action('添加出口','add-preset',()=>editPreset({node,save}))
  heading.append(node('h2','','代理出口'),add)
  const problem=node('p','error')
  problem.setAttribute('role','alert')
  const list=node('div','proxy-list')
  container.append(form,heading,problem,list)
  let last,current,blocked='',offline=false,saving=false,followers=0,timer
  function feedback(text='',error=false) {
    clearTimeout(timer)
    status.classList.toggle('error',error)
    status.textContent=text
  }
  function controls() {
    const locked=!!blocked||saving
    mode.disabled=locked
    add.disabled=offline||saving
    for(const button of list.querySelectorAll('button'))button.disabled=add.disabled
    url.hidden=guide.hidden=mode.value!=='static'
    url.disabled=url.hidden||locked
    submit.disabled=locked||mode.value===current
  }
  mode.onchange=()=>{
    url.value=''
    controls()
    feedback(blocked || (mode.value!==current && followers?'将用于新账号和 '+followers+' 个跟随默认的账号。':''))
  }
  async function save(input) {
    if(offline||(blocked&&input.action==='defaultProxy'))throw Error(blocked)
    if(saving)throw Error('正在保存')
    saving=true
    controls()
    try {
      const result=await api('accounts',input)
      if(input.action==='defaultProxy')last=undefined
      url.value=''
      await refresh()
      if(!blocked) {
        feedback(result.message)
        timer=setTimeout(()=>feedback(),1600)
      }
    } finally {
      saving=false
      controls()
    }
  }
  form.onsubmit=async event=>{
    event.preventDefault()
    if(submit.disabled)return
    const input={action:'defaultProxy',mode:mode.value}
    if(!url.disabled)input.url=url.value
    try {await save(input)}
    catch(error) {feedback(error.message,true)}
  }
  return {
    update(state) {
      const proxy=state.defaultProxy
      followers=state.accountInfo?.filter(a=>a.proxyMode==='inherit').length||0
      const value=JSON.stringify(proxy||{})
      if(value!==last) {
        last=value
        problem.hidden=!proxy?.presetIssue
        problem.textContent=proxy?.presetIssue||''
        mode.replaceChildren()
        if(proxy && proxy.mode!=='direct' && !proxy.presetId)mode.add(new Option(proxy.display,'keep'))
        proxyOptions(mode,proxy)
        current=proxy?.presetId?presetValue(proxy.presetId):proxy && proxy.mode!=='direct'?'keep':'direct'
        mode.value=current
        url.value=''
        list.replaceChildren()
        for(const item of proxy?.presets||[]) {
          const row=node('div','proxy-entry')
          const edit=action('编辑','edit-preset',()=>editPreset({node,save},item))
          edit.setAttribute('aria-label','编辑 '+item.name)
          row.append(node('strong','',item.name),node('span','',item.display),edit)
          list.append(row)
        }
      }
      offline=!!state.offline
      const issue=offline?'账号库暂不可用':state.active||['ready','connecting','retrying'].includes(state.phase)?
        '请先断开连接再修改默认代理。':''
      if(issue!==blocked)feedback(issue)
      blocked=issue
      controls()
    }
  }
}
