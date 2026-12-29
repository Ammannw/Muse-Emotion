const $=id=>document.getElementById(id)
const sources={system:'系统',runtime:'本机',local:'手动选择',download:'工作台下载'}
function describe(media){
  if(media.received!=null)return '已下载 '+(media.received/1048576).toFixed(1)+' / 33.8 MB'
  return media.ready?sources[media.kind]+' · '+media.version.split('-')[0]:media.issue||'未配置'
}

export function setupEnvironment(api){
  let pending
  async function manage(action,label){
    if(action!=='install')return api('environment',{action})
    let done=false,timer
    const progress=async()=>{
      try{
        const {media}=await api('environment')
        if(!done&&media.received!=null)label.textContent=describe(media)
      }catch(e){if(!done)label.textContent=e.message}
      if(!done)timer=setTimeout(progress,1200)
    }
    timer=setTimeout(progress,800)
    try{return await api('environment',{action})}
    finally{done=true;clearTimeout(timer)}
  }
  function prepare(){
    if(pending)return pending
    const dialog=document.createElement('dialog')
    dialog.className='media-setup'
    dialog.setAttribute('aria-labelledby','media-title')
    dialog.innerHTML='<h2 id="media-title">准备视频工具</h2><p role="status">需要 FFmpeg 和 FFprobe。可选择本机的 ffmpeg.exe，或从 Gyan 下载约 34 MB 的工具包。</p><div class="buttons"><button>取消</button><button>使用本机版本</button><button class="primary">下载并继续</button></div>'
    const [cancel,pick,install]=dialog.querySelectorAll('button'),msg=dialog.querySelector('p')
    async function start(action){
      pick.disabled=install.disabled=true
      msg.textContent=action==='pick'?'请选择 ffmpeg.exe…':'正在下载并校验 FFmpeg…'
      cancel.textContent=action==='pick'?'取消':'后台下载'
      try{
        const result=await manage(action,msg)
        if(result.ready){dialog.close('ok');return}
        msg.textContent='请选择 ffmpeg.exe，或下载工具包。'
      }catch(e){
        msg.textContent=e.message
        install.textContent='重试下载'
      }finally{
        cancel.textContent='取消'
        pick.disabled=install.disabled=false
        if(!dialog.open)refresh()
      }
    }
    cancel.onclick=()=>dialog.close()
    pick.onclick=()=>start('pick')
    install.onclick=()=>start('install')
    pending=new Promise(resolve=>{
      dialog.onclose=()=>{dialog.remove();pending=null;resolve(dialog.returnValue==='ok')}
    })
    document.body.append(dialog)
    dialog.showModal()
    return pending
  }
  const core=$('env-core'),media=$('env-media'),issue=$('env-issue')
  const button=$('env-install'),pick=$('env-use'),check=$('env-check'),repair=$('env-repair')
  async function refresh(action){
    check.disabled=pick.disabled=button.disabled=true
    issue.hidden=true
    if(action)media.textContent=action==='install'?'正在下载并校验…':'正在检查…'
    try {
      if(action)await manage(action,media)
      const state=await api('environment')
      core.textContent=state.missing.length?'缺少 '+state.missing.join('、'):'核心组件齐全'
      if(state.browser===false)core.textContent+=' · 登录需 Edge 或 Chrome'
      if(state.installed&&!state.repair)core.textContent+=' · 修复包缺失'
      repair.hidden=!(state.repair&&window.chrome?.webview)
      media.textContent=describe(state.media)
      button.hidden=state.media.kind==='download'
      button.textContent=state.media.ready?'下载独立版':'下载'
    }catch(e){
      issue.textContent=e.message
      issue.hidden=false
      media.textContent='未就绪'
    }finally{check.disabled=pick.disabled=button.disabled=false}
  }
  check.onclick=()=>refresh()
  pick.onclick=()=>refresh('pick')
  button.onclick=()=>refresh('install')
  repair.onclick=()=>window.chrome.webview.postMessage({action:'repair'})
  return {refresh,prepare}
}
