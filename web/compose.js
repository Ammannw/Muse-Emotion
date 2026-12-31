import {mentions,materialRole,roleImage,roleMotion} from './creation/materials.js'
import {mediaType} from './media-type.js'
import { mountStyles } from './creation/styles.js'
import { mountDiscussion } from './creation/discussion.js'
import { mountConfirm } from './creation/confirm.js'
import { ask } from './dialog.js'
import { draftStore } from './creation/drafts.js'
import { mountDraftPicker } from './creation/draft-picker.js'
import { changedAccount, discussionName, fillAccounts, pickAccount, restorePick } from './creation/account.js'

const encode = encodeURIComponent
const node = (tag, text) => {
  const el = document.createElement(tag)
  if (text) el.textContent = text
  return el
}

function thumb(src, video) {
  const media = node(video ? 'video' : 'img')
  if (video) { media.muted = true; media.playsInline = true; media.preload = 'metadata' }
  else media.alt = ''
  media.src = src
  return media
}

export function mountComposer(host, { api, submitted }) {
  host.innerHTML = `
    <form id="create" class="compose">
      <div class="co-parent" hidden><span></span><button type="button" aria-label="取消继承">×</button></div>
      <div class="co-strip"></div>
      <textarea id="create-prompt" rows="2" placeholder="描述你的想法，或拖入参考素材…" aria-label="创意描述" disabled></textarea>
      <div class="co-tools">
        <input id="create-files" type="file" accept="image/*,video/*" multiple hidden>
        <button type="button" class="co-add" aria-label="添加素材" title="添加素材"><svg viewBox="0 0 24 24"><path d="M5 12h14M12 5v14"/></svg></button>
        <button type="button" class="co-mention" aria-label="选择角色" aria-expanded="false" title="选择角色">@</button>
        <div class="co-menu" hidden></div>
        <select id="create-style" aria-label="创作风格" disabled></select>
        <button type="button" id="edit-style" aria-label="编辑当前风格" title="编辑当前风格"><svg viewBox="0 0 24 24"><path d="M4 7h3m4 0h9M4 17h9m4 0h3"/><circle cx="9" cy="7" r="2"/><circle cx="15" cy="17" r="2"/></svg></button>
        <div class="co-account"><select id="create-alias" aria-label="讨论账号"></select><svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg></div>
        <button type="button" id="create-generate" disabled>生成视频</button>
        <button type="submit" id="create-send" aria-label="发送给 Muse 讨论" disabled>讨论<svg viewBox="0 0 24 24"><path d="M12 20V4m-7 7 7-7 7 7"/></svg></button>
      </div>
    </form>
    <div class="co-notice" role="alert"><span></span><button type="button" hidden>清空草稿</button></div>
    <p class="co-save" role="status"></p>
    <dialog class="co-preview" aria-label="查看素材">
      <div><strong></strong><button type="button" aria-label="关闭预览">×</button></div>
      <section></section>
      <label>素材用途<select></select></label>
    </dialog>`
  const $ = s => host.querySelector(s)
  const form = $('#create'), prompt = $('textarea'), files = $('#create-files'), alias = $('#create-alias')
  const send = $('#create-send'), strip = $('.co-strip'), menu = $('.co-menu'), mention = $('.co-mention')
  const parent = $('.co-parent'), preview = $('dialog'), role = $('dialog select'), warning = $('.co-notice span')
  const clear = $('.co-notice button')
  const generate=$('#create-generate')
  let state, names = [], attachments = [], source, choice, job = crypto.randomUUID()
  let portraits=[],intent,edited,production,pendingJob
  let loaded = false, sending = false, uncertain = false, focused = false, shown = []
  const objectUrls = []
  const busy = () => !loaded || sending || uncertain
  const activeCount = () => state?.activeTasks?.length ?? (state?.active ? 1 : 0)
  const taskFull = () => activeCount() >= (state?.policy?.maxParallel ?? 1)
  const sync=()=>{controls();save()}
  const talk=mountDiscussion(host,{api,change:sync,activity:controls,restart:abandonDiscussion,accountName:pick=>discussionName(state,pick)})
  const style=mountStyles(host,{api,change:sync})
  const confirmPlan=mountConfirm(host,{submit:submitVideo,edit:value=>{edited=value&&{...value,paused:talk.paused};save()},
    choose:value=>{production=value;save()}})

  const drafts=draftStore(api,$('.co-save'))
  const picker=mountDraftPicker({store:drafts,open:switchDraft,report:text=>warning.textContent=text})
  function save() {
    if (!loaded) return
    drafts.save({text:prompt.value,source,choice,job,uncertain,pendingJob,portraits,intent,edited,production,
      discussion:talk.value,pausedStep:talk.pausedStep,style:style.selected,attachments})
  }
  function accounts() {
    fillAccounts(alias,state,talk.value||choice,!!talk.value)
    talk.showAccount()
    confirmPlan.updateAccounts(state)
  }
  function controls() {
    picker.disabled=!loaded||sending
    prompt.disabled = busy()
    for (const btn of form.querySelectorAll('button,select,input')) btn.disabled = busy()
    clear.hidden = !loaded || sending || !(uncertain||talk.value||prompt.value||attachments.length||source||portraits.length)
    talk.disable(busy())
    const unavailable=!state?.accounts?.some(a=>{const info=state.accountInfo?.find(x=>x.alias===a);return !info?.busy&&!info?.needsLogin&&!info?.signingIn})
    const missing=unavailable||alias.selectedOptions[0]?.disabled||changedAccount(state,choice)
    alias.disabled = busy() || !!talk.value || !state?.accounts?.length
    const blocked=busy()||!style.selected
    generate.disabled=blocked||(talk.waiting&&!talk.paused)||taskFull()||unavailable||!(prompt.value.trim()||talk.reply)
    const locked=talk.value&&state?.accountInfo?.find(a=>a.key&&a.key===talk.value.key)
    send.disabled=blocked||talk.waiting||!!locked?.busy||(!talk.value&&!!missing)||!prompt.value.trim()
    send.title=talk.waiting?'等待上一轮回复':locked?.busy?'讨论账号正在制作':
      !talk.value&&missing?state?.issue||'请检查账号':'Enter 仅发送文字给 Muse，素材将在确认生成时上传'
    prompt.placeholder=talk.paused?'输入完整制作要求，或续查原讨论…':talk.value?'继续讨论，或确认方案生成视频…':'描述你的想法，或拖入参考素材…'
    alias.title=talk.value?'讨论锁定在 '+discussionName(state,talk.value)+'，生成前可另选制作账号':'讨论账号 · '+(alias.selectedOptions[0]?.text||'')
    if(!$('#create-style').options.length)$('#create-style').disabled=true
    $('#edit-style').disabled=busy()||!style.selected
    form.classList.toggle('co-busy', sending)
    if (uncertain && !sending) warning.textContent = '发送结果待确认，请先到作品中核对，勿重复发送。'
  }
  function tokens(){return mentions(prompt.value,names)}
  function characters() { return [...new Set([...portraits,...tokens().map(t=>t.name)])] }
  function type(a,i){return materialRole(a,i,attachments,shown.length)}
  const portrait = name => '/api/character?name=' + encode(name)
  function enlarge(a, url, purpose) {
    const media = thumb(url,a.mime.startsWith('video/'))
    if (media.tagName === 'VIDEO') media.controls = true
    $('dialog strong').textContent = a.name
    $('dialog section').replaceChildren(media)
    const opts = a.mime.startsWith('video/') ? [roleMotion,'场景参考','画面参考'] : [roleImage,'场景参考','画面参考',roleMotion]
    role.replaceChildren(...[...new Set([purpose,...opts])].map(x=>new Option(x,x)))
    role.disabled = !!a.character
    role.onchange = () => { a.role = role.value; save() }
    preview.showModal()
  }
  $('dialog button').onclick = () => preview.close()
  preview.onclose = () => {
    $('dialog section').replaceChildren()
    draw()
    controls()
  }

  function draw() {
    shown = characters()
    strip.replaceChildren()
    objectUrls.splice(0).forEach(url => URL.revokeObjectURL(url))
    parent.hidden = !source
    if (source) $('.co-parent span').textContent = (source.fork ? '复用 ' : '重做 ') + source.title + ' · ' + source.number
    const mentioned = shown.map(name=>({ name,character:true,role:roleImage,mime:'image/jpeg' }))
    for (const a of [...mentioned,...attachments]) {
      const url = a.character ? portrait(a.name) : a.file ? URL.createObjectURL(a.file) :
        '/api/input?name='+encode(source.name)+'&index='+a.index
      if (a.file) objectUrls.push(url)
      const purpose = type(a,attachments.indexOf(a))
      const tile = node('div'), open = node('button'), remove = node('button','×')
      open.type = remove.type = 'button'
      open.title = a.name + ' · ' + purpose
      open.setAttribute('aria-label', '查看 ' + open.title)
      const media = thumb(url,a.mime.startsWith('video/'))
      media.onerror = () => { if (media.isConnected) media.replaceWith(node('small','预览不可用')) }
      open.append(media,node('span',a.character ? a.name : purpose))
      open.onclick = () => enlarge(a, url, purpose)
      remove.setAttribute('aria-label', '移除 ' + a.name)
      remove.onclick = () => {
        if (a.character) {
          portraits=portraits.filter(name=>name!==a.name)
          for (const t of tokens().reverse()) if (t.name === a.name)
            prompt.setRangeText('',t.at,t.at+1+t.name.length,'preserve')
        } else attachments.splice(attachments.indexOf(a),1)
        changed()
      }
      tile.append(open,remove)
      strip.append(tile)
    }
  }
  function changed() {
    warning.textContent = ''
    hideMenu()
    draw()
    controls()
    save()
  }
  function add(items) {
    if (busy()) return
    const valid = [...items].filter(f=>f.size && /^(image|video)\//.test(mediaType(f.name,f.type)))
    const inherited = attachments.findIndex(a=>!a.file)
    attachments.splice(inherited < 0 ? attachments.length : inherited, 0,
      ...valid.map(file=>({file,name:file.name,mime:mediaType(file.name,file.type)})))
    changed()
    if (valid.length !== items.length) warning.textContent = '有文件无法添加，请选择图片、GIF 或视频。'
    prompt.focus()
  }
  $('.co-add').onclick = () => files.click()
  files.onchange = () => { add(files.files); files.value = '' }
  document.addEventListener('paste', e => {
    if (!host.getClientRects().length || preview.open || busy() || !e.clipboardData?.files.length) return
    if (e.target !== document.body && !form.contains(e.target)) return
    e.preventDefault()
    add(e.clipboardData.files)
  })
  for (const event of ['dragover','dragleave','drop']) document.addEventListener(event, e => {
    if (!host.getClientRects().length || !e.dataTransfer?.types.includes('Files')) return
    e.preventDefault()
    const accept = !host.querySelector('dialog[open]') && !busy()
    form.classList.toggle('co-over', accept && event === 'dragover')
    if (event === 'drop' && accept) add(e.dataTransfer.files)
  })

  function hideMenu() {
    if(menu.hidden)return
    menu.hidden = true
    mention.setAttribute('aria-expanded','false')
  }
  function insertCharacter(name,start=prompt.selectionStart){
    if(busy())return
    const space=start && !/\s/.test(prompt.value[start-1]) ? ' ' : ''
    prompt.setRangeText(space+'@'+name+' ',start,prompt.selectionEnd,'end')
    changed()
    prompt.focus()
  }
  function suggest(typed = false) {
    const end = prompt.selectionStart
    const suffix = prompt.value.slice(0,end).match(/(?<![A-Za-z0-9._-])@([^@\s]*)$/u)
    const query = typed ? suffix?.[1] : ''
    if (query == null || (typed && names.includes(query))) return hideMenu()
    const choices = names.filter(n=>n.startsWith(query))
    if (!choices.length && typed) return hideMenu()
    menu.replaceChildren()
    if (!choices.length) menu.append(node('span','暂无角色'))
    for (const name of choices) {
      const option = node('button')
      option.type = 'button'
      option.append(thumb(portrait(name),false),node('span',name))
      option.onclick = () => {
        // 只补全所选角色的前缀，保留紧跟在角色名后的动作描述。
        const start = suffix && name.startsWith(suffix[1]) && !names.includes(suffix[1]) ? suffix.index : end
        insertCharacter(name,start)
      }
      menu.append(option)
    }
    menu.hidden = false
    mention.setAttribute('aria-expanded','true')
  }
  mention.onclick = () => menu.hidden ? suggest() : hideMenu()
  document.addEventListener('pointerdown', e => { if (!menu.contains(e.target) && e.target!==mention) hideMenu() })
  form.addEventListener('keydown', e => { if (e.key==='Escape') hideMenu() })
  prompt.oninput = e => {
    if (JSON.stringify(shown) !== JSON.stringify(characters())) draw()
    if (!e.isComposing) suggest(true)
    controls()
    save()
  }
  prompt.onkeydown = e => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode===229 || e.repeat) return
    e.preventDefault()
    if (!menu.hidden && menu.querySelector('button')) menu.querySelector('button').click()
    else if (!send.disabled) form.requestSubmit()
  }
  alias.onchange = () => { choice=pickAccount(state,alias.value); production=undefined; accounts(); controls(); save() }
  $('.co-parent button').onclick = () => {
    source = undefined
    attachments = attachments.filter(a=>a.file)
    changed()
  }
  function reset() {
    uncertain = sending = false
    pendingJob=undefined
    job = crypto.randomUUID()
    portraits=[]
    intent=edited=production=undefined
    talk.restore()
    prompt.value = ''
    attachments = []
    source = choice = undefined
    accounts()
    changed()
  }
  clear.onclick = async () => {
    const message=uncertain?'发送结果待核实，清空后请到作品中续查。已提交的云端任务仍会继续。':
      '输入、讨论和所选素材将从当前草稿清除。已发送的内容会保留在原会话。'
    if (await ask('清空当前草稿？',message,'清空草稿',{danger:true})) reset()
  }
  function abandonDiscussion(){
    job=crypto.randomUUID()
    talk.restore()
    intent=edited=production=choice=undefined
    accounts()
    changed()
    prompt.focus()
  }
  form.onsubmit = async e => {
    e.preventDefault()
    if (send.disabled || busy()) return
    sending=true
    intent={text:prompt.value.trim(),step:talk.value?.turns.length||0}
    warning.textContent=''
    hideMenu()
    sync()
    try{
      await drafts.flush()
      const who=talk.value||choice
      await talk.ask({name:job,...intent,alias:who?.alias||'',accountKey:who?.key,style:style.selected,
        roles:[...characters().map(()=>roleImage),...attachments.map(type)]})
      acceptDiscussion()
    }catch(err){
      warning.textContent=err.message
      try {await recoverDiscussion()}
      catch(problem){warning.textContent+='。'+problem.message}
    }finally{
      sending=false
      accounts()
      draw()
      sync()
      if(host.getClientRects().length)prompt.focus()
    }
  }
  function acceptDiscussion(){
    if(talk.value)production??={alias:talk.value.alias,key:talk.value.key}
    if(!intent||talk.value?.turns[intent.step]?.text!==intent.text)return
    portraits=characters()
    if(intent.text===prompt.value.trim())prompt.value=''
    intent=undefined
  }
  async function recoverDiscussion(pausedStep){
    const name=job
    const local=await api('discussion',{action:'read',name})
    if(name!==job||local.status==='empty')return
    talk.restore(local,pausedStep)
    acceptDiscussion()
  }
  // 外部 Agent 可在工作台打开期间接续同一讨论。制作前只读本地会话，变化时重新核对。
  async function refreshDiscussion(snapshot){
    if(!snapshot.discussion||snapshot.paused)return
    const local=await api('discussion',{action:'read',name:snapshot.job})
    if(job!==snapshot.job||local.status==='empty'||JSON.stringify(local)===JSON.stringify(talk.value))return
    talk.restore(local)
    acceptDiscussion()
    accounts()
    sync()
    throw Error('讨论已更新，请核对最新回复后再生成。')
  }
  function capture(){
    const inputs=attachments.map((a,i)=>({...a,role:type(a,i)}))
    const meta={style:style.selected,characters:characters(),parent:source?.name,fork:source?.fork,
      files:inputs.filter(a=>a.file).map(({name,mime,role})=>({name,mime,role})),
      inherit:inputs.filter(a=>!a.file).map(({index,role})=>({index,role}))}
    return {idea:prompt.value.trim(),paused:talk.paused,proposal:talk.reply,proposalStyle:talk.reply&&talk.value?.turns.at(-1)?.style,
      discussion:talk.value&&{alias:talk.value.alias,key:talk.value.key},job,meta,inputs}
  }
  function changedSince(snapshot){
    const latest=capture()
    return JSON.stringify(latest)!==JSON.stringify(snapshot)||
      latest.inputs.some((a,i)=>a.file!==snapshot.inputs[i].file)
  }
  let previewing=false
  generate.onclick=async()=>{
    if(generate.disabled||previewing)return
    hideMenu()
    const snapshot=capture()
    previewing=true
    warning.textContent=''
    try{
      await refreshDiscussion(snapshot)
      const preview=await api('creation-preview',snapshot.meta)
      if(changedSince(snapshot))throw Error('素材或方案已变化，请重新点击「生成视频」核对。')
      const refreshed=style.sync(preview.settings)
      const picked=production??talk.value??choice??pickAccount(state)
      confirmPlan.open(snapshot,preview,!!edited?.paused===snapshot.paused?edited:undefined,refreshed,state,picked)
    }catch(e){warning.textContent=e.message}
    finally{previewing=false}
  }
  async function submitVideo(text,{snapshot,revision,producer}){
    try{await refreshDiscussion(snapshot)}catch(e){warning.textContent=e.message;return}
    if(changedSince(snapshot)){
      warning.textContent='素材、角色或方案已变化，请重新点击「生成视频」核对。'
      return
    }
    if(changedAccount(state,producer)){
      warning.textContent='制作账号已变化，请重新选择制作账号。'
      return
    }
    if(generate.disabled||busy()||producer.alias&&state.accountInfo?.some(a=>a.alias===producer.alias&&(a.busy||a.needsLogin||a.signingIn))){
      warning.textContent='当前无法提交，请先核对账号和任务状态。'
      return
    }
    const formData = new FormData()
    formData.set('mode','direct')
    formData.set('confirmed','1')
    formData.set('revision',revision)
    formData.set('style',snapshot.meta.style)
    // 暂停中的讨论要保留原编号，新制作使用独立回执，响应丢失时按该编号核对。
    pendingJob=snapshot.paused?crypto.randomUUID():snapshot.job
    formData.set('name',pendingJob)
    formData.set('alias',producer.alias)
    if(producer.key)formData.set('accountKey',producer.key)
    formData.set('prompt',text)
    if (snapshot.meta.parent) {
      formData.set('parent',snapshot.meta.parent)
      if (snapshot.meta.fork) formData.set('fork','1')
    }
    for (const name of snapshot.meta.characters) formData.append('characters',name)
    snapshot.inputs.forEach(a => {
      if (a.file) {
        formData.append('files',a.file,a.name)
        formData.append('roles',a.role)
      } else {
        formData.append('inherit',a.index)
        formData.append('inheritRoles',a.role)
      }
    })
    sending = uncertain = true
    warning.textContent = ''
    hideMenu()
    controls()
    save()
    let result
    try { await drafts.flush() }
    catch(err){
      sending=uncertain=false
      pendingJob=undefined
      warning.textContent='草稿未保存，尚未提交 · '+err.message
      controls()
      return
    }
    try { result=await api('jobs/deliver',formData) }
    catch (err) {
      sending = false
      uncertain = err.submission!=='not_sent'
      if(!uncertain)pendingJob=undefined
      warning.textContent = err.message
      controls()
      save()
      return
    }
    finishSubmission()
    await submitted(result.name)
  }
  function finishSubmission(){
    if(!pendingJob||pendingJob===job)return reset()
    sending=uncertain=false
    pendingJob=undefined
    if(edited?.paused)edited=undefined
    prompt.value=''
    accounts()
    changed()
  }

  function update(next, characterNames) {
    if (JSON.stringify(next?.accounts) !== JSON.stringify(state?.accounts) ||
        JSON.stringify(next?.accountInfo) !== JSON.stringify(state?.accountInfo) ||
        next?.phase !== state?.phase || next?.alias !== state?.alias) {
      state = next
      accounts()
    } else state = next
    if (characterNames && JSON.stringify(names) !== JSON.stringify(characterNames)) {
      names = [...characterNames]
      draw()
    }
    if (loaded && uncertain && !sending && state?.jobs?.some(j=>j.name === (pendingJob||job))) {
      const original = pendingJob||job
      finishSubmission()
      submitted(original)
    }
    controls()
  }
  async function revise(detail, fork = false) {
    if (busy()) { warning.textContent = '请先等待草稿恢复或核对上一笔提交。'; return false }
    if ((prompt.value.trim() || talk.value || attachments.length || source) &&
        !await ask('另开草稿继续创作？','当前草稿会保留，之后可从草稿列表打开。','新建草稿')) return false
    if(!await newDraft())return false
    const { project,version,inputs } = detail
    source = {name:version.name,title:project.title,number:version.number,fork}
    attachments = inputs.map(({name,mime,role},index)=>({ name,mime,role,index }))
    attachments.forEach((a,i)=>{ a.role ||= type(a,i) })
    changed()
    return true
  }
  async function restore(saved){
    if(!saved){reset();return}
    prompt.value=saved.text||''
    choice=restorePick(saved.choice)
    source=saved.source
    job=saved.job
    uncertain=saved.uncertain
    pendingJob=saved.pendingJob
    portraits=saved.portraits||[]
    intent=saved.intent
    edited=saved.edited
    production=restorePick(saved.production)
    talk.restore(saved.discussion,saved.pausedStep)
    attachments=saved.attachments
    try{await recoverDiscussion(saved.pausedStep)}
    catch(e){warning.textContent=e.message}
  }
  async function switchDraft(id,first=false){
    if(!first&&(!loaded||sending||previewing))throw Error('正在处理当前草稿，请稍后再试')
    if(!first){
      await drafts.settled()
      if(drafts.failed&&!await ask('放弃当前改动？','当前改动未保存，切换草稿后将丢失。','放弃并切换',{danger:true}))return false
    }
    loaded=false
    controls()
    hideMenu()
    warning.textContent=''
    try{
      const form=first?await drafts.start():await drafts.load(id)
      await restore(form)
      await style.load(form?.style)
      return true
    }finally{
      loaded=true
      accounts()
      draw()
      update(state)
      if(focused)prompt.focus()
    }
  }
  async function newDraft(){
    try{return await switchDraft(null)}
    catch(e){warning.textContent=e.message;return false}
  }
  controls()
  switchDraft(null,true).catch(e=>{warning.textContent=e.message})
  return { get needsJobs(){return uncertain&&!sending}, update, revise, newDraft, insertCharacter, flush:drafts.flush, mountPrompts:style.mountPrompts, focus() { focused = true; prompt.focus() } }
}
