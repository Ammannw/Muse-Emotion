// 候选仅来自本轮已经核实的回复，下载时后台按标识再次核对原会话。
export function candidateButtons({node,action,api,candidates,name,dialog,reload,status,received}){
  const choices=node('div','session-files')
  for(const [i,candidate] of candidates.entries()){
    const size=candidate.byteLen?' · '+(candidate.byteLen/1048576).toFixed(2)+' MB':''
    const pick=action('取回 '+(i+1)+' · '+candidate.name+size,'retrieve-'+i,async()=>{
      for(const b of choices.children)b.disabled=true
      reload.disabled=true
      status.textContent='核对原会话并下载所选附件…'
      try{
        const result=await api('control',{action:'retrieve',name,candidate:candidate.key})
        if(result.status!=='downloaded')throw Error(result.message||'请核对任务进度')
        dialog.close()
        await received(name)
      }catch(error){
        status.textContent=error.message
        status.className='error'
        for(const b of choices.children)b.disabled=false
      }finally{reload.disabled=false}
    })
    choices.append(pick)
  }
  return choices
}
