import {execFile} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {createReadStream,existsSync,readFileSync,statSync} from 'node:fs'
import {mkdir,mkdtempDisposable,rename,writeFile,copyFile} from 'node:fs/promises'
import {basename,delimiter,dirname,isAbsolute,join,resolve} from 'node:path'
import {promisify} from 'node:util'
import {homedir} from 'node:os'
import {installed,program,runtime,python} from './paths.mjs'
import {VideoError} from './video-error.mjs'
import {studioComponents} from './studio-adapter.mjs'

const run=promisify(execFile)
const version='9.0.2'
const name='ffmpeg-'+version+'-essentials_build'
const sha='4705843ccaaf54257c16ad90f3e952ece33c17df964ecf7bfdbb0f49c7171077'
const hashes={
  ffmpeg:'3256173f3f8bffd7df12227c68adf68025edb1832273a9530688a7bb1ed8edec',
  ffprobe:'f0d36ecbbdd3bcfac3efa078c96c7271c2e68b3810595552ac3b7f17e9a65c52'
}
const source='https://www.gyan.dev/ffmpeg/builds/packages/'+name+'.7z'
const sys=join(process.env.SystemRoot||'C:/Windows','System32')
const execOptions={windowsHide:true,timeout:12_000,maxBuffer:4*1024*1024}
const suffix=process.platform==='win32'?'.exe':''
const fileStamp=file=>{
  const stat=statSync(file,{throwIfNoEntry:false})
  return stat?.isFile()?[stat.size,stat.mtimeMs,stat.ctimeMs,stat.ino].join(':'):null
}
const stamp=pair=>[fileStamp(pair.ffmpeg),fileStamp(pair.ffprobe)].join('|')
async function checksum(file){
  const h=createHash('sha256')
  for await(const data of createReadStream(file))h.update(data)
  return h.digest('hex')
}
function read(path){
  if(!existsSync(path))return null
  try{return JSON.parse(readFileSync(path,'utf8'))}
  catch(cause){
    if(cause instanceof SyntaxError)return {invalid:true}
    throw new VideoError('媒体工具设置无法读取，请检查文件权限',{cause})
  }
}
async function download(file){
  const curl=join(sys,'curl.exe')
  if(!existsSync(curl))throw new VideoError('缺少 Windows 下载工具 curl，请选择本机 FFmpeg')
  try {
    await run(curl,['--disable','--fail','--silent','--show-error','--location','--proto','=https',
      '--proto-redir','=https','--connect-timeout','15','--speed-time','60','--speed-limit','1',
      '--output',file,source],{windowsHide:true})
  } catch(cause){
    throw new VideoError('无法下载 FFmpeg。请检查网络后重试，或选择本机版本。',{cause})
  }
}
async function verify(dir,hashes){
  const pair={ffmpeg:join(dir,'ffmpeg'+suffix),ffprobe:join(dir,'ffprobe'+suffix)}
  if(!fileStamp(pair.ffmpeg)||!fileStamp(pair.ffprobe))return null
  try{
    if(hashes && (await checksum(pair.ffmpeg)!==hashes.ffmpeg || await checksum(pair.ffprobe)!==hashes.ffprobe))return null
    const [encoder,probe,features,filters]=await Promise.all([
      run(pair.ffmpeg,['-version'],execOptions),run(pair.ffprobe,['-version'],execOptions),
      run(pair.ffmpeg,['-hide_banner','-encoders'],execOptions),run(pair.ffmpeg,['-hide_banner','-filters'],execOptions)
    ])
    const v=/^ffmpeg version (\S+)/.exec(encoder.stdout)?.[1]
    if(!v||v!==/^ffprobe version (\S+)/.exec(probe.stdout)?.[1]||!/\blibx264\b/.test(features.stdout)||
       !['palettegen','paletteuse','drawtext','tile','scale'].every(key=>filters.stdout.includes(key)))return null
    return {...pair,version:v,stamp:stamp(pair)}
  }catch(cause){
    if(cause.code==='EACCES')throw new VideoError('无法运行所选的媒体工具，请检查权限',{cause})
    return null
  }
}

