import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, unlinkSync,
  copyFileSync, constants, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve, relative, isAbsolute, sep } from 'node:path'
import { randomUUID, createHash } from 'node:crypto'
import { directory, jobs, pending } from './runs.mjs'
import { VideoError } from './video.mjs'
import { legacyGroups } from './legacy.mjs'

const now = () => new Date().toISOString()
const read = path => JSON.parse(readFileSync(path, 'utf8'))
const optional = path => existsSync(path) ? readFileSync(path, 'utf8') : ''
const activeHas = (active,name) => active instanceof Set ? active.has(name) : Array.isArray(active) ? active.includes(name) : active===name
export const safeTitle = s => String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]/g,'-').trim().replace(/[. ]+$/, '') || '未命名'
export const versionLabel = index => 'V' + String(index + 1).padStart(2, '0')
export const workspace = root => basename(root) === 'runs' ? dirname(root) : root
export const rel = (root, path) => relative(workspace(root), path).split(sep).join('/')

export function writeAtomic(path, value) {
  mkdirSync(dirname(path), { recursive:true })
  const tmp = path + '.' + randomUUID()
  try {
    writeFileSync(tmp, typeof value === 'string' ? value : JSON.stringify(value, null, 2), { flag:'wx', flush:true })
    renameSync(tmp, path)
  } catch (error) {
    if (error.code!=='EEXIST' && existsSync(tmp)) unlinkSync(tmp)
    throw error
  }
}

export function member(base, path) {
  const file = resolve(base, path)
  const inside = p => {
    const part = relative(base, p)
    return part && part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part)
  }
  if (!inside(file) || (existsSync(file) && !inside(realpathSync(file)))) throw new VideoError('文件超出作品范围')
  return file
}

function projectDir(root, id) { return directory(join(workspace(root), 'projects'), id) }

// 异步审片和导出期间，切换页面不会中止后台写入。每次操作独立登记，离开作用域自动释放。
const writes=new Set()
export function projectWrite(versionDir) {
  const entry={folder:resolve(versionDir,'..'),[Symbol.dispose](){ writes.delete(this) }}
  writes.add(entry)
  return entry
}

// 只移动自有工程目录。原片和回执可能被其他作品、角色库或旧版工作流使用。
function recycle(root,project,{confirmed,archivedAt},active) {
  if (!project.archivedAt || project.archivedAt!==archivedAt) throw new VideoError('作品归档状态已变化，请刷新后再删除')
  if (confirmed!==true) throw new VideoError('请先确认删除作品')
  if (project.versions.some(v=>activeHas(active,v.name) || v.tracking || pending.has(v.status)))
    throw new VideoError('有版本仍在跟踪或状态待核实，请先暂停查询或核对任务')
  const source=projectDir(root,project.id)
  if ([...writes].some(w=>w.folder===resolve(source))) throw new VideoError('正在导出或逐帧审片，请完成后再删除')
  const home=directory(directory(workspace(root),'projects'),'回收站')
  const dest=directory(home,project.id)
  if (existsSync(dest)) throw new VideoError('回收站中已有同名工程，请先核对')
  try {
    mkdirSync(home,{recursive:true})
    // 与工程一起移走。主索引损坏时仍能判断哪些回执属于已删除的版本。
    writeAtomic(join(source,'recycled-names.json'),project.versions.map(v=>v.name))
    renameSync(source,dest)
  } catch (cause) { throw new VideoError('无法移入回收站，请检查工程目录是否被占用', {cause}) }
  return {folder:rel(root,dest)}
}

const named = name => typeof name==='string' && !!name
const optionalList = (list,valid) => list==null || (Array.isArray(list) && list.every(valid))
const receiptGroup = name => 'existing-' + createHash('sha256').update(name).digest('hex').slice(0,16)

function readProject(file,id,remember) {
  const project=read(file)
  if (project?.id!==id || !Array.isArray(project.versions) || !project.versions.length ||
      !project.versions.every(v=>named(v?.name)))
    throw new VideoError('作品版本清单不完整')
  // 版本归属已知时，即便批注等其他字段异常，也不能让回执另建同名版本。
  remember?.(project.versions)
  if ((project.title!=null && typeof project.title!=='string') ||
      (project.character!=null && typeof project.character!=='string') ||
      project.versions.some(v=> !optionalList(v.exports,e=>named(e?.path)) ||
        !optionalList(v.feedback,f=>typeof f?.text==='string') ||
        !optionalList(v.inputs,f=>named(f?.name))))
    throw new VideoError('作品索引结构不完整')
  return project
}

function availableGif(work,path,observe) {
  if (!/^(projects|成品)\/.+\.gif$/i.test(path)) return null
  const file=resolve(work,path)
  if (relative(work,file).split(sep).join('/')!==path) return null
  observe?.file(file)
  const stat=lstatSync(file,{throwIfNoEntry:false})
  return stat?.isFile() && stat.size ? path : null
}

