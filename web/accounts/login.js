import {workspaceFetch} from '../workspace.js'

// 网络分块与进度行不一定对齐，一条消息也可能跨多个 UTF-8 块。
async function* updates(body) {
  let tail=''
  for await(const chunk of body.pipeThrough(new TextDecoderStream())) {
    const rows=(tail+chunk).split('\n')
    tail=rows.pop()
    for(const row of rows)if(row.trim())yield JSON.parse(row)
  }
  if(tail.trim())yield JSON.parse(tail)
}

export async function login(input,{signal,api,feedback,recheck,cancel}) {
  let saved=false
  const interrupted='登录连接中断，请先在账号列表核对结果。'
  try {
    const response=await workspaceFetch('/api/accounts',{method:'POST',signal,
      headers:{'Content-Type':'application/json',Accept:'application/x-ndjson'},
      body:JSON.stringify(input)})
    if(!response.ok)throw Error((await response.json()).error||interrupted)
    for await(const event of updates(response.body)) {
      if(event.error)throw Error(event.error)
      if(event.done===true)return event
      const {phase,message,retry}=event
      if(phase==='quota'){
        // 官网身份已核对并保存，此时关闭只结束等待，不撤销账号。
        saved=true
        cancel.textContent='关闭'
      }
      feedback.classList.remove('error')
      feedback.dataset.phase=phase
      feedback.textContent=message
      recheck.hidden=recheck.disabled=!retry
      recheck.onclick=!retry?null:async function check(){
        recheck.disabled=true
        try { await api('accounts/recheck',{id:retry}) }
        catch(error) {
          // 原登录请求可能已结束，或已发来下一次重检，不能覆盖新状态。
          if(recheck.onclick!==check)return
          feedback.classList.add('error')
          feedback.textContent=error.message
          recheck.disabled=false
        }
      }
    }
  } catch(error) {
    if(saved&&signal.aborted)return {message:'登录已保存'}
    if(error instanceof TypeError||error instanceof SyntaxError)throw Error(interrupted,{cause:error})
    throw error
  } finally {
    delete feedback.dataset.phase
    recheck.hidden=true
    recheck.onclick=null
  }
  throw Error(interrupted)
}
