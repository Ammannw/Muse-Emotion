import { ask } from '../dialog.js'

// 每条草稿使用自己的会话和回执。只有新消息触发 send，刷新与网络错误都只读或续查。
export function mountDiscussion(host,{api,change,activity,restart,accountName}) {
  const panel=document.createElement('section')
  panel.className='co-talk'
  panel.hidden=true
  panel.innerHTML=`
    <div class="heading">
      <h2>草稿讨论 <small></small></h2>
      <button type="button" class="co-fresh">放弃讨论</button>
    </div>
    <div class="co-messages" role="log" aria-label="草稿对话"></div>
    <div class="co-wait" hidden><span role="status"></span><button type="button"></button></div>`
  host.prepend(panel)
  const messages=panel.querySelector('.co-messages')
  const status=panel.querySelector('.co-wait')
  const info=status.querySelector('span')
  const action=status.querySelector('button')
  const fresh=panel.querySelector('.co-fresh')
  const alias=panel.querySelector('small')
  let current, timer, watching=false, checking=false, issue='', generation=0, heldStep

  function line(text,role) {
    const el=document.createElement('p')
    el.className='co-'+role
    el.textContent=text
    messages.append(el)
  }
  function showAccount(){
    if(current)alias.textContent='已锁定 '+accountName(current)
  }
  function paint(){
    panel.hidden=!current
    if(!current)return
    showAccount()
    messages.replaceChildren()
    for(const turn of current.turns){
      line(turn.text,'user')
      if(turn.reply)line(turn.reply,'muse')
    }
    if(issue||current.status==='pending')paintStatus()
    else status.hidden=true
  }
  function paintStatus(){
    status.hidden=false
    info.textContent=issue||(watching?'等待 Muse 回复…':'已暂停')
    action.textContent=watching?'暂停等待':'续查回复'
    action.disabled=checking&&!watching
  }
  function pause(){
    clearTimeout(timer)
    generation++
    heldStep=undefined
    checking=false
    watching=false
  }
  async function check(){
    if(!current||checking)return
    const name=current.name,request=generation
    checking=true
    try{
      const result=await api('discussion',{name,action:'check'})
      if(request!==generation)return
      if(result.status==='empty')throw Error('尚未找到讨论记录，确认后可新开草稿。')
      if(result.status==='pending'){
        if(watching)timer=setTimeout(check,3200)
        return
      }
      current=result
      pause()
      issue=''
      paint()
      change()
      if(panel.getClientRects().length)messages.lastElementChild?.scrollIntoView({block:'nearest'})
    }catch(e){
      if(request!==generation)return
      pause()
      issue=e.message
      paintStatus()
      change()
    }finally{
      if(request===generation){
        checking=false
        if(current.status==='pending'){paintStatus();activity()}
      }
    }
  }
  fresh.onclick=async()=>{
    if(await ask('放弃讨论和已编辑的制作方案？','停止本地等待，保留输入框内容和素材。原会话中的消息仍会保留。','放弃讨论',{danger:true}))restart()
  }
  action.onclick=()=>{
    if(watching){pause();heldStep=current.turns.length}
    else{heldStep=undefined;watching=true;issue='';check()}
    paintStatus()
    change()
  }
  function restore(result,pausedStep){
    pause()
    issue=''
    current=result
    // 已暂停的这一轮即使有迟到回复，也要等用户点续查才进入制作要求。
    if(result&&pausedStep>0&&pausedStep===result.turns.length)heldStep=pausedStep
    if(heldStep&&result.status!=='pending'){
      const turns=result.turns.slice()
      const {text,style}=turns.at(-1)
      turns[turns.length-1]={text,style}
      current={...result,status:'pending',turns}
    }
    paint()
  }
  return {
    restore,showAccount,
    get value(){return current},
    get waiting(){return current?.status==='pending'},
    get pausedStep(){return heldStep},
    get paused(){return current?.status==='pending'&&!watching},
    get reply(){return current?.status==='replied'?current.turns.at(-1).reply:''},
    disable(value){fresh.disabled=value;action.disabled=value||checking&&!watching},
    async ask(body){
      const step=current?.turns.length||0
      const result=await api('discussion',{...body,action:'send',step})
      restore(result)
      if(result.status==='pending'){
        watching=true
        paintStatus()
        timer=setTimeout(check,1000)
      }
    }
  }
}