export function catalog(root, active, warnings=[], observe) {
  return scanCatalog(root,active,warnings,observe).groups
}

function scanCatalog(root, active, warnings=[], observe) {
  const work = workspace(root)
  const home = join(work, 'projects')
  const data = jobs(root, active, observe)
  const byName = new Map(data.map(j => [j.name,j]))
  const groups = []
  const names = new Set()
  const unavailable = new Set()
  let uncertainOwner = false
  let unreadableDirectory = false
  // 主索引失效时才看随版本保存的归属。旧回执直接归档时可能还没有版本目录。
  function recoverNames(dir,id) {
    observe?.file(dir)
    try {
      const versions=readdirSync(dir,{withFileTypes:true}).filter(v=>/^V\d+$/.test(v.name))
      const mapped=()=>legacyGroups.some(group=>group.id===id) || data.some(job=>receiptGroup(job.name)===id)
      if (!versions.length) return mapped()
      for (const v of versions) {
        if (!v.isDirectory()) return false
        const path=join(dir,v.name,'task.json')
        observe?.file(path)
        if (!lstatSync(path).isFile()) return false
        const record=read(path)
        if (record?.project!==id || record.number!==v.name || !named(record.name)) return false
        names.add(record.name)
      }
      // 普通作品从 V01 连续登记。旧分组的前几版可能只存在于回执中。
      const numbers=new Set(versions.map(v=>v.name))
      return versions.every((_,index)=>numbers.has(versionLabel(index))) || mapped()
    } catch { return false }
  }
  function add(project) {
    const versions = project.versions.map((v,i) => {
      names.add(v.name)
      const job = byName.get(v.name)
      const local = v.mode === 'import'
      const media = local && join(directory(root,v.name),'original.mp4')
      if (media) observe?.file(media)
      const source = media && lstatSync(media,{throwIfNoEntry:false})
      const hasVideo = local ? source?.isFile() && source.size>0 : job?.hasVideo
      return { ...v, ...job, number:versionLabel(i), hasVideo:!!hasVideo,
        exports:(v.exports||[]).map((record,j)=>{
          const chosen=project.adopted?.name===v.name && project.adopted.index===j+1
          // 换选或取消成品后仍可找回曾经发布的副本，保留工程导出的原路径。
          const publishedPath=chosen ? project.adopted.path : record.publishedPath
          const availablePath=availableGif(work,record.path,observe) || availableGif(work,publishedPath,observe)
          return {...record,...(publishedPath && {publishedPath}),index:j+1,availablePath}
        }),
        status:job?.status ?? (hasVideo ? 'downloaded' : local ? 'missing' : 'unsent') }
    })
    if (versions.length) groups.push({ ...project, versions })
  }
  function scan(dir,recycled) {
    observe?.file(dir)
    let folders
    try {
      folders=readdirSync(dir,{withFileTypes:true})
    } catch (cause) {
      if (cause.code==='ENOENT') return
      unreadableDirectory=true
      warnings.push({path:rel(root,dir),message:'目录无法读取，已暂停从旧回执重建作品'})
      return
    }
    for (const folder of folders) {
      if (!folder.isDirectory() || (!recycled && folder.name==='回收站')) continue
      const file=join(dir,folder.name,'project.json')
      observe?.file(file)
      let backup
      if (recycled) {
        const path=join(dir,folder.name,'recycled-names.json')
        observe?.file(path)
        try {
          const removed=read(path)
          if (!Array.isArray(removed) || !removed.length || !removed.every(named)) throw Error('invalid')
          backup=removed
          for (const name of removed) names.add(name)
        } catch (cause) {
          if (cause.code!=='ENOENT') warnings.push({path:rel(root,path),message:'回收站任务清单无法读取'})
        }
      }
      let known=false
      try {
        const project=readProject(file,folder.name,versions=>{
          for (const v of versions) names.add(v.name)
          known=true
        })
        if (!recycled) add(project)
        else if (backup && (backup.length!==project.versions.length || backup.some((name,i)=>name!==project.versions[i].name)))
          warnings.push({path:rel(root,file),message:'回收站索引和任务清单不一致，请核对两个文件'})
      } catch {
        // 只按磁盘目录定位，不显示坏文件里的字段或解析异常片段。
        unavailable.add(folder.name)
        const warning={path:rel(root,file),message:recycled?'回收站索引无法读取':'作品索引无法读取'}
        warnings.push(warning)
        if (!known && !backup && (recycled || !recoverNames(join(dir,folder.name),folder.name))) {
          uncertainOwner=true
          warning.message+='，已暂停从归属不明的旧回执重建作品'
        }
      }
    }
  }
  scan(home,false)
  scan(join(home,'回收站'),true)
  for (const group of legacyGroups) {
    if (unreadableDirectory || unavailable.has(group.id)) {
      for (const {name} of group.entries) if (byName.has(name)) names.add(name)
      continue
    }
    if (groups.some(p => p.id === group.id)) continue
    const versions = group.entries.filter(v => byName.has(v.name) && !names.has(v.name)).map(v => ({
      name:v.name, label:v.label, mode:'legacy', feedback:v.feedback ? [{ text:v.feedback, scope:'version' }] : [],
      exports:(v.exports || []).filter(path => {
        const file=join(work,path)
        observe?.file(file)
        return existsSync(file)
      }).map(path => ({ path, legacy:true })),
      rejected:v.rejected
    }))
    add({ id:group.id, title:group.title, character:group.character, notes:group.notes, versions })
  }
  for (const job of data) if (!names.has(job.name)) {
    names.add(job.name)
    const id=receiptGroup(job.name)
    if (!unreadableDirectory && !uncertainOwner && !unavailable.has(id)) add({
      id,title:job.title, versions:[{ name:job.name,mode:'legacy' }]
    })
  }
  groups.sort((a,b) => Number(b.versions.some(v=>activeHas(active,v.name))) - Number(a.versions.some(v=>activeHas(active,v.name)))
    || String(b.versions.at(-1).started || '').localeCompare(String(a.versions.at(-1).started || '')))
  return {groups,names}
}

