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
    <label>最大并行制作数<input title="同一账号不能同时制作" type="number" name="maxParallel" required min="1" step="1"></label>
    <p class="hint">设为 1 时串行制作。设为 2 或更高时，每条任务会占用不同账号。</p>
    <label>空闲断开（分钟）<input title="设为 0 保持连接" type="number" name="idleMinutes" required min="0" step="1"></label>
    <p role="alert" class="error"></p>
    <div class="toolbar"><button type="submit" class="primary">保存</button></div>`
  const {strategy,autoWarm,idleMinutes,maxParallel}=form.elements
  const submit=form.querySelector('[type=submit]')
  const error=form.querySelector('.error')
  form.onsubmit=async e=>{
    e.preventDefault()
    if(submit.disabled)return
    submit.disabled=true
    error.textContent=''
    try {
      await api('control',{action:'policy',strategy:strategy.value,autoWarm:autoWarm.checked,
        idleMinutes:idleMinutes.valueAsNumber,maxParallel:maxParallel.valueAsNumber})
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
    maxParallel.value=settings.maxParallel ?? 1
    idleMinutes.value=settings.idleMinutes
    error.textContent=''
    sheet.showModal()
  }
}
