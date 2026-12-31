import { fillAccounts, pickAccount, changedAccount, discussionName } from './account.js'

// 确认前才选择制作账号。服务器给出的 prefix 与编辑框合成最终正文，不携带讨论会话和历史消息。
export function mountConfirm(host,{submit,edit,choose}) {
  const dialog=document.createElement('dialog')
  dialog.className='co-options co-confirm'
  dialog.setAttribute('aria-label','确认生成视频')
  dialog.innerHTML=`
    <div class="heading"><h2>确认创作方案</h2><button type="button" class="close" aria-label="关闭方案">×</button></div>
    <div class="co-transfer">
      <label>制作账号<select id="production-alias"></select></label>
      <p class="co-summary"></p>
    </div>
    <small class="co-routing"></small>
    <div class="co-legacy" hidden></div>
    <label>制作要求<textarea rows="6" spellcheck="false" aria-label="制作要求"></textarea></label>
    <p class="co-references"></p>
    <p class="co-review-warning" role="status"></p>
    <details><summary>查看完整发送稿</summary><p></p></details>
    <div class="buttons"><button type="button" class="co-back">再改改</button><button type="button" class="primary" id="confirm-generate">确认生成</button></div>`
  host.append(dialog)
  const $=s=>dialog.querySelector(s)
  const text=$('textarea'),confirm=$('#confirm-generate'),account=$('#production-alias')
  const details=$('details')
  const cancel=()=>dialog.close()
  $('.co-back').onclick=cancel
  $('.close').onclick=cancel
  let candidate,confirmed,prefix,state
  function paint(){
    const {snapshot,producer}=confirmed
    const changed=changedAccount(state,producer)
    confirm.disabled=changed||!text.value.trim()||account.selectedOptions[0]?.disabled||!account.options.length
    const source=snapshot.discussion&&discussionName(state,snapshot.discussion)
    const destination=account.value?'「'+account.value+'」':'自动选定的账号'
    const transfer=source&&source!==account.value?'讨论留在「'+source+'」，由'+destination:''
    $('.co-routing').textContent=changed?'原制作账号已变更或无法核实，请重新选择制作账号。':
      state.accountInfo?.some(a=>a.alias===producer.alias&&a.busy)?'该账号正在制作，请选择空闲账号或自动选择。':
      snapshot.paused?'仅使用当前稿和所选素材，原讨论保留，可稍后续查。':
      (transfer||'制作时')+'新开会话'+(source?'，不带聊天记录。':'。')
    $('.co-routing').classList.toggle('error',changed)
    $('details p').textContent=prefix+text.value.trim()
  }
  account.onchange=()=>{
    confirmed.producer=pickAccount(state,account.value)
    choose(confirmed.producer)
    updateAccounts(state)
  }
  text.oninput=()=>{
    edit(text.value===candidate?undefined:{candidate,text:text.value})
    paint()
  }
  function showLegacy(rows=[]){
    const host=$('.co-legacy')
    host.hidden=!rows.length
    host.replaceChildren()
    for(const row of rows){
      const label=document.createElement('label')
      label.textContent=row.number+' 原稿 · 未自动带入'
      const source=document.createElement('textarea')
      source.readOnly=true
      source.rows=6
      source.value=row.text
      label.append(source)
      const actions=document.createElement('div')
      actions.className='bottom'
      const note=document.createElement('small')
      note.textContent='选取要沿用的段落，填入后请删去旧操作要求。'
      const insert=document.createElement('button')
      insert.type='button'
      insert.textContent='填入全文'
      source.onselectionchange=()=>{
        insert.textContent=source.selectionStart===source.selectionEnd?'填入全文':'填入选中内容'
      }
      insert.onclick=()=>{
        const selected=source.value.slice(source.selectionStart,source.selectionEnd)
        text.value=[selected||source.value,text.value].filter(Boolean).join('\n\n')
        text.oninput()
        text.focus()
        text.setSelectionRange(0,0)
      }
      actions.append(note,insert)
      host.append(label,actions)
    }
  }
  confirm.onclick=()=>{
    if(!dialog.open||confirm.disabled||!text.value.trim())return
    dialog.close()
    submit(text.value.trim(),confirmed)
  }
  function updateAccounts(next){
    state=next
    if(!dialog.open)return
    fillAccounts(account,state,confirmed.producer)
    paint()
  }
  function open(snapshot,preview,edited,refreshed,next,picked){
    const {idea,proposal,proposalStyle}=snapshot
    const {material,style,opinions,previous,revision,filesForMuse}=preview
    confirmed={snapshot,revision,producer:picked}
    state=next
    prefix=preview.prefix
    candidate=[proposal,idea].filter(Boolean).join('\n\n')
    text.value=edited?.candidate===candidate?edited.text:candidate
    showLegacy(preview.legacy)
    fillAccounts(account,state,picked)
    const changed=proposalStyle&&proposalStyle!==snapshot.meta.style
    $('.co-review-warning').textContent=[changed&&'讨论后切换了画面风格，请核对制作要求中的原有描述。',refreshed&&'风格或提示词已更新，请重新核对。'].filter(Boolean).join(' ')
    details.open=refreshed||!!changed
    const references=material.map((f,index)=>[f.character&&'@'+f.character,f.name,f.role,
      filesForMuse[index].name!==f.name&&'→ '+filesForMuse[index].name].filter(Boolean).join(' · '))
    $('.co-references').textContent=references.join('\n')
    $('.co-summary').textContent=[style,material.length?material.length+' 份素材':'纯文字',
      previous&&'含前版创意',opinions.length&&opinions.length+' 条批注'].filter(Boolean).join(' · ')
    paint()
    dialog.showModal()
    dialog.scrollTop=0
    text.focus({preventScroll:true})
  }
  return {open,updateAccounts}
}
