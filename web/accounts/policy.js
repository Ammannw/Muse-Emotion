export function dispatchSettings({api,refresh,node,action}) {
  const sheet=node('dialog','account-sheet dispatch-sheet')
  const head=node('div','toolbar')
  const heading=node('h2','','自动调度')
  heading.id='dispatch-title'
  sheet.setAttribute('aria-labelledby',heading.id)
  const close=action('×','cancel',()=>sheet.close())
  close.setAttribute('aria-label','关闭')
  head.append(heading,close)
  const form=node('form')
  form.innerHTML=`
    <label>账号顺序<select name="strategy"><option value="highest">余量优先 · 同额轮换</option><option value="sequence">按列表顺序</option></select></label>
    <label class="prewarm"><input type="checkbox" name="autoWarm">启动时自动连接</label>
    <label>空闲断开（分钟）<input title="设为 0 保持连接" type="number" name="idleMinutes" required min="0" step="1"></label>
    <p role="alert" class="error"></p>
    <div class="toolbar"><button type="submit" class="primary">保存</button></div>`
  const {strategy,autoWarm,idleMinutes}=form.elements
  const submit=form.querySelector('[type=submit]')
  const error=form.querySelector('.error')
  form.onsubmit=async e=>{
    e.preventDefault()
    if(submit.disabled)return
    submit.disabled=true
    error.textContent=''
    try {
      await api('control',{action:'policy',strategy:strategy.value,autoWarm:autoWarm.checked,idleMinutes:idleMinutes.valueAsNumber})
      sheet.close()
      await refresh()
    } catch(e){error.textContent=e.message}
    finally{submit.disabled=false}
  }
  sheet.append(head,form)
  document.body.append(sheet)
  return settings=>{
    strategy.value=settings.strategy
    autoWarm.checked=settings.autoWarm
    idleMinutes.value=settings.idleMinutes
    error.textContent=''
    sheet.showModal()
  }
}
