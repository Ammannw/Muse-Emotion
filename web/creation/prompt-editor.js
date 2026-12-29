import { ask } from '../dialog.js'

const layers={
  guidance:{name:'全局指导',scope:'讨论和制作'},
  discuss:{name:'讨论提示词',scope:'仅讨论'},
  direct:{name:'制作提示词',scope:'仅制作'}
}
const button=(label,run)=>{
  const b=document.createElement('button')
  b.type='button'
  b.textContent=label
  b.onclick=run
  return b
}

// 设置页管理全部提示词。创作页复用同一个编辑器，只显示当前风格。
export function promptEditor(host,{save,close}){
  const root=document.createElement('div')
  root.className=close?'co-editor':'co-editor co-library'
  root.innerHTML=`
    <aside aria-label="提示词列表"></aside>
    <section>
      <form hidden>
        <div class="heading"><h2></h2><small></small></div>
        <div class="co-fields">
          <label>名称<input name="title" required></label>
          <label>使用环节<select name="scope"></select></label>
        </div>
        <textarea rows="11" name="content" spellcheck="false"></textarea>
        <details><summary>固定操作要求 · 只读</summary><p></p></details>
        <div class="buttons">
          <button type="button" data-do="restore">恢复默认</button>
          <button type="button" data-do="copy">另存为新风格</button>
          <button type="button" data-do="remove">删除</button>
          <button type="submit" class="primary">保存修改</button>
        </div>
      </form>
      <p class="co-result" role="status"></p>
    </section>`
  host.replaceChildren(root)
  const $=s=>root.querySelector(s)
  const form=$('form'),list=$('aside'),status=$('.co-result')
  const {title,scope,content}=form.elements
  const restore=$('[data-do=restore]'),remove=$('[data-do=remove]'),copy=$('[data-do=copy]')
  const submit=$('[type=submit]')
  scope.replaceChildren(...Object.entries(layers).map(([id,layer])=>new Option(layer.scope,id)))
  let settings,item,entries,dirty=false,locked=false
  const rows=new Map()
  async function leave(next){
    if(locked||dirty&&!await ask('放弃修改？','当前提示词中尚未保存的修改将丢失。','放弃修改',{danger:true}))return
    next()
  }
  if(close){
    list.hidden=true
    const dismiss=button('×',()=>leave(close))
    host.oncancel=e=>{e.preventDefault();leave(close)}
    dismiss.className='close'
    dismiss.setAttribute('aria-label','关闭编辑')
    $('.heading').append(dismiss)
  }
  function report(text='',error=false){
    status.classList.toggle('error',error)
    if(status.textContent!==text)status.textContent=text
  }
  // 只有设置版本变化时才重新构造列表。普通切换不替换按钮，保留键盘焦点和滚动位置。
  function load(next){
    if(next.revision&&settings?.revision===next.revision)return
    settings=next
    entries=[
      ...settings.packs.map(p=>({kind:'pack',...p,text:p.description,initial:settings.defaults.packs.find(x=>x.id===p.id)?.description})),
      ...Object.entries(layers).map(([id,layer])=>({kind:'layer',id,name:layer.name,text:settings[id],initial:settings.defaults[id]})),
      ...settings.notes.map(n=>({kind:'note',...n}))
    ]
    if(close)return
    rows.clear()
    list.replaceChildren()
    for(const [kind,name,add] of [['pack','画面风格','新增风格'],['layer','创作环节'],['note','附加提示词','新增提示词']]){
      const heading=document.createElement('div')
      heading.textContent=name
      if(add){
        const plus=button('＋',()=>select({kind}))
        plus.setAttribute('aria-label',add)
        plus.title=add
        heading.append(plus)
      }
      list.append(heading)
      for(const entry of entries.filter(e=>e.kind===kind)){
        const b=button(entry.name,()=>select(entry))
        b.setAttribute('aria-pressed','false')
        rows.set(entry,b)
        list.append(b)
      }
    }
  }
  function select(entry){
    if(entry===item)return
    leave(()=>{
      render(entry)
      if(!entry.id)title.focus()
    })
  }
  function render(entry){
    // 切换前回到页首，避免改完正文和控件后立即触发同步排版。
    content.scrollTop=0
    rows.get(item)?.setAttribute('aria-pressed','false')
    rows.get(entry)?.setAttribute('aria-pressed','true')
    item=entry
    dirty=false
    report()
    form.hidden=false
    const pack=entry.kind==='pack',note=entry.kind==='note'
    const label=pack?'画面风格':note?'附加提示词':entry.name
    $('h2').textContent=entry.name||'新增'+label
    $('small').textContent=close?'影响所有选用此风格的草稿':note?'自动附加，请勿填写隐私':
      entry.kind==='layer'&&entry.id==='guidance'?layers.guidance.scope:''
    title.disabled=title.parentElement.hidden=!(note||pack&&!entry.builtin)
    title.value=entry.name||''
    scope.disabled=scope.parentElement.hidden=!note
    scope.value=entry.scope||'guidance'
    $('.co-fields').hidden=title.disabled&&scope.disabled
    content.setAttribute('aria-label',$('h2').textContent)
    content.required=note||pack&&entry.initial!==''
    content.placeholder=entry.initial===''?'留空不限定风格':'填写创作提示词'
    const rule=entry.kind==='layer'&&settings.rules[entry.id]
    $('details').hidden=!rule
    $('details').open=false
    $('details p').textContent=rule||''
    copy.hidden=!!close||!pack||!entry.id
    remove.hidden=!entry.id||entry.initial!==undefined
    restore.hidden=entry.initial===undefined
    submit.textContent=!entry.id&&pack?'保存并选用':'保存修改'
    content.value=entry.text||''
  }
  form.oninput=()=>{dirty=true;report('未保存')}
  restore.onclick=async()=>{
    if(!await ask('恢复默认内容？','编辑框中的文字将被替换，保存后生效。','恢复默认'))return
    content.value=item.initial
    content.scrollTop=0
    form.oninput()
  }
  copy.onclick=()=>{
    render({kind:'pack',text:content.value})
    form.oninput()
    title.focus()
  }
  remove.onclick=async()=>{
    const message=item.kind==='pack'?'若创作页正在使用此风格，将改选默认风格。':'之后将不再发送这段内容。'
    if(await ask('删除「'+item.name+'」？',message,'删除',{danger:true}))apply({remove:item.id})
  }
  form.onsubmit=e=>{
    e.preventDefault()
    const {kind,id}=item
    if(kind==='pack')apply({pack:{id,name:title.value,description:content.value}})
    else if(kind==='note')apply({note:{id,name:title.value,text:content.value,scope:scope.value}})
    else apply({[id]:content.value})
  }
  async function apply(payload){
    if(locked)return
    locked=root.inert=true
    try{
      const before=entries
      load(await save({revision:settings.revision,...payload}))
      const next=entries.find(e=>e.kind===item.kind&&(item.id?e.id===item.id:!before.some(p=>p.kind===e.kind&&p.id===e.id)))
      render(next||entries[0])
      report(payload.remove?'已删除':'已保存')
    }catch(e){report(e.message,true)}
    finally{locked=root.inert=false}
  }
  return {
    refresh(next,id,force=false){
      if(!force&&(dirty||locked))return
      load(next)
      render(entries.find(e=>e.kind==='pack'&&e.id===id)||entries[0])
    },
    error(message){report(message,true)}
  }
}
