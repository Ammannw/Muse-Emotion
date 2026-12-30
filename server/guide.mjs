import { fileURLToPath } from 'node:url'
import { dirname, join, extname, basename } from 'node:path'
import { copyFileSync, existsSync, readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import {mediaTools} from './environment.mjs'
import { promisify } from 'node:util'
import { catalog, detail, member, workspace, writeAtomic } from './projects.mjs'
import { characters, legacyGroups } from './legacy.mjs'
import { VideoError } from './video.mjs'
import { directory } from './runs.mjs'
import { styles,guidance,template as stageTemplate } from './creation/styles.mjs'

const base = fileURLToPath(new URL('..',import.meta.url))
export const rule = '2026-12-29.6'
const freeOnlyNotice = '本次仅用现有免费套餐基础额度。不得付费、使用额外额度或开通订阅，若需要则停止并说明。\n'
const read = file => readFileSync(join(base,file),'utf8').trim()
const mime = { '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.png':'image/png', '.webp':'image/webp' }
export const MIN_REFERENCE_FRAMES = 96

export function roles(root) {
  const work = workspace(root)
  const list = characters.filter(c=>existsSync(join(work,c.path)))
  const dir = join(work,'assets','characters')
  if (existsSync(dir)) for (const f of readdirSync(dir,{withFileTypes:true})) {
    const ext = extname(f.name)
    if (f.isFile() && mime[ext.toLowerCase()]) list.push({
      name:basename(f.name,ext),path:'assets/characters/'+f.name,mime:mime[ext.toLowerCase()],filename:f.name
    })
  }
  return list
}

export async function addCharacter(root,form) {
  const name=String(form.get('name')||'').trim()
  if(!name || /[\\/:*?"<>|@\x00-\x1f]|[.]$/.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name))
    throw new VideoError('请使用有效的角色名，不含 @ 或文件名保留符号')
  const file=form.get('portrait')
  if(!file?.size)throw new VideoError('请先选择一张人设图')
  const data=Buffer.from(await file.arrayBuffer())
  const ext=data.subarray(0,8).toString('hex')==='89504e470d0a1a0a'?'.png':
    data.subarray(0,3).toString('hex')==='ffd8ff'?'.jpg':
    data.toString('latin1',0,4)==='RIFF'&&data.toString('latin1',8,12)==='WEBP'?'.webp':null
  if(!ext)throw new VideoError('请选择 PNG、JPG 或 WebP 人设图')
  const folder=directory(directory(workspace(root),'assets'),'characters')
  mkdirSync(folder,{recursive:true})
  if(roles(root).some(c=>c.name.toLowerCase()===name.toLowerCase()))throw new VideoError('该角色已存在，请换个名字')
  writeFileSync(join(folder,name+ext),data,{flag:'wx'})
  return {name}
}

export function context(root, name) {
  const warnings=[]
  const all = catalog(root,undefined,warnings)
  const global = all.flatMap(p=>p.versions.flatMap(v=>(v.feedback||[]).filter(f=>f.scope==='global')))
  const d = name ? detail(root,name) : null
  const project = d?.project
  const tips = project?.versions.flatMap(v=>(v.feedback||[]).filter(f=>f.scope==='project')) || []
  return {
    ...(warnings.length && {warnings}),
    rule, instructions:'handbook/README.md', standard:read('创作规范.md'), template:read('handbook/prompts/agent.md'),
    characters:roles(root), styles:styles(root), global, project:project && { title:project.title, character:project.character, tips,
      current:d.version, prompt:d.prompt, actual:d.actual || 'UNVERIFIED', review:d.review },
    examples:legacyGroups.map(g=>({ title:g.title, file:g.notes })),
    projects:all.map(p=>({ title:p.title, versions:p.versions.map(v=>[v.number,v.name,v.status]) }))
  }
}

export function inputOf(root, name, index) {
  const {version} = detail(root,name)
  const work = workspace(root)
  const files = version.inputs ?? JSON.parse(readFileSync(join(directory(root,name),'receipt.json'),'utf8')).inputs
  const f = files?.[index]
  if (!f?.path || !/^(image|video)\//.test(f.mime)) throw new VideoError('找不到原素材，请重新指定')
  const path = member(work,f.path)
  if (!existsSync(path)) throw new VideoError('原素材已不可用，请重新拖入')
  return { ...f,path }
}

export function compose({request, inputs, previous, opinions=[],direction,template=stageTemplate(null,'direct')}) {
  let video=0, image=0
  const map = inputs.map(f=>{
    const isVideo = f.mime.startsWith('video/')
    const tag = isVideo ? '@Video'+(++video) : '@Image'+(++image)
    const role = f.role || (isVideo ? '动作参考' : image===1 ? '角色人设' : '画面参考')
    return [tag, f.name,role].join(' → ')
  })
  return [template,direction,
    '本次素材\n'+(map.join('\n') || '没有附件，请按创意原创。'),
    previous && '前版创意，仅继承仍适用的设定，本次意见优先\n'+previous,
    opinions.length && '适用意见\n'+opinions.map(f=>(f.time==null?'':f.time+' 秒 · ')+f.text).join('\n'),
    '本次需求\n'+request].filter(Boolean).join('\n\n')
}

// 直发路径在本地准备动作参考。保留原 GIF 和自然播放时长，只转换文件格式。
async function motion(file,folder) {
  const {ffmpeg}=await mediaTools.require()
  const path = join(folder,randomUUID()+'.mp4')
  try {
    await promisify(execFile)(ffmpeg,['-v','error','-n','-ignore_loop','1','-i',file.path,'-an',
      '-vf','scale=720:720:force_original_aspect_ratio=decrease:force_divisible_by=2,pad=720:720:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=24',
      '-c:v','libx264','-pix_fmt','yuv420p',path],{windowsHide:true})
  } catch (cause) { throw new VideoError('GIF 动作参考转换失败，请检查素材或 FFmpeg', {cause}) }
  return path
}

// 编辑工具按 24 fps 折算视频时长。音轨长度、源帧率和文件名均不能代替视频时间轴。
export async function validateReferenceVideos(files,tools=mediaTools,script='') {
  const motion=files.filter(f=>f.mime?.startsWith('video/') && (!f.role || /动作|运动|节拍|motion/i.test(f.role)))
  if(!motion.length)return
  const output=/(?:(?:生成|输出|制作)(?:一条|一个|时长为|时长)?|(?:^|\n)\s*时长)\s*[：:]?\s*约?\s*(\d+(?:\.\d+)?)\s*秒/.exec(script)
  const outputNote=output && Number(output[1])<4 ? '稿件要求输出 '+output[1]+' 秒，请核对编辑工具是否支持短于 4 秒的输出。' : ''
  const pair=await tools.locate()
  if(!pair)return outputNote+'缺少媒体工具，未预检动作参考时长。请确认按 24 fps 折算至少 96 帧。'
  const unknown=[]
  for(const file of motion){
    let stream
    try {
      const {stdout}=await promisify(execFile)(pair.ffprobe,[
        '-v','error','-select_streams','v:0','-show_entries','stream=duration:stream_tags=DURATION','-of','json',file.path
      ],{windowsHide:true})
      stream=JSON.parse(stdout).streams?.[0]
    }catch(cause){
      throw new VideoError('无法读取参考视频「'+file.name+'」，请检查素材或 FFprobe',{cause})
    }
    if(!stream)throw new VideoError('参考视频「'+file.name+'」没有可用视频轨道')
    const stamp=stream.tags?.DURATION?.match(/^(\d+):(\d+):([\d.]+)$/)
    const duration=Number(stream.duration) || (stamp && +stamp[1]*3600 + +stamp[2]*60 + +stamp[3])
    if(!Number.isFinite(duration)||duration<=0){unknown.push(file.name);continue}
    const frames=Math.floor(duration*24+1e-6)
    if(frames<MIN_REFERENCE_FRAMES)
      throw new VideoError('参考视频「'+file.name+'」太短，实际 '+duration.toFixed(2)+' 秒，按 24 fps 折算约 '+frames+' 帧。动作参考至少需要 96 帧，请补足到 4 秒以上并核对输出时长。'+outputNote)
  }
  if(unknown.length)return outputNote+'无法确认动作参考时长，请手动核对「'+unknown.join('」「')+'」'
  return outputNote || undefined
}

// 在转换前确定最终传给 Muse 的文件名、类型和用途，确认页和实际发包均使用这份清单。
function submissionFiles(material){
  let images=0
  return material.map(({name,mime,role,character})=>{
    const convert=mime==='image/gif'&&(!role||role==='动作参考')
    if(convert){
      name=basename(name,extname(name))+'.mp4'
      mime='video/mp4'
    }
    if(mime.startsWith('image/'))images++
    role ||= mime.startsWith('video/')?'动作参考':images===1?'角色人设':'画面参考'
    return {name,mime,role,character,convert}
  })
}

// 预览和提交使用同一套素材解析。只接受本机角色名和旧版本的素材序号，不接受客户端文件路径。
function directPlan(root,{parent,fork,style,characters=[],files=[],inherit=[]},folder) {
  const prev=parent?detail(root,parent):null
  const ctx=context(root,parent)
  const inputs=[]
  const material=[]
  const digest=createHash('sha256')
  function local(file,character) {
    let path=file.path
    if(folder){
      path=join(folder,randomUUID())
      copyFileSync(file.path,path)
    }
    const hash=createHash('sha256').update(readFileSync(path)).digest('hex')
    digest.update(hash)
    inputs.push({...file,path})
    material.push({name:file.name,mime:file.mime,role:file.role,character})
  }
  for (const name of new Set(characters)) {
    const matches = ctx.characters.filter(c=>c.name===name)
    if (matches.length!==1) throw new VideoError('角色缺失或重名，请直接拖入人设图')
    const c=matches[0]
    local({path:member(workspace(root),c.path),name:c.filename,mime:c.mime,role:'角色人设'},name)
  }
  for(const file of files){
    inputs.push(file)
    const {name,mime,role}=file
    material.push({name,mime,role})
  }
  for(const {index,role} of inherit){
    if(!prev||!/^\d+$/.test(index))throw new VideoError('继承素材编号无效')
    const old=inputOf(root,parent,Number(index))
    local({...old,role:role||old.role})
  }
  const opinions = [...ctx.global,...(prev && !fork ? [
    ...ctx.project.tips,...(prev.version.feedback || []).filter(f=>f.scope==='version')] : [])]
  const previous=[],legacy=[]
  const seen=new Set()
  for (let ancestor=prev; ancestor; ) {
    const v=ancestor.version
    if(seen.has(v.name)) throw new VideoError('作品版本关系存在循环')
    seen.add(v.name)
    // 直发的需求已与操作规则分存。旧外部稿没有明确边界，只在本地供用户选择。
    const creative=v.mode==='direct' || v.mode==='import' ? v.request : v.creative
    if(creative) previous.unshift(creative)
    else if(ancestor.prompt || v.request) legacy.unshift({number:v.number,text:ancestor.prompt || v.request})
    else if(v.label) previous.unshift(v.label)
    if (!v.parent || !ancestor.project.versions.some(x=>x.name===v.parent)) break
    ancestor=detail(root,v.parent)
  }
  const template=stageTemplate(ctx.styles,'direct')
  const direction=guidance(ctx.styles,style)
  const pack=ctx.styles.packs.find(p=>p.id===(style||ctx.styles.default))
  const info={material,direction,style:pack.name,previous:previous.join('\n后续调整：'),legacy,
    opinions:opinions.map(({text,time})=>({text,time}))}
  const filesForMuse=submissionFiles(material)
  const prefix=freeOnlyNotice+compose({...info,template,inputs:filesForMuse,request:''})
  const revision=digest.update(JSON.stringify({parent,fork:!!fork,prefix,info})).digest('hex')
  return {preview:{...info,revision,prefix,filesForMuse},inputs,prev,settings:ctx.styles}
}

export function previewDirect(root,input) {
  const {preview,settings}=directPlan(root,input)
  return {...preview,settings}
}

export async function prepare(root,form,plan) {
  plan.mode = form.get('mode') || 'agent'
  if (!['agent','direct'].includes(plan.mode)) throw new VideoError('未知创作入口')
  plan.rule = rule
  plan.parent = form.get('parent') || undefined
  plan.fork = form.get('fork')==='1'
  plan.character = form.get('character') || ''
  const script=readFileSync(plan.prompt,'utf8').trim()
  plan.request = form.get('request') || script
  const use = form.getAll('roles')
  plan.inputs.forEach((f,i)=>{ f.role = use[i] || '' })
  if (plan.mode==='agent') {
    // 只按外部模板的独立分隔行拆稿，缺失、重复或空正文均保留整稿供重做时核对。
    const parts=script.split(/^[ \t]*=== 视频提示词 ===[ \t]*$/m)
    if(parts.length===2 && parts[1].trim()) {
      plan.creative=parts[1].trim()
      plan.replyFormat='status-line'
    }
    if(plan.freeOnly) {
      plan.prompt = join(dirname(plan.prompt),'muse.txt')
      writeAtomic(plan.prompt,freeOnlyNotice+script)
    }
    plan.warning=await validateReferenceVideos(plan.inputs,mediaTools,script)
    return plan
  }
  plan.replyFormat='status-line'
  const folder=dirname(plan.prompt)
  const characters=form.getAll('characters')
  const inherited=form.getAll('inheritRoles')
  const {preview,inputs,prev}=directPlan(root,{
    parent:plan.parent,fork:plan.fork,style:form.get('style'),characters,files:plan.inputs,
    inherit:form.getAll('inherit').map((index,i)=>({index,role:inherited[i]}))
  },form.has('revision')?folder:undefined)
  if(form.has('revision')&&form.get('revision')!==preview.revision)
    throw new VideoError('素材、指导或批注已变化，请再次点击「生成视频」载入并核对。')
  plan.inputs=inputs
  plan.character ||= characters[0]||''
  if (!form.get('title')) plan.title = (prev && !plan.fork ? prev.project.title : plan.request.split(/\r?\n/)[0].slice(0,30)) || plan.title
  if (prev && !plan.fork) plan.character ||= prev.project.character
  if (new Set(preview.filesForMuse.map(f=>f.name)).size !== plan.inputs.length)
    throw new VideoError('参考素材文件名重复，请移除重复项或改名')
  for (const [index,{name,mime,role,convert}] of preview.filesForMuse.entries()) {
    const file=plan.inputs[index]
    if(convert)file.path=await motion(file,folder)
    Object.assign(file,{name,mime,role})
  }
  plan.warning=await validateReferenceVideos(plan.inputs,mediaTools,script)
  const prompt=preview.prefix+plan.request
  plan.prompt = join(folder,'muse.txt')
  writeAtomic(plan.prompt,prompt)
  return plan
}