export function locate(root, name, active) {
  const project = catalog(root, active).find(p => p.versions.some(v => v.name === name))
  if (!project) throw new VideoError('作品或版本不存在')
  const version = project.versions.find(v => v.name === name)
  return { project, version, dir:join(projectDir(root,project.id),version.number), run:directory(root,name) }
}

// 索引是提交点。后续生成的可读档案失败时，不允许回滚已经被索引引用的文件。
export class ProjectDocumentError extends VideoError {}

export function saveProject(root, project) {
  const dir = projectDir(root, project.id)
  const file = join(dir,'project.json')
  if (existsSync(file)) {
    try { readProject(file,project.id) }
    catch (cause) { throw new VideoError('作品索引无法读取，请核对 '+rel(root,file),{cause}) }
  }
  const versions = project.versions.map(v => {
    const { hasVideo, status, message, stage, tracking, checked, ...fixed } = v
    if (v.exports) fixed.exports=v.exports.map(({availablePath,...record})=>record)
    return fixed
  })
  writeAtomic(file, { ...project, versions, updated:now() })
  try { writeDocument(dir,project) }
  catch(cause){ throw new ProjectDocumentError('作品索引已保存，作品档案.md 更新失败，请检查文件占用与磁盘空间',{cause}) }
}

function writeDocument(dir,project){
  const lines = ['# ' + project.title, '', '角色　' + (project.character || '未指定'),
    '采用　' + (project.adopted?.path || '待定'), '']
  if (project.archivedAt) lines.push('已归档　' + project.archivedAt, '')
  for (const v of project.versions) {
    lines.push('## ' + v.number + '　' + (v.label || v.title || project.title), '',
      '任务　[' + v.name + '](../../runs/' + encodeURIComponent(v.name) + '/)', '')
    if (existsSync(join(dir,v.number,'审片报告.md'))) lines.push('[审片报告]('+v.number+'/审片报告.md)', '')
    if (v.request) lines.push('需求　' + v.request, '')
    if (v.parent) lines.push('沿用　' + v.parent, '')
    for (const f of v.feedback || []) lines.push('- 意见 ' + (f.time == null ? '' : f.time + ' 秒　') + f.text)
    for (const e of v.exports || []) lines.push('- [导出 ' + basename(e.path) + '](../../' + encodeURI(e.path) + ')')
    lines.push('')
  }
  writeAtomic(join(dir,'作品档案.md'),lines.join('\n'))
}

