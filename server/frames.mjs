import {rm} from 'node:fs/promises'
import { existsSync, readdirSync, mkdirSync, renameSync, mkdtempSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import {mediaTools} from './environment.mjs'
import { promisify } from 'node:util'
import { locate, projectWrite, rel } from './projects.mjs'
import { VideoError } from './video.mjs'
import { installed, python } from './paths.mjs'

const run = promisify(execFile)
const tasks = new Map()
const script = fileURLToPath(new URL('../tools',import.meta.url))

// 浮点解码保留很弱的信号。全零采样才叫静音，不能用轨道存在或主观听感代替测量。
async function levels(source,index) {
  const {stderr}=await run((await mediaTools.require()).ffmpeg,['-nostdin','-nostats','-hide_banner','-xerror','-protocol_whitelist','file,pipe',
    '-i',source,'-map','0:'+index,'-af','aformat=sample_fmts=dbl,astats=measure_perchannel=none:measure_overall=Peak_level+RMS_level+Number_of_samples',
    '-f','null','-'],{windowsHide:true})
  const stats=stderr.split(/\r?\n/).filter(line=>line.startsWith('[Parsed_astats_')).join('\n')
  if (!(Number(/Number of samples: (\d+)/.exec(stats)?.[1])>0)) throw Error('未能解码音频采样')
  function db(value) {
    if (value==='-inf') return null
    if (!Number.isFinite(Number(value))) throw Error('未能读取音频电平')
    return Number(value)
  }
  return {index,peakDbfs:db(/Peak level dB: (\S+)/.exec(stats)?.[1]),
    rmsDbfs:db(/RMS level dB: (\S+)/.exec(stats)?.[1])}
}

async function audioLevels(source) {
  try {
    const {stdout}=await run((await mediaTools.require()).ffprobe,['-v','error','-protocol_whitelist','file,pipe','-select_streams','a',
      '-show_entries','stream=index','-of','json',source],{windowsHide:true})
    const tracks=[]
    for (const {index} of JSON.parse(stdout).streams) tracks.push(await levels(source,index))
    const peaks=tracks.map(track=>track.peakDbfs).filter(Number.isFinite)
    return {status:!tracks.length?'absent':peaks.length?'signal':'silent',
      peakDbfs:peaks.length?Math.max(...peaks):null,tracks}
  } catch (error) {
    // 仍返回视觉图集，音频失败不得被标成静音。
    const reason=error.code==='ENOENT'?'缺少 FFmpeg 或 FFprobe':'请检查音轨能否解码'
    return {status:'unknown',message:'音量检测失败，'+reason,peakDbfs:null,tracks:[]}
  }
}

export async function review(root,name) {
  const {version,dir,run:sourceDir} = locate(root,name)
  if (!version.hasVideo) throw new VideoError('没有可审的原片')
  const source = resolve(sourceDir,'original.mp4')
  const dest = join(dir,'review')
  if (tasks.has(dest)) return tasks.get(dest)
  using write=projectWrite(dir)
  const task = (async()=>{
    const {ffmpeg,ffprobe}=await mediaTools.require()
    if (!existsSync(join(dest,'frames.csv'))) {
      mkdirSync(dir,{recursive:true})
      const tmp = mkdtempSync(join(dir,'.frames-'))
      try {
        await run(installed || existsSync(python) ? python : 'py',['-B','-X','utf8','-c','import sys, pathlib, review_video as v; p=pathlib.Path(sys.argv[1]); t,end,_=v.probe(p); v.review(p,pathlib.Path(sys.argv[2]),t,end)',source,resolve(tmp)],
          { cwd:script,windowsHide:true,env:{...process.env,MUSE_FFMPEG:ffmpeg,MUSE_FFPROBE:ffprobe} })
        renameSync(tmp,dest)
      } catch(cause) {
        await rm(tmp,{recursive:true,force:true})
        throw new VideoError('逐帧图集生成失败，请核对视频与 FFmpeg', {cause})
      }
    }
    const pages = readdirSync(dest).filter(n=>/^page-\d+\.jpg$/.test(n)).sort().map(n=>rel(root,join(dest,n)))
    return {pages, csv:rel(root,join(dest,'frames.csv')),audio:await audioLevels(source)}
  })()
  tasks.set(dest,task)
  try {return await task} finally {tasks.delete(dest)}
}
