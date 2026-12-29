import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createHash,randomUUID} from 'node:crypto'
import {existsSync,lstatSync,readFileSync,realpathSync} from 'node:fs'
import {constants,copyFile,lstat,mkdir,mkdtempDisposable,readdir,rename,statfs,writeFile} from 'node:fs/promises'
import {createReadStream} from 'node:fs'
import {join,isAbsolute,resolve,relative,sep} from 'node:path'
import {VideoError} from './video-error.mjs'

const marker='.muse-workspace'
const projectData=new Set(['runs','projects','drafts','settings','assets','成品','briefs','参考'])
const inside=(parent,path)=>{
  const part=relative(parent,path)
  return !part||(!isAbsolute(part)&&part!=='..'&&!part.startsWith('..'+sep))
}

export function resolveFolder(fallback,config){
  const entry=lstatSync(config,{throwIfNoEntry:false})
  if(!entry)return fallback
  try{
    const {path,id}=JSON.parse(readFileSync(config,'utf8'))
    if(isAbsolute(path)&&lstatSync(path).isDirectory()&&id&&readFileSync(join(path,marker),'utf8')===id)return path
  }catch(cause){
    throw new VideoError('无法访问工作目录，请连接原磁盘并核对 '+config,{cause})
  }
  throw new VideoError('工作目录标识不符，请核对 '+config)
}

const run=promisify(execFile)
async function pickParent(){
  const script="Add-Type -AssemblyName System.Windows.Forms; $d=[Windows.Forms.FolderBrowserDialog]::new(); $d.Description='选择保存位置，将在其中新建 Muse Emotion 文件夹'; if ($d.ShowDialog() -eq 'OK'){[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); [Console]::Write($d.SelectedPath)}"
  const {stdout}=await run(join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true})
  return stdout
}
async function digest(path){
  const hash=createHash('sha256')
  for await(const bytes of createReadStream(path))hash.update(bytes)
  return hash.digest('hex')
}

async function inventory(root,project){
  const entries=[]
  let bytes=0
  async function visit(base){
    for(const name of (await readdir(join(root,base))).sort()){
      if(!base&&(name===marker||project&&!projectData.has(name)))continue
      const path=join(base,name)
      if(path===join('settings','desktop-port.json'))continue
      const stat=await lstat(join(root,path),{bigint:true})
      if(!stat.isFile()&&!stat.isDirectory())throw new VideoError('工作目录含链接或特殊文件，请先核对 '+path)
      const dir=stat.isDirectory()
      entries.push({path,dir,size:Number(stat.size),stamp:stat.mtimeNs.toString()})
      if(dir)await visit(path)
      else bytes+=Number(stat.size)
    }
  }
  await visit('')
  return {entries,bytes}
}

// HTTP 只接受本次本机文件夹对话框产生的确认码。目录、程序和账号库不能相互嵌套。
export function workspaceFolder({root,config,project=false,protectedDirs=[],pick=pickParent}){
  let plan,moving=false,next
  function check(parent){
    if(!isAbsolute(parent)||!lstatSync(parent).isDirectory())throw new VideoError('请选择实际文件夹')
    const target=join(realpathSync(parent),'Muse Emotion')
    for(const dir of [root,...protectedDirs]){
      const base=existsSync(dir)?realpathSync(dir):resolve(dir)
      if(inside(base,target)||inside(target,base))throw new VideoError('新位置与原工作目录、程序或账号目录重叠')
    }
    if(lstatSync(target,{throwIfNoEntry:false}))throw new VideoError('目标 Muse Emotion 文件夹已存在，请选择其他位置')
    return target
  }
  return {
    info:()=>({path:root,moving,next}),
    get locked(){return moving||!!next},
    async open(){
      await run(join(process.env.SystemRoot,'explorer.exe'),[next||root],{windowsHide:false}).catch(error=>{
        // Explorer also returns 1 when delegating a folder to an existing shell.
        if(error.code!==1)throw error
      })
      return {ok:true}
    },
    async choose(){
      const parent=await pick()
      if(!parent)return {cancelled:true}
      const target=check(parent)
      const {bytes,entries}=await inventory(root,project)
      const disk=await statfs(parent)
      if(disk.bavail*disk.bsize<bytes)throw new VideoError('目标磁盘空间不足')
      plan={parent,target,token:randomUUID(),snapshot:JSON.stringify(entries)}
      return {target,token:plan.token,bytes,files:entries.filter(e=>!e.dir).length}
    },
    async move(token){
      if(moving||next||!plan||!token||plan.token!==token)throw new VideoError('请重新选择工作目录')
      const {parent,target,snapshot}=plan
      if(check(parent)!==target)throw new VideoError('目标目录已变化，请重新选择')
      plan=null
      moving=true
      try{
        const before=await inventory(root,project)
        if(JSON.stringify(before.entries)!==snapshot)throw new VideoError('确认前工作目录已变化，请重新选择')
        const sourceRoot=realpathSync(root)
        await using stage=await mkdtempDisposable(join(parent,'.muse-copy-'))
        const folder=join(stage.path,'Workspace')
        await mkdir(folder)
        for(const {path,dir} of before.entries){
          const src=join(root,path),dest=join(folder,path)
          if(dir){await mkdir(dest);continue}
          if(!(await lstat(src)).isFile()||!inside(sourceRoot,realpathSync(src)))
            throw new VideoError('原文件已变化，请重试')
          await copyFile(src,dest,constants.COPYFILE_EXCL)
          if(await digest(src)!==await digest(dest))throw new VideoError('复制校验失败，请重试')
        }
        const id=randomUUID()
        await writeFile(join(folder,marker),id,{flag:'wx',flush:true})
        const {writeAtomic}=await import('./projects.mjs')
        if(JSON.stringify(before)!==JSON.stringify(await inventory(root,project))||check(parent)!==target)
          throw new VideoError('迁移期间文件发生变化，请停止编辑后重试')
        await rename(folder,target)
        try{writeAtomic(config,{path:target,id,previous:root})}
        catch(cause){throw new VideoError('目录切换失败，仍使用原位置。已校验的副本位于 '+target,{cause})}
        next=target
        return this.info()
      }catch(cause){
        if(cause instanceof VideoError)throw cause
        throw new VideoError('未能迁移，请检查目标磁盘空间、权限和文件占用。原工作目录保持不变',{cause})
      }finally{moving=false}
    }
  }
}
