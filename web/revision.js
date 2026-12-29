import { ask } from './dialog.js'

function el(tag,text) {
  const e=document.createElement(tag)
  if (text!=null) e.textContent=text
  return e
}
function button(text,click) {
  const b=el('button',text)
  b.type='button'
  b.onclick=click
  return b
}
function dialog(host,title) {
  const box=el('dialog')
  box.className='analysis'
  const header=el('div')
  header.className='heading'
  box.append(header)
  header.append(el('h1',title),button('关闭',()=>box.close()))
  box.onclose=()=>{box.querySelectorAll('video').forEach(v=>v.pause());box.remove()}
  host.append(box)
  box.showModal()
  return box
}
function compare(host,versions,v,media) {
  const box=dialog(host,'同步对比')
  const pair=el('div')
  pair.className='pair'
  const screens=[]
  const toggle=button('同步播放',async()=>{
    if (!screens[0].paused) return stop()
    if (screens.some(s=>s.ended)) seek(0)
    try {
      await Promise.all(screens.map(s=>s.play()))
      toggle.textContent='暂停'
    } catch {stop(); notice.textContent='视频尚不能播放，请检查原片。'}
  })
  const position=el('input'), notice=el('span')
  position.type='range'
  position.setAttribute('aria-label','对比进度')
  position.min=position.value=0
  position.step='any'
  position.oninput=()=>seek(+position.value)
  function stop() { screens.forEach(s=>s.pause());toggle.textContent='同步播放' }
  function seek(t) { screens.forEach(s=>{s.currentTime=t}) }
  function duration() {
    if (screens.every(s=>Number.isFinite(s.duration))) position.max=Math.min(...screens.map(s=>s.duration))
  }
  for (const item of [versions.findLast(s=>s.name!==v.name),v]) {
    const col=el('div'), picker=el('select'), vid=el('video')
    for (const ver of versions) picker.add(new Option([ver.number,ver.label].filter(Boolean).join(' · '),ver.name))
    picker.value=item.name
    vid.muted=true
    vid.src=media(item.name)
    vid.onloadedmetadata=duration
    vid.onended=()=>{stop();seek(0)}
    picker.onchange=()=>{stop();seek(0);vid.src=media(picker.value)}
    col.append(picker,vid)
    pair.append(col)
    screens.push(vid)
  }
  screens[0].ontimeupdate=()=>{
    const t=screens[0].currentTime
    position.value=t
    if (!screens[0].paused && Math.abs(screens[1].currentTime-t)>.06) screens[1].currentTime=t
  }
  const control=el('div')
  control.className='heading'
  control.append(toggle,position,notice)
  box.append(pair,control)
}

export function revision({host,row,video,d,api,refresh,media,revise}) {
  const {version:v,project:p}=d
  const name=v.name
  const valid=p.versions.filter(x=>x.status==='downloaded' && x.hasVideo)
  const title=row.querySelector('h1')
  const rename=button('改名',()=>{
    const input=el('input')
    input.setAttribute('aria-label','作品标题')
    input.value=title.textContent
    title.replaceWith(input)
    rename.disabled=true
    input.focus()
    input.select()
    input.onkeydown=e=>{
      if(e.isComposing)return
      if(e.key==='Enter')input.blur()
      if(e.key==='Escape'){input.value=title.textContent;input.blur()}
    }
    input.onblur=async()=>{
      if(input.value.trim() && input.value.trim()!==title.textContent) {
        try {
          await api('notes',{name,kind:'rename',title:input.value})
          p.title=title.textContent=input.value.trim()
          await refresh()
        }catch(e){await ask('改名失败',e.message)}
      }
      input.replaceWith(title)
      rename.disabled=false
    }
  })
  rename.setAttribute('aria-label','改名')
  rename.title='改名'
  rename.className='rename'
  rename.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5 4 4M4 20l4-1L21 6a2.8 2.8 0 0 0-4-4L4 15z"/></svg>'
  title.after(rename)
  if(video && valid.length>1) row.append(button('对比',()=>{video.pause();compare(host,valid,v,media)}))
  if(video) row.append(button('逐帧',async()=>{
    video.pause()
    const box=dialog(host,'逐帧审片 · '+v.number)
    const hint=el('p','正在解码原片…')
    box.append(hint)
    try {
      const {pages,audio}=await api('review',{name})
      if(!box.isConnected)return
      hint.textContent=audio?.status==='signal' ? '检测到音频信号 · 峰值 '+audio.peakDbfs.toFixed(1)+' dBFS · GIF 无声' :
        audio?.status==='silent' ? '音轨静音 · 采样全零' :
        audio?.status==='absent' ? '审片文件无音轨' : audio?.message || '音量未核实'
      for (const [i,page] of pages.entries()){
        const image=el('img')
        image.loading='lazy'
        image.alt='审片图集 '+(i+1)
        image.src='/api/sheet?name='+encodeURIComponent(name)+'&page='+page.split('/').at(-1)
        box.append(image)
      }
    }catch(e){hint.textContent=e.message}
  }))
  const reuse=button('复用',()=>revise(true)), redo=button('重做',()=>revise(false))
  reuse.title='使用本版素材另建作品'
  redo.title='使用本版素材制作下一版'
  row.append(reuse,redo)

  const notes=el('details'), summary=el('summary')
  notes.className='history notes'
  const form=el('form'),text=el('textarea'),scope=el('select'), save=el('button','记录')
  const actions=el('div'), list=el('div'),hint=el('p')
  text.placeholder='记下下一版要调整的地方…'
  text.setAttribute('aria-label','批注内容')
  scope.setAttribute('aria-label','批注适用范围')
  hint.setAttribute('role','status')
  hint.className='error'
  text.rows=2
  text.required=true
  for(const [value,label] of [['version','仅本版'],['project','整个作品'],['global','所有作品']]) scope.add(new Option(label,value))
  actions.className='buttons'
  let time
  const mark=button('标记当前帧',()=>{
    video.pause()
    time=time==null?Number(video.currentTime.toFixed(4)):undefined
    mark.textContent=time==null?'标记当前帧':time.toFixed(3)+' 秒 ×'
  })
  if(video)actions.append(mark)
  actions.append(scope,save)
  form.append(text,actions,hint)
  const feedback=[...(v.feedback||[])]
  function render() {
    summary.textContent='批注'+(feedback.length?' · '+feedback.length:'')
    list.replaceChildren()
    for(const f of feedback){
      const item=el('p')
      if(f.time!=null&&video)item.append(button(f.time.toFixed(3)+' 秒',()=>{
        video.pause();video.currentTime=f.time;video.scrollIntoView({block:'center'})
      }))
      if(f.scope!=='version')item.append(el('small',f.scope==='project'?'整个作品 · ':'所有作品 · '))
      item.append(document.createTextNode(f.text))
      list.append(item)
    }
  }
  render()
  form.onsubmit=async e=>{
    e.preventDefault()
    if(!text.value.trim()||save.disabled)return
    const entry={name,text:text.value,scope:scope.value,time}
    save.disabled=true
    try{
      await api('notes',entry)
      text.value=''
      time=undefined
      mark.textContent='标记当前帧'
      feedback.push(entry)
      hint.textContent=''
      render()
      await refresh()
    } catch(err){hint.textContent=err.message}
    finally{save.disabled=false}
  }
  notes.append(summary,list,form)
  host.querySelector('details.history').before(notes)
}
