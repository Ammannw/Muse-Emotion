import {candidateButtons} from './candidates.js'
// 会话属于一次制作。刷新只读，绝不从对话文本推断能否再次提交。
export function sessionViewer({api,node,action,received}) {
  let current
  function update(name,resume,revise){
    if(!current)return
    const {dialog,buttons}=current
    buttons.replaceChildren()
    if(current.name!==name)return
    if(resume)buttons.append(action('续查原任务','session-resume',()=>{
      dialog.close()
      resume.click()
    },resume.disabled))
    if(revise)buttons.append(action('修改后重做','session-revise',()=>{
      dialog.close()
      revise(false)
    }))
  }
  function message({role,text,files=[]}){
    const self=role==='user'
    const item=node('section',self?'session-sent':'session-reply')
    if(self){
      const details=node('details')
      details.append(node('summary','','发送给 Muse 的内容'),node('p','',text))
      item.append(details)
    }else{
      item.append(node('strong','','Muse'))
      if(text)item.append(node('p','',text))
    }
    if(files.length){
      const attachments=node('div','session-files')
      for(const file of files){
        const chip=node('span','',file.name||'附件')
        chip.title=[file.mime,Number.isFinite(file.byteLen)&&file.byteLen+' 字节'].filter(Boolean).join(' · ')
        attachments.append(chip)
      }
      item.append(attachments)
    }
    return item
  }
  function open({project,version:v},resume,revise){
    const dialog=node('dialog','production-session')
    dialog.setAttribute('aria-label','制作会话')
    const head=node('div','heading')
    const title=node('h2','','制作会话')
    title.append(node('small','','只读'))
    const close=action('×','session-close',()=>dialog.close())
    close.className='close'
    close.setAttribute('aria-label','关闭会话')
    const reload=action('刷新','session-refresh',load)
    head.append(title,reload,close)
    const sub=node('div','session-meta',[project.title,v.number,v.alias].filter(Boolean).join(' · '))
    const content=node('div','session-messages')
    content.tabIndex=0
    const foot=node('div','session-actions')
    const status=node('span')
    status.setAttribute('role','status')
    const buttons=node('div')
    foot.append(status,buttons)
    dialog.append(head,sub,content,foot)
    document.body.append(dialog)
    current={dialog,buttons,name:v.name}
    dialog.onclose=()=>{
      if(current?.dialog===dialog)current=null
      dialog.remove()
    }
    async function load(){
      reload.disabled=true
      status.className=''
      status.textContent='正在读取原会话…'
      try{
        const {messages,warning,matched,hasVideo,candidates=[],source,cachedAt}=await api('production-session',{name:v.name})
        if(!dialog.open)return
        sub.textContent=[project.title,v.number,v.alias,source==='cache'&&'本地缓存 '+new Date(cachedAt).toLocaleString()].filter(Boolean).join(' · ')
        const expanded=content.querySelector('details')?.open
        content.replaceChildren(...messages.map(message))
        if(expanded&&content.querySelector('details'))content.querySelector('details').open=true
        if(!messages.some(m=>m.role==='assistant'))content.append(node('p','session-empty',matched?'尚未收到回复':'未找到本次制作消息'))
        if(warning&&candidates.length&&!v.hasVideo){
          content.append(candidateButtons({node,action,api,candidates,name:v.name,dialog,reload,status,received}))
          title.querySelector('small').textContent='仅取回已有附件'
        }else title.querySelector('small').textContent='只读'
        status.className=warning?'session-warning':''
        status.textContent=warning||(hasVideo?'已找到视频附件':'')
      }catch(e){
        status.className='error'
        status.textContent=e.message
      }finally{reload.disabled=false}
    }
    update(v.name,resume,revise)
    dialog.showModal()
    load()
  }
  return {open,update}
}
