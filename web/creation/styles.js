import { promptEditor } from './prompt-editor.js'

export function mountStyles(host,{api,change}) {
  const select=host.querySelector('#create-style')
  const open=host.querySelector('#edit-style')
  const dialog=document.createElement('dialog')
  dialog.className='co-options co-current-style'
  dialog.setAttribute('aria-label','编辑当前风格')
  host.append(dialog)
  let settings,panel

  const current=()=>settings.packs.find(p=>p.id===select.value)
  const mark=()=>{
    select.title=current()?.name||'请选择风格'
    open.disabled=!current()
    open.title=current()?'编辑当前风格 · '+current().name:'请先选择风格'
  }
  function update(id){
    select.replaceChildren(...settings.packs.map(p=>new Option(p.name,p.id)))
    select.value=id??settings.default
    if(!current()){
      select.add(new Option('请重新选择风格','',true,true))
      select.value=''
    }
    mark()
  }
  async function save(data){
    const previous=settings
    const updated=await api('styles',data)
    const added=updated.packs.find(p=>!previous.packs.some(old=>old.id===p.id))
    const selected=select.value
    const removed=selected===data.remove
    settings=updated
    update(added?.id??(removed?settings.default:select.value))
    if(select.value!==selected)change()
    return updated
  }
  const editor=promptEditor(dialog,{save:async data=>{
    const updated=await save(data)
    panel?.refresh(updated,select.value)
    dialog.close()
    return updated
  },close:()=>dialog.close()})
  open.onclick=()=>{
    editor.refresh(settings,select.value,true)
    dialog.showModal()
  }
  select.onchange=()=>{
    mark()
    panel?.refresh(settings,select.value)
    change()
  }
  return {
    mountPrompts(container){
      panel=promptEditor(container,{save})
      if(settings)panel.refresh(settings,select.value)
    },
    async load(id){
      try{
        settings=await api('styles')
        update(id)
        panel?.refresh(settings,select.value)
      }catch(e){panel?.error(e.message);throw e}
    },
    sync(next){
      const id=select.value
      const relevant=data=>JSON.stringify([data.guidance,data.direct,data.packs.find(p=>p.id===id),
        data.notes.filter(n=>n.scope!=='discuss'),data.rules.direct])
      const changed=relevant(next)!==relevant(settings)
      settings=next
      update(id)
      panel?.refresh(settings,select.value)
      return changed
    },
    get selected(){return settings&&select.value}
  }
}
