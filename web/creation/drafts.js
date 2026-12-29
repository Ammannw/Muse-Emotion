import {workspaceFetch,workspaceId} from '../workspace.js'

// 旧草稿只有同一浏览器、同一端口可以读取。成功保存到工作区后才记录已接手，保留原件。
async function previousDraft(workspace) {
  const name='muse-video-drafts-'+workspace
  if (!(await indexedDB.databases()).some(db=>db.name===name)) return null
  return new Promise((resolve,reject)=>{
    const open=indexedDB.open('muse-video-drafts-'+workspace,1)
    open.onupgradeneeded=()=>open.result.createObjectStore('create')
    open.onerror=()=>reject(open.error)
    open.onsuccess=()=>{
      const db=open.result
      db.onversionchange=()=>db.close()
      const tx=db.transaction('create')
      const form=tx.objectStore('create').get('form')
      const files=tx.objectStore('create').get('files')
      tx.oncomplete=()=>resolve({db,form:form.result,files:files.result||[]})
      tx.onabort=()=>reject(tx.error)
    }
  })
}

function snapshot({attachments,...values}){
  const form=structuredClone(values)
  form.attachments=attachments.map(({file,...meta})=>({...meta,local:!!file}))
  const files=attachments.flatMap(a=>a.file?[a.file]:[])
  const empty=!(form.text?.trim()||form.source||form.discussion||form.intent||form.uncertain||
    form.portraits?.length||attachments.length||form.edited)
  return {form,files,empty}
}

export function draftStore(api,notice){
  let id=crypto.randomUUID(),revision=0,stored=[],pending,worker,lastError
  const list=()=>api('drafts')
  const select=id=>api('drafts',{action:'select',id})
  async function write(doc){
    const {form,files,empty}=doc
    if(empty){
      if(revision){
        await api('drafts',{id,revision,action:'discard'})
        id=crypto.randomUUID(); revision=0; stored=[]
      }
      return
    }
    const data={action:'save',id,revision,form}
    let body=data
    if(files.length!==stored.length || files.some((f,i)=>stored[i]!==f)){
      body=new FormData()
      body.set('draft',JSON.stringify(data))
      for(const f of files)body.append('files',f,f.name)
    }
    const result=await api('drafts',body)
    revision=result.revision
    stored=files
  }
  // 未完成的写入先落盘；连续编辑只排队最后一份快照，不重复上传相同附件。
  async function drain(){
    while(pending){
      const next=pending
      pending=null
      try{await write(next);lastError=null;notice.textContent=''}
      catch(e){lastError=e;notice.textContent='草稿未保存 · '+e.message}
    }
    worker=null
  }
  function save(values){
    pending=snapshot(values)
    worker??=drain()
  }
  async function settled(){while(worker)await worker}
  async function flush(){
    await settled()
    if(lastError)throw lastError
  }
  async function load(key){
    await settled()
    if(!key){
      await select(null)
      lastError=null; notice.textContent=''
      id=crypto.randomUUID();revision=0;stored=[]
      return null
    }
    const entry=await api('drafts?id='+encodeURIComponent(key))
    const form=entry.form
    const files=await Promise.all(entry.files.map(async file=>{
      const query=new URLSearchParams({id:key,index:file.index,revision:entry.revision})
      const response=await workspaceFetch('/api/drafts?'+query)
      if(!response.ok)throw Error('草稿素材不可用，请重新打开草稿')
      const result=new File([await response.blob()],file.name,{type:file.mime})
      form.attachments[file.index].file=result
      return result
    }))
    const active=await select(key)
    if(active.revision!==entry.revision)throw Error('草稿刚刚有变化，请重新打开')
    id=key;revision=entry.revision;stored=files
    lastError=null;notice.textContent=''
    return form
  }
  async function start(){
    const workspace=await workspaceId()
    let {active,items}=await list()
    const key='draft-copied-'+workspace
    try {
      if(!localStorage.getItem(key)){
        const legacy=await previousDraft(workspace)
        legacy?.db.close()
        if(legacy?.form){
          const {form,files}=legacy
          const doc=snapshot({...form,attachments:(form.attachments||[]).map((a,i)=>({...a,file:files[i]}))})
          if(!doc.empty){
            id=form.job
            if(!items.some(item=>item.id===id))await write(doc)
            active??=id
          }
          localStorage.setItem(key,'1')
        }
      }
    }catch(e){
      notice.textContent='旧草稿仍在此浏览器，读取未完成 · '+e.message
      id=crypto.randomUUID();revision=0;stored=[]
    }
    return active?load(active):null
  }
  return {list,start,save,settled,flush,load,get failed(){return lastError},get active(){return revision?id:null}}
}
