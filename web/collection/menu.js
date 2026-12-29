export function downloadFile(url,name) {
  const link=document.createElement('a')
  link.href=url
  link.download=name
  link.click()
}
// 菜单复用当前控件的动作和可用状态。作品卡片的右键和更多按钮共用同一份操作。
const sources = new WeakMap()
let dismiss

export function bindMenu(owner,button,actions) {
  sources.set(owner,actions)
  button.setAttribute('aria-haspopup','menu')
  button.setAttribute('aria-expanded','false')
  button.onclick = () => {
    const {left,bottom} = button.getBoundingClientRect()
    show(button,actions(),left,bottom+5)
  }
}

export async function copyText(text,report) {
  try { await navigator.clipboard.writeText(text) }
  catch { report('复制失败，请重试') }
}

export function notice(message) {
  document.querySelector('.work-notice')?.remove()
  const output=document.createElement('output')
  output.className='work-notice'
  output.textContent=message
  document.body.append(output)
  setTimeout(()=>output.remove(),2600)
}

// 文件复制由桌面窗口完成。网页只提供原 GIF 下载，避免把静态首帧或路径当成动图。
export function gifCommands(path,download,report,suffix='') {
  const bridge=window.chrome?.webview
  const items=[['下载 GIF'+suffix,download]]
  if (bridge && path) items.unshift(['复制 GIF'+suffix,()=>{
    const id=crypto.randomUUID()
    function complete(error) {
      clearTimeout(timer)
      bridge.removeEventListener('message',receive)
      if (error) report(error)
      else notice('已复制 GIF 文件')
    }
    function receive({data}) {
      if (data?.action!=='copy-gif' || data.id!==id) return
      complete(data.ok===true ? null : data.error || 'GIF 复制失败，请重试')
    }
    const timer=setTimeout(()=>complete('未收到复制结果，请核对剪贴板或下载 GIF'),5000)
    bridge.addEventListener('message',receive)
    try { bridge.postMessage({action:'copy-gif',path,id}) }
    catch (e) { complete('GIF 复制失败，'+e.message) }
  }])
  return items
}

function show(owner,actions,x,y) {
  dismiss?.()
  if (!actions.length) return
  const menu = document.createElement('div')
  menu.className = 'work-menu'
  menu.setAttribute('role','menu')
  const close = (restore = false) => {
    observe.disconnect()
    lifetime.abort()
    menu.remove()
    if (owner.hasAttribute('aria-haspopup')) owner.setAttribute('aria-expanded','false')
    if (restore && owner.isConnected) owner.focus({preventScroll:true})
    dismiss = undefined
  }
  for (const [label,run,style] of actions) {
    const b = document.createElement('button')
    if (style) b.className=style
    b.type = 'button'
    b.setAttribute('role','menuitem')
    b.textContent = label
    b.onclick = () => { close(true); run() }
    menu.append(b)
  }
  document.body.append(menu)
  if (owner.hasAttribute('aria-haspopup')) owner.setAttribute('aria-expanded','true')
  const edge = 8
  menu.style.left = Math.max(edge,Math.min(x,document.documentElement.clientWidth-menu.offsetWidth-edge))+'px'
  menu.style.top = Math.max(edge,Math.min(y,innerHeight-menu.offsetHeight-edge))+'px'
  menu.onkeydown = e => {
    e.stopPropagation()
    const items = Array.from(menu.children)
    const index = items.indexOf(document.activeElement)
    if (e.key==='Escape') { e.preventDefault(); close(true); return }
    const next = {ArrowUp:index-1,ArrowDown:index+1,Home:0,End:items.length-1}[e.key]
    if (typeof next==='number') {
      e.preventDefault()
      items[(next+items.length)%items.length].focus()
    }
  }
  const lifetime = new AbortController()
  const outside = e => { if (!menu.contains(e.target)) close() }
  for (const event of ['pointerdown','focusin','scroll'])
    document.addEventListener(event,outside,{signal:lifetime.signal,capture:true})
  for (const event of ['blur','resize'])
    window.addEventListener(event,()=>close(),{signal:lifetime.signal})
  // 轮询返回新列表时，旧菜单不能再操作已被替换的卡片。
  const observe = new MutationObserver(()=>{
    if (!owner.isConnected || owner.closest('[hidden]')) close()
  })
  observe.observe(document.body,{childList:true,subtree:true})
  dismiss = close
  menu.firstElementChild.focus({preventScroll:true})
}

function commands(el,report) {
  const add = (button,label) => {
    if (!button || button.disabled || button.hidden) return
    const text = label || button.dataset.menuAction || button.getAttribute('aria-label') || button.textContent
    items.push([text,()=>button.click()])
  }
  const items = []
  const card = el.closest('.work-tile')
  if (card) return sources.get(card)()
  const account = el.closest('.account')
  const material = el.closest('.co-strip > div')
  const message = el.closest('.co-messages p')
  const saved = el.closest('.saved')
  const record = el.closest('.record-section')
  const detail = document.querySelector('#detail:not([hidden])')
  if (account) {
    for (const b of account.querySelectorAll('[data-menu-action]')) add(b)
  } else if (message) {
    items.push(['复制消息',()=>copyText(message.textContent,report)])
  } else if (material) {
    add(material.querySelector('button:first-child'),'查看素材与用途')
    add(material.querySelector('button:last-child'),'移除素材')
  } else if (saved) {
    const link=saved.querySelector('.export-link')
    if (link) items.push(...gifCommands(link.dataset.museGif,()=>downloadFile(link.dataset.url,link.dataset.filename),report))
    add(saved.querySelector('.export-actions button'))
  } else if (record) {
    add(record.querySelector('button'))
  } else if (el.closest('.references button')) {
    const button=el.closest('button')
    add(button,'放大预览')
    items.push(['下载素材',()=>downloadFile(button.dataset.url,button.dataset.filename)])
  } else if (detail?.querySelector('.source') && el.closest('.focus')) {
    for (const key of ['play','all','add','join','seam']) add(detail.querySelector('[data-do="'+key+'"]'))
    add(detail.querySelector('[data-do=export]'))
  } else if (detail) {
    for (const b of detail.querySelectorAll('.toolbar > button:not([data-key=back])')) add(b)
    add(detail.querySelector('[data-key=resume]'))
    add(detail.querySelector('[data-key=recover]'))
  } else if (!document.querySelector('#studio').hidden) {
    add(document.querySelector('.co-add'))
    add(document.querySelector('.co-mention'))
    add(document.querySelector('#edit-style'))
    add(document.querySelector('#tasks'),'查看作品')
  } else if (!document.querySelector('#jobbar').hidden) {
    add(document.querySelector('#add'))
    add(document.querySelector('#import'))
    items.push(['搜索作品',()=>document.querySelector('#work-search').focus()])
  } else if (!document.querySelector('#accountbar').hidden) {
    for (const b of document.querySelectorAll('#accountbar .account-tools button')) add(b)
  }
  return items
}

export function installMenus(report) {
  document.addEventListener('contextmenu',e=>{
    if (e.defaultPrevented) return
    const el = e.target
    if (el.closest('input,textarea,select,[contenteditable],dialog') || !getSelection()?.isCollapsed) return
    e.preventDefault()
    if (el.closest('.work-menu')) return
    const focus = el.closest('button,a') || el
    show(focus,commands(el,report),e.clientX,e.clientY)
  })
}
