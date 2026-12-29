import {gifList,gifName,gifUrl,showGifs} from './viewer.js'
import { bindMenu, copyText, downloadFile, gifCommands, notice } from './menu.js'

const available = v => v.status === 'downloaded' && v.hasVideo
const tracking = (v, active) => v.tracking || v.name === active

// 导出可以发生在任何一版上。没有导出时间的旧档案沿用原有版本和文件顺序。
export function pickGif(p, preferAdopted=true) {
  const gifs=gifList(p)
  return (preferAdopted && gifs.find(item=>item.adopted)) || gifs[0]
}

// 归属按整件作品判定。旧原片和未采用的 GIF 只供查看，不决定作品的分类。
function destination(p) {
  const gif=pickGif(p)
  const version=gif?.adopted ? gif.version : p.versions.at(-1)
  const filter=gif?.adopted ? 'finished' : available(version) ? 'video' : 'pending'
  return {filter:p.archivedAt ? 'archive' : filter,version}
}

function matches(p,search) {
  return !search || [p.title,p.character].some(s=>s?.toLowerCase().includes(search))
}

export function pickVersion(p, filter, active, search = '') {
  if (!matches(p,search)) return
  const choice=destination(p)
  if (filter===choice.filter) return choice.version
}

export function mountCollection({node,icon,action,signal,labels,media,timeText,api,refresh,render,openVersion,showProblem}) {
  const filters = document.querySelector('#filters')
  const search = document.querySelector('#work-search')
  const archiveButton = document.querySelector('#archive-work')
  const heading = document.querySelector('#jobbar h1')
  const back = node('button','archive-back','‹  作品')
  back.hidden=true
  heading.before(back)
  let archived = false
  let filter = 'finished'
  const current = () => archived ? 'archive' : filter
  const keyword = () => search.value.trim().toLowerCase()
  search.oninput = render
  archiveButton.onclick = back.onclick = () => {
    archived = !archived
    search.value = ''
    render()
  }
  filters.onclick = e => {
    const tab = e.target.closest('[data-filter]')
    if (!tab) return
    filter = tab.dataset.filter
    render()
  }
  async function archive(archived,name) {
    try {
      await api('notes',{kind:'archive',name,archived})
      await refresh()
      return true
    } catch (e) {
      showProblem(e.message)
      return false
    }
  }
  const archiveLabel = archived => archived ? '恢复作品' : '归档作品'
  function confirmDelete(p,name) {
    const dialog=node('dialog','delete-work')
    dialog.setAttribute('aria-labelledby','delete-heading')
    const heading=node('h1','','删除「'+p.title+'」？')
    heading.id='delete-heading'
    const message=node('p','',p.versions.length+' 个版本的工程文件将移入作品回收站。原片、已发布的定稿和外部素材保留在原位。')
    const restore=node('p','','如需恢复，将「projects/回收站」中的作品文件夹移回「projects」即可。')
    const hint=node('p','error')
    hint.setAttribute('role','alert')
    const buttons=node('div','buttons')
    const cancel=node('button','','取消')
    cancel.onclick=()=>dialog.close()
    const remove=node('button','danger','移入回收站')
    remove.onclick=async()=>{
      remove.disabled=cancel.disabled=true
      try {
        await api('notes',{kind:'delete',name,archivedAt:p.archivedAt,confirmed:true})
        dialog.close()
        notice('作品已移入作品回收站')
        await refresh()
      } catch(e) {
        hint.textContent=e.message
        remove.disabled=cancel.disabled=false
      }
    }
    dialog.oncancel=e=>{ if (remove.disabled) e.preventDefault() }
    dialog.onclose=()=>dialog.remove()
    buttons.append(cancel,remove)
    dialog.append(heading,message,restore,hint,buttons)
    document.body.append(dialog)
    dialog.showModal()
  }
  function cover(v,gif) {
    const tile = node('span','cover')
    if (gif) {
      const image=node('img')
      image.alt=''
      image.loading='lazy'
      image.src=gifUrl(gif)
      image.onerror=()=>image.replaceWith(node('span','error','GIF 无法读取'))
      tile.append(image)
    } else if (!available(v)) tile.append(icon('wait'))
    else {
      const video = node('video')
      video.muted = true
      video.playsInline = true
      video.preload = 'metadata'
      video.src = media(v.name)+'#t=0.3'
      video.onerror = () => tile.replaceChildren(icon('movie'))
      tile.append(video)
    }
    return tile
  }
  function card(p,selected,active) {
    const last = p.versions.at(-1)
    const tracked = p.versions.find(v=>tracking(v,active))
    const gif=pickGif(p)
    const missingFinal=p.adopted && !gif?.adopted
    const preview=gif?.adopted && selected===gif.version && gif
    const poster = preview || available(selected) ? selected : p.versions.findLast(available) || selected
    const tile = cover(poster,preview)
    const open = () => openVersion(selected.name)
    const b = action('',p.id,open)
    b.className = 'work'
    b.title = p.title + (preview ? ' · '+selected.number+' · 导出 '+gif.index : poster !== last ? ' · 封面来自 '+poster.number : '')
    const copy = node('span','copy')
    copy.append(node('strong','',p.title))
    b.append(tile,copy)
    if (poster!==selected) tile.append(node('span','stamp',poster.number+' 原片'))
    const meta = [p.character,p.versions.length>1 && selected.number,timeText(preview ? gif.at : last.started)]
    copy.append(node('span','meta',meta.filter(Boolean).join(' · ')))
    if (missingFinal) copy.append(signal('missing','成品 GIF 缺失'))
    if (!preview && tracked!==last && !available(last)) {
      copy.append(signal(last.status,labels[last.status]||'待核对'))
    }
    if (tracked) copy.append(signal('connecting',(tracked!==selected ? tracked.number+' ' : '')+'跟踪中'))
    const wrap = node('div','work-tile')
    const more = node('button','work-more','•••')
    more.setAttribute('aria-label','管理 '+p.title)
    more.dataset.key = 'more-'+p.id
    wrap.append(b,more)
    bindMenu(wrap,more,() => {
      const items = []
      if (gif) {
        const list=gifList(p)
        const use=async({version,index})=>{
          await api('adopt',{name:version.name,index})
          await refresh()
        }
        const initial=list.findIndex(g=>g.version===gif.version&&g.index===gif.index)
        items.push(['预览 GIF',()=>showGifs(p,list,{initial})])
        if(!archived && (!gif.adopted || list.length>1)){
          items.push([gif.adopted?'更换成品':'设为成品',async()=>{
            if(list.length>1)return showGifs(p,list,{select:use,initial})
            try{await use(gif);notice('已设为成品')}catch(e){showProblem(e.message)}
          }])
        }
        items.push(...gifCommands(gif.path,()=>downloadFile(gifUrl(gif),gifName(p,gif)),
          showProblem,gif.version!==selected ? ' · '+gif.version.number : ''))
      }else if(!archived && available(selected)){
        items.push(['导出 GIF 后设为成品',()=>{open();notice('请先导出 GIF，再选为成品')}])
      }
      items.push(['打开作品',open])
      const recent=pickGif(p,false)?.version
      if (recent && recent!==selected && recent!==last)
        items.push(['查看最近导出 '+recent.number,()=>openVersion(recent.name)])
      if (selected !== last) items.push(['查看最新版 '+last.number, () => openVersion(last.name)])
      else if (poster !== selected && poster!==recent) items.push(['查看原片 '+poster.number, () => openVersion(poster.name)])
      if (tracked && tracked!==selected && tracked!==last && tracked!==recent)
        items.push(['查看跟踪中版本 '+tracked.number,()=>openVersion(tracked.name)])
      items.push(['复制作品名',()=>copyText(p.title,showProblem)],
        [archiveLabel(p.archivedAt),() => archive(!p.archivedAt,selected.name)])
      if (archived && p.archivedAt)
        items.push(['删除作品',()=>confirmDelete(p,selected.name),'danger'])
      return items
    })
    return wrap
  }
  return {
    query: () => [current(),keyword()],
    reset() { search.value=''; filter='finished'; archived=false },
    focus(p) {
      if (!p) return
      archived=!!p.archivedAt
      if (!archived) filter=destination(p).filter
      if (!matches(p,keyword())) search.value=''
    },
    empty: () => keyword() ? '暂无相关作品' : archived ? '暂无归档作品'
      : filter==='finished' ? '暂无成品，在已导出的 GIF 旁点「设为成品」' : filter==='pending' ? '暂无草稿' : '暂无已生成作品',
    list(projects,{active}) {
      heading.textContent=archived ? '已归档' : '作品'
      filters.hidden=archiveButton.hidden=archived
      back.hidden=!archived
      for (const tab of filters.children) tab.setAttribute('aria-pressed',filter===tab.dataset.filter)
      const found = []
      const term = keyword()
      for (const p of projects) {
        const chosen = pickVersion(p,current(),active,term)
        if (chosen) found.push(card(p,chosen,active))
      }
      return found
    },
    detail({project:p,version:v},row) {
      let archived = !!p.archivedAt
      const archiveButton = node('button','file-away',archiveLabel(archived))
      archiveButton.onclick = async () => {
        archiveButton.disabled = true
        if (await archive(!archived,v.name)) {
          archived = !archived
          archiveButton.textContent = archiveLabel(archived)
        }
        archiveButton.disabled = false
      }
      row.append(archiveButton)
    }
  }
}
