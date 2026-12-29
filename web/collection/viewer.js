import { notice,downloadFile } from './menu.js'

export const gifUrl=({version,index})=>'/api/gif?name='+encodeURIComponent(version.name)+'&index='+index
export const gifLabel=({version,index})=>version.number+' · 导出 '+index
export const gifName=(p,gif)=>p.title+'-'+gif.version.number+'-'+gif.index+'.gif'

export function gifList(project) {
  const items=[]
  for(const version of project.versions) for(const [i,file] of version.exports.entries()){
    const path=file.availablePath===undefined ? file.path : file.availablePath
    if(!path)continue
    const index=i+1
    const adopted=project.adopted?.name===version.name && project.adopted.index===index
    items.push({...file,version,index,path,adopted})
  }
  return items.reverse().sort((a,b)=>(Date.parse(b.at)||0)-(Date.parse(a.at)||0))
}

export function previewMedia(entries,{select,initial=0}={}) {
  const box=document.createElement('dialog')
  box.className='viewer'
  box.setAttribute('aria-label',select?'选择成品':'放大预览')
  box.innerHTML=`<div class="viewer-head"><strong></strong><button aria-label="关闭预览">×</button></div>
    <div class="screen"></div><div class="variants"></div>
    <div class="viewer-foot"><small></small><button data-save>下载</button><button class="primary">设为成品</button></div>
    <p class="error" role="alert" hidden></p>`
  const $=s=>box.querySelector(s)
  const strip=$('.variants'), screen=$('.screen'), save=$('[data-save]'), choose=$('.primary'), error=$('p')
  const close=$('.viewer-head button')
  let current=initial,saving=false
  function fail(message){error.hidden=false;error.textContent=message}
  function show(i){
    if(saving)return
    current=i
    const entry=entries[i]
    error.hidden=true
    $('strong').textContent=entry.title
    $('small').textContent=entry.meta||''
    const media=document.createElement(entry.video?'video':'img')
    media.className='main'
    if(entry.video){media.controls=true; media.playsInline=true; media.autoplay=true; media.muted=true}
    else media.alt=entry.title
    media.onerror=()=>{if(media.isConnected)fail('无法预览此文件，请检查原文件')}
    media.src=entry.url
    screen.replaceChildren(media)
    save.textContent=entry.gif?'下载 GIF':'下载素材'
    save.onclick=()=>downloadFile(entry.url,entry.name)
    choose.hidden=!select
    choose.disabled=!!entry.adopted
    choose.textContent=entry.adopted?'当前成品':'设为成品'
    for(const [n,btn] of [...strip.children].entries())btn.setAttribute('aria-pressed',n===i)
    strip.children[i]?.scrollIntoView({block:'nearest',inline:'nearest'})
  }
  strip.hidden=entries.length<2
  if(!strip.hidden)entries.forEach((item,i)=>{
    const btn=document.createElement('button')
    const img=document.createElement('img')
    img.loading='lazy'
    img.alt=''
    img.src=item.url
    btn.append(img,document.createTextNode(item.title))
    btn.onclick=()=>show(i)
    strip.append(btn)
  })
  choose.onclick=async()=>{
    if(saving)return
    saving=choose.disabled=close.disabled=true
    try{await select(entries[current]);box.close();notice('已设为成品')}
    catch(e){fail(e.message)}
    finally{saving=choose.disabled=close.disabled=false}
  }
  close.onclick=()=>box.close()
  box.oncancel=e=>{if(saving)e.preventDefault()}
  box.onclick=e=>{
    if(saving||e.target!==box)return
    const r=box.getBoundingClientRect()
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)box.close()
  }
  box.onkeydown=e=>{
    e.stopPropagation()
    if(entries.length>1&&['ArrowLeft','ArrowRight'].includes(e.key)){
      e.preventDefault()
      show((current+(e.key==='ArrowLeft'?-1:1)+entries.length)%entries.length)
    }
  }
  box.onclose=()=>{screen.querySelector('video')?.pause();box.remove()}
  document.body.append(box)
  box.showModal()
  show(current)
}

export function showGifs(project,gifs,options) {
  previewMedia(gifs.map(gif=>({
    ...gif,gif:true,url:gifUrl(gif),name:gifName(project,gif),title:gifLabel(gif),
    meta:[gif.width && gif.width+' × '+gif.height, Number.isFinite(gif.duration)&&gif.duration.toFixed(2)+' 秒',
      gif.bytes && (gif.bytes/1048576).toFixed(2)+' MB'].filter(Boolean).join(' · ')
  })),options)
}
