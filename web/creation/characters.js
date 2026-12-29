import {notice} from '../collection/menu.js'

export function mountCharacters({api,refresh,composer}){
  const section=document.getElementById('characters')
  const list=document.getElementById('portraits')
  const select=document.createElement('input')
  select.type='file'
  select.accept='image/png,image/jpeg,image/webp'
  select.hidden=true
  section.append(select)
  const add=document.getElementById('character-add')
  add.onclick=()=>select.click()
  select.onchange=()=>{
    const file=select.files[0]
    select.value=''
    if(file)create(file)
  }
  for(const event of ['dragover','dragleave','drop'])section.addEventListener(event,e=>{
    if(!e.dataTransfer.types.includes('Files'))return
    e.stopPropagation()
    e.preventDefault()
    section.classList.toggle('dragging',event==='dragover')
    if(event==='drop'){
      if(e.dataTransfer.files.length!==1)return notice('请每次添加一张人设图')
      create(e.dataTransfer.files[0])
    }
  })
  function create(file){
    if(!/^image\/(png|jpeg|webp)$/.test(file.type))return notice('请选择 PNG、JPG 或 WebP 人设图')
    const box=document.createElement('dialog')
    box.className='new-character'
    box.setAttribute('aria-label','添加角色')
    box.innerHTML='<form><h2>添加角色</h2><label><img alt="人设图"><input aria-label="角色名" placeholder="角色名" required autofocus></label><p class="error" role="alert"></p><div class="buttons"><button type="button">取消</button><button class="primary" disabled>添加</button></div></form>'
    const $=s=>box.querySelector(s)
    const img=$('img'),name=$('input'),submit=$('.primary'),cancel=$('button')
    const url=URL.createObjectURL(file)
    img.onload=()=>submit.disabled=false
    img.onerror=()=>{$('p').textContent='无法读取人设图'}
    img.src=url
    name.value=file.name.replace(/\.[^.]+$/,'')
    cancel.onclick=()=>box.close()
    box.oncancel=e=>{if(cancel.disabled)e.preventDefault()}
    box.onclose=()=>{URL.revokeObjectURL(url);box.remove()}
    $('form').onsubmit=async e=>{
      e.preventDefault()
      if(submit.disabled)return
      const body=new FormData()
      body.append('name',name.value)
      body.append('portrait',file)
      submit.disabled=cancel.disabled=true
      try{
        await api('characters',body)
        box.close()
        await refresh()
        notice('已添加到角色库')
      }catch(error){$('p').textContent=error.message}
      finally{submit.disabled=cancel.disabled=false}
    }
    document.body.append(box)
    box.showModal()
    name.select()
  }
  let last
  return names=>{
    const signature=JSON.stringify(names)
    if(signature===last)return
    last=signature
    list.replaceChildren()
    add.hidden=!names.length
    if(!names.length){
      const empty=document.createElement('button')
      empty.className='empty-character'
      empty.textContent='＋ 添加角色，或拖入人设图'
      empty.onclick=add.onclick
      list.append(empty)
    }
    for(const name of names){
      const btn=document.createElement('button')
      const img=document.createElement('img')
      img.loading='lazy'
      img.alt=''
      img.src='/api/character?name='+encodeURIComponent(name)
      const caption=document.createElement('span')
      caption.textContent=name
      btn.title='使用 @'+name
      btn.append(img,caption)
      btn.onclick=()=>composer.insertCharacter(name)
      list.append(btn)
    }
  }
}
