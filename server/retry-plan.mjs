import {randomUUID} from 'node:crypto'
import {existsSync,lstatSync,readFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {locate,member,safeTitle,workspace} from './projects.mjs'
import {directory,receipt} from './runs.mjs'
import {validateReferenceVideos} from './guide.mjs'
import {VideoError} from './video.mjs'

function archivedFile(dir,path,label) {
  const file=member(dir,path)
  const info=lstatSync(file,{throwIfNoEntry:false})
  if (!info?.isFile() || !info.size) throw new VideoError('归档'+label+'缺失或不可用，请核对原版本')
  return {file,size:info.size}
}

// 在工作台提交队列内完成原会话核查后调用。只读本版归档，交给正常 submit/register 新建回执与版本。
export async function retryPlan(root,name) {
  const {project,version,dir,run}=locate(root,name)
  if (project.versions.at(-1).name!==name)
    throw new VideoError('已有更新版本，请核对最新任务')
  if (version.hasVideo || existsSync(join(run,'original.mp4')))
    throw new VideoError('已有原片，请先检查原片')
  if (version.status!=='failed' && version.status!=='exhausted')
    throw new VideoError('尚未明确制作失败，请先核对原会话')

  const prior=receipt(run)
  const {file:prompt}=archivedFile(dir,'发包提示词.txt','发送稿')
  if (!readFileSync(prompt,'utf8').trim()) throw new VideoError('原版本的发送稿为空')
  if (!Array.isArray(version.inputs) || !Array.isArray(prior.inputs) || prior.inputs.length!==version.inputs.length)
    throw new VideoError('归档素材清单与回执不符，请核对原版本')
  const folder=join(dir,'素材')
  if (version.inputs.length && !lstatSync(folder,{throwIfNoEntry:false})?.isDirectory())
    throw new VideoError('归档素材目录不可用，请核对原版本')
  const inputs=version.inputs.map(({name,mime,role,path},index)=>{
    const sent=prior.inputs[index]
    // 不读取回执中的历史磁盘路径。索引路径必须对应本版注册时生成的文件。
    const local=join(folder,String(index+1)+'-'+safeTitle(name))
    if (typeof path!=='string' || resolve(workspace(root),path)!==resolve(local) ||
        sent?.name!==name || sent.mime!==mime)
      throw new VideoError('归档素材与回执不符，请核对原版本')
    const {file,size}=archivedFile(dir,resolve(local),'素材')
    if (sent.size!==size) throw new VideoError('归档素材大小已变化，请核对原版本')
    return {name,mime,role,path:file}
  })
  const warning=await validateReferenceVideos(inputs,undefined,readFileSync(prompt,'utf8'))
  const task=randomUUID()
  if (existsSync(directory(root,task))) throw new VideoError('新任务名已使用，请重新核对任务')
  const {mode,rule,request,creative}=version
  return {name:task,plan:{
    parent:name,title:project.title,character:project.character,mode,rule,request,creative,
    replyFormat:prior.replyFormat,prompt,inputs,freeOnly:true,...(warning && {warning})
  }}
}