// 只在收到用户的实际制作、导入或归档操作时写入工程。旧作品浏览时不搬文件。
export function register(root, name, plan, reserve) {
  directory(root,name)
  const {groups:list,names} = scanCatalog(root)
  if (names.has(name)) throw new VideoError('该任务名已使用，请续查或新建版本')
  let project
  if (plan.parent && !plan.fork) {
    project = list.find(p => p.versions.some(v=>v.name===plan.parent))
    if (!project) throw new VideoError('找不到要继承的作品版本')
  } else {
    const title = plan.title || name
    project = { id:safeTitle(title).slice(0,42) + '-' + randomUUID().slice(0,8), title,
      character:plan.character || '', versions:[] }
  }
  const number = versionLabel(project.versions.length)
  const archived = join(projectDir(root,project.id),number)
  const dir = archived+'.'+randomUUID()+'.staging'
  const script = plan.prompt ? readFileSync(plan.prompt, 'utf8') : ''
  for (const f of plan.inputs || []) {
    if (!existsSync(f.path)) throw new VideoError('参考素材不存在，请先修正清单')
  }
  reserve?.()
  mkdirSync(dir, { recursive:true })
  const version = { name, number, deliveryRoot:plan.deliveryRoot, started:now(), mode:plan.mode || 'agent',
    parent:plan.parent, label:plan.label, request:plan.request || script, creative:plan.creative, rule:plan.rule, freeOnly:plan.freeOnly||undefined,
    alias:plan.alias, inputs:[], exports:[], feedback:[] }
  if (plan.character && !project.character) project.character = plan.character
  writeAtomic(join(dir,'task.json'),{project:project.id,number,name})
  writeAtomic(join(dir,'用户需求.md'),version.request || project.title)
  if (script) writeAtomic(join(dir,'发包提示词.txt'),script)
  for (const [i, f] of (plan.inputs || []).entries()) {
    const path = join(dir,'素材',String(i+1) + '-' + safeTitle(f.name))
    mkdirSync(dirname(path),{recursive:true})
    copyFileSync(f.path,path,constants.COPYFILE_EXCL)
    version.inputs.push({ name:f.name,mime:f.mime,role:f.role,path:rel(root,join(archived,'素材',basename(path))) })
  }
  renameSync(dir,archived)
  // 在原作品实做新版本才恢复。复用素材另开作品，不动来源。
  delete project.archivedAt
  project.versions.push(version)
  try { saveProject(root,project) }
  catch (e) {
    if (!(e instanceof ProjectDocumentError)) renameSync(archived,dir)
    throw e
  }
  return { project,version,dir:archived }
}

export function detail(root,name,active) {
  const { project,version:v,dir,run } = locate(root,name,active)
  const raw = existsSync(join(run,'receipt.json')) ? read(join(run,'receipt.json')) : {}
  const brief = typeof raw.prompt === 'string' && /^briefs[\\/][^\\/]+\.txt$/.test(raw.prompt)
    ? optional(member(workspace(root),raw.prompt)) : ''
  const prompt = optional(join(dir,'发包提示词.txt')) || brief
  const actual = optional(join(run,'submitted_prompt.txt'))
  const evidence = existsSync(join(run,'evidence.json')) ? read(join(run,'evidence.json')) : null
  const inputs = (v.inputs || raw.inputs || []).map(({name,mime,role})=>({name,mime,role}))
  const mediaInfo = existsSync(join(run,'media-info.json')) ? read(join(run,'media-info.json')) : null
  const hasReceipt=Boolean(raw.marker && raw.sessionId && raw.accountKey)
  const canRecover=hasReceipt && !v.hasVideo && project.versions.at(-1).name===v.name &&
    (v.status==='exhausted' && v.retryReason!==false || v.status==='failed' &&
      (v.retryReason==='busy'||v.retryReason===undefined && v.message==='Muse 返回服务繁忙，未收到 MP4'))
  return { project, version:v, hasReceipt,canRecover, inputs, prompt, actual, evidence, mediaInfo, review:optional(join(dir,'审片报告.md')), folder:rel(root,dir) }
}

export function annotate(root,name,input,active) {
  const { text,scope='version',time,kind='feedback',title,archived }=input
  const {project, version:v,dir} = locate(root,name)
  if (kind==='delete') return recycle(root,project,input,active)
  if (kind === 'rename') {
    if (!title?.trim()) throw new VideoError('请填写标题')
    project.title = title.trim()
  } else if (kind === 'unadopt') {
    if (project.adopted?.name!==name || project.adopted.index!==input.index)
      throw new VideoError('成品已变化，请重新打开作品')
    delete project.adopted
  } else if (kind === 'archive') {
    if (typeof archived !== 'boolean') throw new VideoError('请选择归档或恢复作品')
    if (archived) project.archivedAt ??= now()
    else delete project.archivedAt
  } else {
    if (typeof text !== 'string' || !text.trim()) throw new VideoError('内容不能为空')
    if (kind === 'review') writeAtomic(join(dir,'审片报告.md'),text)
    else {
      if (!['version','project','global'].includes(scope)) throw new VideoError('请选择意见范围')
      if (time != null && (!Number.isFinite(time) || time < 0)) throw new VideoError('时间点无效')
      v.feedback ??= []
      v.feedback.push({ text,scope,time,at:now() })
      writeAtomic(join(dir,'用户反馈.md'),v.feedback.map(f=>'## '+f.scope+(f.time==null?'':' · '+f.time+' 秒')+'\n\n'+f.text).join('\n\n'))
    }
  }
  saveProject(root,project)
  return { name,number:v.number,folder:rel(root,dir) }
}
