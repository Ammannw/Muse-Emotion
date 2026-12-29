import {ask} from './dialog.js'

export function mountDirectory({api,composer}){
  const pane=document.querySelector('#workspace-settings')
  const current=pane.querySelector('output'),status=pane.querySelector('p')
  const open=pane.querySelector('#open-workspace'),change=pane.querySelector('#change-workspace')
  const call=(action,token)=>api('workspace',{action,token})
  function report(text,error=false){
    status.classList.toggle('error',error)
    status.textContent=text
  }
  function display({path,next,moving,readonly}){
    current.textContent=next||path
    change.disabled=!!(next||moving||readonly)
    open.disabled=!!(moving||readonly)
    report(next?'已保留原目录。请关闭并重新打开工作台。':moving?'正在复制并校验…':'')
  }
  async function refresh(){
    try{display(await api('workspace'))}
    catch(e){report(e.message,true)}
  }
  open.onclick=async()=>{
    try{await call('open')}catch(e){report(e.message,true)}
  }
  change.onclick=async()=>{
    change.disabled=true
    let locked=false
    try{
      await composer.flush()
      report('选择保存位置，将在其中新建 Muse Emotion 文件夹。')
      const plan=await call('choose')
      report('')
      if(plan.cancelled)return
      const size=plan.bytes>1073741824?(plan.bytes/1073741824).toFixed(2)+' GB':(plan.bytes/1048576).toFixed(1)+' MB'
      if(!await ask('迁移工作目录？',plan.target+'\n\n复制并校验 '+plan.files+' 个文件（'+size+'），保留原目录。完成后需重新打开工作台。','开始迁移'))return
      await composer.flush()
      const modal=document.createElement('dialog')
      modal.className='decision'
      modal.innerHTML='<h1>正在复制并校验…</h1><p>请保持工作台开启。</p>'
      modal.oncancel=e=>e.preventDefault()
      document.body.append(modal)
      modal.showModal()
      try{
        const result=await call('move',plan.token)
        locked=true
        display(result)
      } finally{modal.close();modal.remove()}
      await ask('工作目录已迁移','请关闭并重新打开工作台，继续使用新目录。原文件已保留。')
    }catch(e){report(e.message,true)}
    finally{change.disabled=locked}
  }
  return {refresh}
}
