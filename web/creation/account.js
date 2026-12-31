// 账号别名可以更改或复用。选择时同时保存当时的身份摘要，提交时不得按旧别名重新取值。
export function pickAccount(state,alias=''){
  return {alias,key:alias?state?.accountInfo?.find(a=>a.alias===alias)?.key:undefined}
}

export function restorePick(value){
  return typeof value==='string'?{alias:value}:value
}

export function changedAccount(state,pick){
  if(!pick?.alias)return false
  if(!state?.accounts?.includes(pick.alias))return true
  const current=pickAccount(state,pick.alias)
  return current.key!==pick.key||(!current.key&&!!state.accountInfo?.some(a=>a.key))
}

export function discussionName(state,pick){
  if(!changedAccount(state,pick))return pick.alias
  const original=pick.key&&state?.accountInfo?.find(a=>a.key===pick.key)
  return original?.alias||'原讨论账号'
}

export function fillAccounts(select,state,pick,locked=false){
  const list=state?.accounts||[]
  const options=[new Option(list.length?'自动选择':'本地草稿','')]
  for(const alias of list){
    const option=new Option(alias,alias)
    const entry=state.accountInfo?.find(a=>a.alias===alias)
    if(entry?.busy||entry?.needsLogin||entry?.signingIn){
      option.textContent=alias+(entry.busy?' · 制作中':entry.signingIn?' · 登录中':' · 需登录')
      option.disabled=true
    }
    options.push(option)
  }
  const changed=changedAccount(state,pick)
  if(changed){
    const old=new Option(locked?discussionName(state,pick):'请重新选择账号','')
    old.disabled=true
    options.push(old)
  }
  select.replaceChildren(...options)
  if(changed)select.selectedIndex=options.length-1
  else select.value=pick?.alias||''
}