export class MediaTools {
  constructor(root,paths,fetchArchive=download){
    this.root=root
    this.config=join(root,'choice.json')
    this.paths=[...new Set(paths.filter(p=>p&&isAbsolute(p)&&!p.startsWith('\\\\')))]
    this.fetchArchive=fetchArchive
  }
  async locate(){
    const mark=fileStamp(this.config)
    if(this.current && mark===this.mark && stamp(this.current)===this.current.stamp)return this.current
    const choice=read(this.config)
    const candidates=[]
    if(typeof choice?.folder==='string'&&isAbsolute(choice.folder))candidates.push([choice.folder,'local'])
    if(choice?.managed && /^[a-f0-9-]{36}$/.test(choice.managed.id))
      candidates.push([join(this.root,choice.managed.id),'download',hashes])
    for(const folder of this.paths)candidates.push([folder,folder===runtime||folder===join(runtime,'media')?'runtime':'system'])
    for(const [dir,kind,expected] of candidates){
      const pair=await verify(dir,expected)
      if(pair){
        this.mark=mark
        return this.current={...pair,kind}
      }
    }
    this.current=null
    return null
  }
  async inspect(){
    const pair=await this.locate()
    const result=pair ? {ready:true,kind:pair.kind,version:pair.version} : {ready:false}
    if(this.downloading)result.received=statSync(this.downloading,{throwIfNoEntry:false})?.size??0
    if(!pair && read(this.config)?.invalid)result.issue='媒体工具设置损坏，请重新选择或下载'
    return result
  }
  async require(){
    const found=await this.locate()
    if(!found)throw Object.assign(new VideoError('需要 FFmpeg 和 FFprobe。打开「设置 → 关于」选择本机版本，或运行 agent.cmd env install。'),{code:'MEDIA_REQUIRED'})
    return found
  }
  async save(choice){
    await mkdir(this.root,{recursive:true})
    const tmp=this.config+'.'+randomUUID()
    await writeFile(tmp,JSON.stringify(choice),{flag:'wx',flush:true})
    await rename(tmp,this.config)
    this.current=null
    return this.inspect()
  }
  async use(path){
    if(!path || !isAbsolute(path))throw new VideoError('请选择 FFmpeg 所在目录')
    const folder=basename(path).toLowerCase()==='ffmpeg.exe'?dirname(path):path
    if(this.installing)throw new VideoError('下载正在进行，请在完成后切换媒体工具。')
    if(!await verify(folder))throw new VideoError('请选同一目录内版本匹配、支持 H.264 和 GIF 的 FFmpeg 与 FFprobe。')
    return this.save({folder,managed:read(this.config)?.managed})
  }
  async auto(){return this.save({managed:read(this.config)?.managed})}
  async pick(){
    const ps=join(sys,'WindowsPowerShell/v1.0/powershell.exe')
    const script='Add-Type -AssemblyName System.Windows.Forms; $d=New-Object Windows.Forms.OpenFileDialog; $d.Filter="FFmpeg|ffmpeg.exe"; if($d.ShowDialog() -eq "OK"){[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);[Console]::Write($d.FileName)}'
    const {stdout}=await run(ps,['-NoProfile','-STA','-NonInteractive','-Command',script],{windowsHide:true})
    return stdout?this.use(stdout):{cancelled:true}
  }
  install(){
    this.installing??=this.setup().finally(()=>{this.installing=null})
    return this.installing
  }
  async setup(){
    await mkdir(this.root,{recursive:true})
    await using scratch=await mkdtempDisposable(join(this.root,'.install-'))
    const archive=join(scratch.path,'media.7z')
    this.downloading=archive
    try{
      await this.fetchArchive(archive)
      if(await checksum(archive)!==sha)throw new VideoError('FFmpeg 安装包校验失败，请重新下载或选择本机版本')
      const unpack=installed?join(runtime,'media-unpack.exe'):join(program,'desktop/build/lzma/bin/x64/7zdec.exe')
      if(!existsSync(unpack))throw new VideoError('解压组件缺失，请修复工作台后重试')
      await run(unpack,['x','media.7z'],{cwd:scratch.path,windowsHide:true})
      const extracted=join(scratch.path,name)
      const pair=await verify(join(extracted,'bin'),hashes)
      if(!pair)throw new VideoError('下载的 FFmpeg 无法运行，请检查系统兼容性')
      const id=randomUUID(),next=join(scratch.path,id)
      await mkdir(next)
      for(const file of [pair.ffmpeg,pair.ffprobe,join(extracted,'LICENSE'),join(extracted,'README.txt')])
        await copyFile(file,join(next,basename(file)))
      const managed={id}
      await rename(next,join(this.root,id))
      return this.save({managed})
    }finally{this.downloading=null}
  }
}

export const mediaTools=new MediaTools(join(process.env.LOCALAPPDATA||homedir(),'Muse Video','Media'),
  [join(runtime,'media'),runtime,...(process.env.PATH||'').split(delimiter).map(x=>x.replace(/^"|"$/g,''))])

export async function environment(){
  const core=[process.execPath,python,join(program,'tools/session_bridge.py'),join(program,'tools/review_video.py'),
    join(runtime,'studio/apps/server/dist/core/fleet.js'),...(installed?[join(runtime,'media-unpack.exe')]:[])]
  const missing=core.filter(path=>!existsSync(path)).map(path=>basename(path))
  let browser
  if(!missing.length){
    try{browser=!!studioComponents().browser.discoverSystemBrowser()}
    catch{missing.push('登录组件')}
  }
  return {installed,missing,browser,repair:installed&&existsSync(join(program,'Repair.exe')),media:await mediaTools.inspect()}
}
