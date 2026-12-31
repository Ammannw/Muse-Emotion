import {rm} from 'node:fs/promises'
import {writeUpload} from './ingest.mjs'
import { mkdtempSync, mkdirSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { join,basename,extname } from 'node:path'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import {mediaTools} from './environment.mjs'
import { VideoError } from './video.mjs'
import { ProjectDocumentError,register,writeAtomic,rel } from './projects.mjs'
import { probe } from './encode.mjs'
import { jobs } from './runs.mjs'

// 仅接受用户选中的本地视频。原文件副本单独留存，生成供浏览器逐帧选段的 H.264 工作副本。
export async function importVideo(root,form) {
  const input=form.get('video')
  if (!(input instanceof File) || !input.size || (!input.type.startsWith('video/') &&
     !['','application/octet-stream'].includes(input.type)))
    throw new VideoError('请选择本地视频')
  const {ffmpeg}=await mediaTools.require()
  mkdirSync(root,{recursive:true})
  const run=mkdtempSync(join(root,'local-'))
  try {
    return await convert(root,run,input,ffmpeg)
  } catch (error) {
    if (!(error instanceof ProjectDocumentError)) await rm(run,{recursive:true,force:true})
    throw error
  }
}

async function convert(root,run,input,ffmpeg){
  const name=basename(run)
  const source=join(run,'source')
  await writeUpload(input,source)
  const original=join(run,'original.mp4')
  try {
    await promisify(execFile)(ffmpeg,['-v','error','-nostdin','-n','-protocol_whitelist','file,pipe',
      '-i',source,'-map','0:v:0','-an','-vf','pad=ceil(iw/2)*2:ceil(ih/2)*2','-fps_mode','passthrough',
      '-c:v','libx264','-preset','veryfast','-crf','14','-pix_fmt','yuv420p','-movflags','+faststart',original],{windowsHide:true})
  } catch (cause) {throw new VideoError('视频导入失败，请核对素材能否解码',{cause})}
  const {times,...meta}=await probe(original)
  writeAtomic(join(run,'media-info.json'),{...meta,frames:times.length,averageFps:times.length/meta.duration,source:input.name})
  register(root,name,{ title:basename(input.name,extname(input.name))||'本地视频', mode:'import',
    request:'本地导入 · '+input.name+'。原文件留在任务目录 source，剪辑使用静音工作副本。' })
  return {name}
}

export function diagnostics(root,warnings=[]) {
  const groups=new Map()
  const owner=new Map()
  function stats(alias) {
    if(!groups.has(alias)) groups.set(alias,{alias,tasks:0,video:0,unknown:0,connection:0,submit:0,check:0,generate:0,download:0})
    return groups.get(alias)
  }
  for(const job of jobs(root)){
    const g=stats(typeof job.alias==='string' && job.alias || '未关联账号')
    owner.set(job.name,g)
    g.tasks++
    if(job.status==='downloaded') g.video++
    if(job.status==='unknown') g.unknown++
  }
  function collect(path,group) {
    let lines
    try { lines=readFileSync(path,'utf8').split(/\r?\n/) }
    catch(cause) {
      if(cause.code!=='ENOENT') warnings.push({path:rel(root,path),message:'诊断记录无法读取'})
      return
    }
    for(const [i,line] of lines.entries()) {
      if(!line.trim())continue
      let stage
      try {
        stage=JSON.parse(line)?.stage
        if(typeof stage!=='string' || !stage.trim())throw Error('invalid')
      } catch {
        warnings.push({path:rel(root,path),line:i+1,message:'诊断记录格式有误'})
        continue
      }
      if(stage==='routing')continue
      const key=stage==='connect'?'connection':stage==='confirm'?'check':stage
      const g=group||stats('未关联账号')
      if(['connection','submit','check','generate','download'].includes(key))g[key]++
      else g.other=(g.other||0)+1
    }
  }
  if(existsSync(root)){
    collect(join(root,'issues.jsonl'))
    for(const d of readdirSync(root,{withFileTypes:true}))if(d.isDirectory())collect(join(root,d.name,'issues.jsonl'),owner.get(d.name))
  }
  return [...groups.values()]
}
