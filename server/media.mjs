import { join } from 'node:path'
import { constants, existsSync, copyFileSync, lstatSync, mkdirSync, readFileSync, unlinkSync, readdirSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { probe, encode, gifPresets, optionsOf } from './encode.mjs'
import { VideoError } from './video.mjs'
import { directory } from './runs.mjs'
import { locate, member, projectWrite, rel, saveProject, safeTitle, workspace, writeAtomic } from './projects.mjs'

function source(root,name) {
  const item=locate(root,name)
  if (!item.version.hasVideo || item.version.status!=='downloaded') throw new VideoError('本版没有核对通过的原片')
  return { ...item, file:member(item.run,'original.mp4') }
}
export async function clip(root,name) {
  return {...await probe(source(root,name).file),presets:gifPresets}
}

// 只信任本次服务实际编码并回读过的预览。索引不持有视频帧和 GIF 内容。
const previews=new Map()
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
function versionOf(file) {
  const {dev,ino,size,mtimeNs,ctimeNs}=lstatSync(file,{bigint:true})
  return [dev,ino,size,mtimeNs,ctimeNs].join('/')
}

async function reuse(file,raw) {
  const entry=previews.get(file)
  if(!entry || entry.version!==versionOf(file))return
  const meta=await entry.meta
  if(!isDeepStrictEqual(entry.request,optionsOf(meta,raw)))return
  const result=await entry.ready
  if(entry.version!==versionOf(file))return
  const stat=lstatSync(entry.path,{throwIfNoEntry:false})
  if(!stat?.isFile() || stat.size!==result.bytes)return
  const bytes=readFileSync(entry.path)
  if(digest(bytes)!==entry.digest)return
  return {key:entry.key,result,bytes}
}

function response(name,key,result) {
  return {...structuredClone(result),url:'/api/preview?name='+encodeURIComponent(name)+'&key='+key}
}

export async function preview(root,name,options) {
  const {file,run}=source(root,name)
  if(previews.has(file)){
    const hit=await reuse(file,options)
    if(hit)return response(name,hit.key,hit.result)
  }
  const key=randomUUID()
  const folder=join(run,'preview')
  const previous=existsSync(folder)?readdirSync(folder).filter(f=>/^[0-9a-f-]{36}\.gif$/.test(f)):[]
  const entry={version:versionOf(file),key,path:join(folder,key+'.gif'),meta:probe(file)}
  previews.set(file,entry)
  let result
  try {
    const src=await entry.meta
    entry.meta={width:src.width,height:src.height,duration:src.duration}
    entry.request=optionsOf(src,options)
    entry.ready=encode(file,entry.path,entry.request,src).then(output=>{
      if(entry.version!==versionOf(file))throw new VideoError('原片已变化，请重新打开剪辑器')
      entry.digest=digest(readFileSync(entry.path))
      return output
    })
    result=await entry.ready
  } catch(error) {
    if(previews.get(file)===entry)previews.delete(file)
    throw error
  }
  // 只回收本操作开始前产生的缓存，不动原片和归档导出。
  for (const f of previous) {
    try { unlinkSync(join(folder,f)) }
    catch (e) { if (e.code!=='ENOENT') console.warn('上次预览缓存仍在使用') }
  }
  return response(name,key,result)
}

export function previewFile(root,name,key) {
  if (!/^[0-9a-f-]{36}$/.test(key)) throw new VideoError('无效的预览标识')
  return member(directory(root,name),join('preview',key+'.gif'))
}

export async function exportGif(root,name,options={}) {
  const {file,dir}=source(root,name)
  using write=projectWrite(dir)
  const stem=new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID().slice(0,6)
  const dest=join(dir,'exports',stem+'.gif')
  const hit=await reuse(file,options)
  if(hit){
    mkdirSync(join(dir,'exports'),{recursive:true})
    // 从已校验的同一份字节独立写入，预览改写、清理都不会影响归档。
    writeFileSync(dest,hit.bytes,{flag:'wx'})
  }
  const result=hit ? structuredClone(hit.result) : await encode(file,dest,options)
  const record={ ...result,path:rel(root,dest),source:rel(root,file),at:new Date().toISOString() }
  writeAtomic(join(dir,'exports',stem+'.json'),record)
  // 编码期间可能刚收到意见，更新前重新取得工程。
  const {project,version}=locate(root,name)
  version.exports ??= []
  const index=version.exports.push(record)
  saveProject(root,project)
  return { ...record,index,url:exportUrl(name,index) }
}
export function exportUrl(name,index) {
  return '/api/gif?name='+encodeURIComponent(name)+'&index='+index
}
export function exportFile(root,name,index) {
  const { version }=locate(root,name)
  const pick=version.exports?.[index-1]
  if (!Number.isInteger(index) || index<1 || !pick) throw new VideoError('找不到该导出')
  if (!pick.availablePath) throw new VideoError('GIF 不在原位置')
  const file=member(workspace(root),pick.availablePath)
  if (!existsSync(file)) throw new VideoError('GIF 不在原位置')
  return file
}

export function adopt(root,name,index) {
  const file=exportFile(root,name,index)
  const { project,version }=locate(root,name)
  const work=workspace(root)
  const folder=directory(join(work,'成品'),safeTitle(project.character || '其他'))
  mkdirSync(folder,{recursive:true})
  const stem=safeTitle(project.title)
  const first=member(folder,stem+'.gif')
  const same=dest=>existsSync(dest) && readFileSync(dest).equals(readFileSync(file))
  const dest=existsSync(first)&&!same(first) ? member(folder,stem+'-'+version.number+'-'+index+'.gif') : first
  if (!same(dest)) {
    if (existsSync(dest)) throw new VideoError('成品目录有同名文件，请另取作品名')
    copyFileSync(file,dest,constants.COPYFILE_EXCL)
  }
  project.adopted={name,index,path:rel(root,dest),at:new Date().toISOString()}
  saveProject(root,project)
  return project.adopted
}
