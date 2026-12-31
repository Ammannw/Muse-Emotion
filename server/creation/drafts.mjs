import {rm} from 'node:fs/promises'
import { createWriteStream, lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { workspace, writeAtomic } from '../projects.mjs'
import { directory } from '../runs.mjs'
import { VideoError } from '../video.mjs'

const editor=root=>directory(directory(workspace(root),'drafts'),'editor')
const uuid=id=>typeof id==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
const stat=file=>lstatSync(file,{throwIfNoEntry:false})
const filename=s=>typeof s==='string' && s && !/[\\/:\x00-\x1f]/.test(s)
const conflict=()=>new VideoError('草稿已更新或清空，请保留输入内容后重新打开草稿')

// 只存编辑器持有的表单。讨论区公开的 key 是身份摘要，原始会话与回执永远留在原目录。
function checkFields(value) {
  if (!value || typeof value!=='object') return
  if ('path' in value || 'sessionId' in value || 'accountKey' in value)
    throw new VideoError('草稿不能包含文件路径或讨论回执')
  for (const child of Object.values(value)) checkFields(child)
}

function attachments(form) {
  checkFields(form)
  const {discussion,source}=form||{}
  if (!uuid(form?.job) || (form.pendingJob!=null&&!uuid(form.pendingJob)) || !Array.isArray(form.attachments) ||
      (form.text!=null && typeof form.text!=='string') ||
      (source && !filename(source.name)))
    throw new VideoError('草稿内容无效，请核对来源和素材')
  if (discussion && (discussion.name!==form.job || !Array.isArray(discussion.turns) ||
      'baseline' in discussion ||
      discussion.turns.some(t=>typeof t?.text!=='string' || 'marker' in t || 'baseline' in t)))
    throw new VideoError('请核对草稿的讨论记录')
  const files=[]
  for (const [index,a] of form.attachments.entries()) {
    if (!filename(a?.name) || typeof a.local!=='boolean' ||
        typeof a.mime!=='string' || !/^(image|video)\/[^\x00-\x1f]+$/.test(a.mime) ||
        (!a.local && (!source || !Number.isSafeInteger(a.index) || a.index<0)))
      throw new VideoError('草稿附件信息不完整，请重新选择')
    if (a.local) files.push({index,name:a.name,mime:a.mime})
  }
  return files
}

function load(dir) {
  const file=join(dir,'index.json')
  try {
    const info=stat(file)
    if (!info) return {active:null,items:[]}
    if (!info.isFile()) throw Error('invalid index')
    const data=JSON.parse(readFileSync(file,'utf8'))
    if (!Array.isArray(data?.items)) throw Error('invalid index')
    const ids=new Set()
    for (const row of data.items) {
      const count=attachments(row.form).length
      if (!uuid(row.id) || ids.has(row.id) || !Number.isSafeInteger(row.revision) || row.revision<1 ||
          new Date(row.at).toISOString()!==row.at || (count ? !uuid(row.batch) : row.batch!==null))
        throw Error('invalid draft')
      ids.add(row.id)
    }
    if (data.active!==null && !ids.has(data.active)) throw Error('invalid selection')
    return data
  } catch (cause) {
    throw new VideoError('草稿无法读取，请核对 drafts/editor/index.json',{cause})
  }
}

function find(data,id) {
  const row=data.items.find(item=>item.id===id)
  if (!row) throw new VideoError('草稿不存在或已清空')
  return row
}

export function listDrafts(root) {
  const {active,items}=load(editor(root))
  return {active,items:items.map(({id,at,revision,form})=>{
    const idea=form.text?.trim() || form.discussion?.turns[0]?.text.trim()
    const title=idea?.split(/\r?\n/,1)[0] || form.source?.title || form.attachments[0]?.name || '未命名草稿'
    return {id,title,at,revision,count:form.attachments.length}
  })}
}

export function readDraft(root,id) {
  const {revision,form}=find(load(editor(root)),id)
  return {id,revision,form,files:attachments(form)}
}

// 文件目录及文件名均由服务端构造，不把素材原名、讨论编号或客户端路径拼进文件系统。
function batchDir(dir,id,batch) {
  if (!uuid(id) || !uuid(batch)) throw new VideoError('草稿附件编号无效')
  return directory(dir,id+'-'+batch)
}

export function draftFile(root,id,index,revision) {
  const dir=editor(root)
  const row=find(load(dir),id)
  if (revision!==row.revision) throw conflict()
  const files=attachments(row.form)
  const ordinal=files.findIndex(f=>f.index===index)
  if (ordinal<0) throw new VideoError('找不到草稿附件')
  const path=join(batchDir(dir,id,row.batch),String(ordinal))
  const info=stat(path)
  if (!info?.isFile() || !info.size) throw new VideoError('草稿附件无法读取，请核对草稿目录')
  return {path,mime:files[ordinal].mime}
}

async function removeBatch(dir,id,batch) {
  if (!batch) return
  try { await rm(batchDir(dir,id,batch),{recursive:true,force:true}) }
  catch (cause) { throw new VideoError('草稿附件清理失败，请核对 drafts/editor 目录',{cause}) }
}

export async function writeDraft(root,body,files) {
  const {action,id,revision,form}=body||{}
  const dir=editor(root)
  const index=join(dir,'index.json')
  let data=load(dir)
  if (action==='select') {
    const selected=id===null ? null : find(data,id)
    writeAtomic(index,{...data,active:id})
    return {id,revision:selected?.revision??0}
  }
  if (!uuid(id)) throw new VideoError('草稿编号无效')
  const prior=data.items.find(item=>item.id===id)
  if ((prior?.revision??0)!==revision) throw conflict()
  if (action==='discard') {
    if (!prior) throw new VideoError('草稿已清空')
    data.items=data.items.filter(item=>item.id!==id)
    if (data.active===id) data.active=null
    writeAtomic(index,data)
    await removeBatch(dir,id,prior.batch)
    return {id,revision:0}
  }
  if (action!=='save') throw new VideoError('未知草稿操作')
  const local=attachments(form)
  let batch=prior?.batch??null
  if (files===undefined) {
    const previous=prior ? attachments(prior.form) : []
    // 移除继承素材会改变表单下标，本地文件仍按相互之间的顺序对应。
    if (previous.length!==local.length || previous.some((p,i)=>p.name!==local[i].name || p.mime!==local[i].mime))
      throw new VideoError('草稿附件已变化，请重新保存素材')
  } else {
    if (!Array.isArray(files) || files.length!==local.length || files.some((file,i)=>
      !(file instanceof File) || !file.size || file.name!==local[i].name || file.type!==local[i].mime))
      throw new VideoError('草稿附件不匹配，请重新选择')
    batch=files.length ? randomUUID() : null
  }
  // 先把新附件写到独立批次，失败或其他窗口先保存时，仅清理本次未提交的文件。
  const changed=batch!==null && batch!==prior?.batch
  try {
    if (changed) {
      const folder=batchDir(dir,id,batch)
      mkdirSync(folder,{recursive:true})
      for (const [i,file] of files.entries()) {
        const path=join(folder,String(i))
        await pipeline(file.stream(),createWriteStream(path,{flags:'wx',flush:true}))
        if (stat(path)?.size!==file.size) throw new VideoError('草稿附件未完整写入')
      }
      // 单后台共用一个事件循环。最后一次异步操作后重新读全表，核对修订并同步原子替换。
      data=load(editor(root))
      if ((data.items.find(item=>item.id===id)?.revision??0)!==revision) throw conflict()
    }
    const row={id,form,batch,revision:revision+1,at:new Date().toISOString()}
    data.items=[row,...data.items.filter(item=>item.id!==id)]
    writeAtomic(index,{...data,active:id})
  } catch (cause) {
    if (changed) await removeBatch(dir,id,batch)
    if (cause instanceof VideoError) throw cause
    throw new VideoError('草稿或附件无法保存，请检查本地空间',{cause})
  }
  if (prior && prior.batch!==batch) await removeBatch(dir,id,prior.batch)
  return {id,revision:revision+1}
}
