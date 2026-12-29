export function mountDraftPicker({store,open,report}) {
  const button=document.querySelector('#draft-picker')
  const dialog=document.createElement('dialog')
  dialog.id='draft-list'
  dialog.setAttribute('aria-labelledby','draft-list-title')
  dialog.innerHTML=`<div class="heading"><h2 id="draft-list-title">创作草稿</h2>
    <button type="button" aria-label="关闭">×</button></div>
    <button id="new-draft" type="button">＋ 新建草稿</button>
    <div class="draft-items"></div><p role="alert" class="error" hidden></p>`
  document.body.append(dialog)
  const list=dialog.querySelector('.draft-items')
  const message=dialog.querySelector('p')
  const create=dialog.querySelector('#new-draft')
  const dismiss=dialog.querySelector('[aria-label="关闭"]')
  dismiss.onclick=()=>dialog.close()
  async function pick(id){
    if(create.disabled)return
    create.disabled=true
    try{
      if(await open(id))dialog.close()
    }catch(error){
      message.hidden=false
      message.textContent=error.message
    }finally{create.disabled=false}
  }
  create.onclick=()=>pick(null)
  button.onclick=async()=>{
    try {
      await store.settled()
      const {items}=await store.list()
      message.hidden=!store.failed
      message.textContent=store.failed?.message??''
      list.replaceChildren()
      for(const item of items){
        const row=document.createElement('button')
        row.type='button'
        row.dataset.draft=item.id
        row.setAttribute('aria-current',item.id===store.active?'true':'false')
        const title=document.createElement('span'),meta=document.createElement('small')
        title.textContent=item.title
        const date=new Date(item.at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})
        meta.textContent=[item.count?item.count+' 份素材':'',date].filter(Boolean).join(' · ')
        row.append(title,meta)
        row.onclick=()=>pick(item.id)
        list.append(row)
      }
      dialog.showModal()
    }catch(error){report(error.message)}
  }
  return button
}
