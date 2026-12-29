// 同一页面的草稿、账号和作品共用首次取得的工作区。端口被复用时只允许刷新后重新绑定。
let binding,changed

async function identify() {
  try {
    const response=await fetch('/api/identity',{redirect:'error'})
    if (!response.ok) throw Error('无法读取工作区')
    const {app,workspace}=await response.json()
    if (app!=='muse-video'||typeof workspace!=='string'||!workspace) throw Error('工作区标识无效')
    return workspace
  } catch(cause) {
    throw Error('无法核对工作区，请确认工作台已启动后刷新页面',{cause})
  }
}

export function workspaceId() {
  return binding??=identify()
}

export async function workspaceFetch(url,options={}) {
  const workspace=await workspaceId()
  if (changed) throw changed
  const headers=new Headers(options.headers)
  headers.set('X-Muse-Workspace',workspace)
  headers.set('X-Muse-Video','1')
  let response
  try {
    response=await fetch(url,{...options,headers,mode:'same-origin',redirect:'error'})
  } catch(cause) {
    if (options.signal?.aborted) throw cause
    throw Error('工作台连接中断，请重新连接后核对任务',{cause})
  }
  const actual=response.headers.get('X-Muse-Workspace')
  if (actual && actual!==workspace) {
    changed=Error('工作区已切换，请先复制未保存内容，再刷新页面')
    throw changed
  }
  return response
}
