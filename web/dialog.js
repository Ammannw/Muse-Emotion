// 每次独立创建，避免复用上次的确认值。由浏览器负责锁定焦点、Esc 取消和还原焦点。
export function ask(title,message,action,{danger=false}={}){
  const box=document.createElement('dialog')
  box.className='decision'
  box.innerHTML='<h1></h1><p></p><div class="buttons"></div>'
  box.querySelector('h1').textContent=title
  box.setAttribute('aria-label',title)
  const text=box.querySelector('p')
  text.id='message-'+crypto.randomUUID()
  text.textContent=message
  box.setAttribute('aria-describedby',text.id)
  const buttons=box.querySelector('.buttons')
  function add(label,value){
    const button=document.createElement('button')
    button.type='button'
    button.textContent=label
    button.onclick=()=>box.close(value)
    buttons.append(button)
    return button
  }
  if(action)add('取消','cancel').autofocus=true
  add(action||'知道了','accept').className=danger?'danger':'primary'
  document.body.append(box)
  return new Promise(resolve=>{
    box.onclose=()=>{
      box.remove()
      resolve(box.returnValue==='accept')
    }
    box.showModal()
  })
}
