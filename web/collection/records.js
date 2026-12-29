import {previewMedia,gifUrl,gifName,showGifs,gifList} from './viewer.js'

export function exportsPanel(host,d,{node,action,api,showProblem,refresh,load}) {
  const {version:v,project:p}=d
  const list=node('section','exports')
  host.append(list)
  const files=[...(v.exports||[])]
  let chosen=p.adopted
  let saving=false
  function paint() {
    list.hidden=!files.length
    const heading=node('h2','','已导出')
    heading.append(node('small','',String(files.length)))
    list.replaceChildren(heading)
    for(let i=files.length-1;i>=0;i--) {
      const index=i+1, item=files[i]
      const selected=chosen?.name===v.name && chosen.index===index
      const row=node('div','saved')
      list.append(row)
      if (item.availablePath===null) {
        row.append(node('span','error','导出 '+index+' 缺失'))
      } else {
        const link=node('button','export-link')
        const gif={version:v,index}
        link.dataset.url=gifUrl(gif)
        link.dataset.filename=gifName(p,gif)
        link.dataset.museGif=item.availablePath || item.path
        link.title='放大预览'
        link.onclick=()=>{
          const gifs=gifList({versions:[{...v,exports:files}],adopted:chosen})
          showGifs(p,gifs,{initial:gifs.findIndex(g=>g.index===index)})
        }
        const thumb=node('img')
        thumb.src=link.dataset.url
        thumb.alt='导出 '+index
        const info=node('span')
        info.append(node('strong','',item.width && Number.isFinite(item.duration) ? item.width+' × '+item.height+' · '+item.duration.toFixed(2)+' 秒' : item.path.split('/').at(-1)),
          node('small','',item.bytes ? (item.bytes>1048576?(item.bytes/1048576).toFixed(2)+' MB':Math.ceil(item.bytes/1024)+' KB') : '预览 GIF'))
        link.append(thumb,info)
        row.append(link)
      }
      const choose=action(selected?'取消成品':'设为成品','pick'+index,async ()=>{
        saving=true
        for (const button of list.querySelectorAll('button')) button.disabled=true
        try {
          if (selected) {
            await api('notes',{name:v.name,kind:'unadopt',index})
            chosen=undefined
          } else chosen=await api('adopt',{name:v.name,index})
          await refresh()
        } catch(e) { showProblem(e.message) }
        finally { saving=false;paint() }
      },saving)
      choose.setAttribute('aria-pressed',String(selected))
      const controls=node('div','export-actions')
      if(item.availablePath!==null||selected)controls.append(choose)
      if(load && v.hasVideo && v.status==='downloaded' && item.options){
        const restore=action('载入参数','load-cut-'+index,async()=>{
          try {await load({...item,index})}
          catch(e) {showProblem(e.message)}
        },saving)
        restore.title='用导出 '+index+' 的参数继续剪辑'
        controls.append(restore)
      }
      row.append(controls)
    }
  }
  paint()
  return async record=>{files.push(record);paint();await refresh()}
}

export function records(host,d,{node,action,icon,timeText}) {
  const {version:v,project:p}=d
  const details=node('details','history record')
  const summary=node('summary','','创作记录')
  const source={import:'本地导入',agent:'外部 Agent',direct:'Muse 直发'}[v.mode]
  summary.append(node('small','',[source,v.alias,timeText(v.started)].filter(Boolean).join(' · ')))
  details.append(summary)
  function textBlock(title,content,fold=false) {
    const block=node(fold?'details':'section','record-section')
    const heading=node(fold?'summary':'h2','',title)
    const body=node('div')
    let timer
    const copy=action('复制','copy',async b=>{
      clearTimeout(timer)
      try { await navigator.clipboard.writeText(content); b.textContent='已复制' }
      catch { b.textContent='复制失败，重试' }
      timer=setTimeout(()=>{b.textContent='复制'},1450)
    })
    copy.setAttribute('aria-label','复制'+title)
    body.append(copy,node(fold?'pre':'p','',content))
    block.append(heading,body)
    details.append(block)
  }
  textBlock(v.mode==='import'?'来源':'需求',v.request||v.label||p.title)
  if (d.inputs.length) {
    const strip=node('div','references')
    for(const [i,input] of d.inputs.entries()) {
      const url='/api/input?name='+encodeURIComponent(v.name)+'&index='+i
      const link=node('button')
      link.dataset.url=url
      link.dataset.filename=input.name
      link.title='预览 '+input.name
      link.onclick=()=>previewMedia([{url,name:input.name,title:input.name,video:input.mime?.startsWith('video/')}])
      const media=node(input.mime?.startsWith('video/')?'video':'img')
      if (media.tagName==='VIDEO') {media.muted=true;media.preload='metadata'}
      else {media.alt='';media.loading='lazy'}
      media.onerror=()=>{media.replaceWith(icon('movie'));link.title='无法预览 '+input.name}
      media.src=url
      const name=node('span','',input.role||'参考素材')
      name.append(node('small','',input.name))
      link.append(media,name)
      strip.append(link)
    }
    details.append(strip)
  }
  if (v.mode!=='import') {
    if (d.prompt) textBlock('发送稿',d.prompt,true)
    else details.append(node('p','missing-copy','发送稿未留存'))
    if (d.actual) textBlock('Muse 留存稿',d.actual,true)
    else details.append(node('p','missing-copy','Muse 留存稿 · '+(d.evidence?.reason||'未核实')))
  }
  if(d.review) textBlock('审片报告',d.review,true)
  host.append(details)
}
