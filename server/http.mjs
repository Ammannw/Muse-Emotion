import { createServer } from 'node:http'
import { workspaceId as identify } from './connection/endpoint.mjs'
import { accountDir } from './paths.mjs'
import { once } from 'node:events'
import { createReadStream, lstatSync, readFileSync, readdirSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { detail, annotate,member,workspace,locate } from './projects.mjs'
import { review } from './frames.mjs'
import {createCatalogReader} from './catalog-cache.mjs'
import {withUpload} from './ingest.mjs'
import { importVideo, diagnostics } from './import.mjs'
import { prepare,roles,inputOf,previewDirect,addCharacter } from './guide.mjs'
import { clip, preview, exportGif, adopt, previewFile, exportFile } from './media.mjs'
import { pipeline } from 'node:stream/promises'
import { Desk } from './desk.mjs'
import { ProductionPool } from './production-pool.mjs'
import {httpFailure,recentFailures} from './diagnostics.mjs'
import { AccountRequests } from './accounts/requests.mjs'
import { directory, jobs, stageForm } from './runs.mjs'
import {environment,mediaTools} from './environment.mjs'
import { VideoError } from './video.mjs'
import { buildId } from './connection/build-id.mjs'

import { styles, saveStyles } from './creation/styles.mjs'
import {listDrafts,readDraft,draftFile,writeDraft} from './creation/drafts.mjs'
import { discuss } from './creation/discussion.mjs'

const {version}=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8'))
const pages = new Map([['/', ['index.html','text/html']]])
const mime = new Map([['.js','text/javascript'],['.css','text/css'],['.svg','image/svg+xml']])
for (const file of readdirSync(new URL('../web/', import.meta.url), { recursive: true })) {
  const type = mime.get(extname(file))
  if (type) pages.set('/'+file.replaceAll('\\','/'), [file, type])
}

function json(res, code, data) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(data))
}

async function video(req, res, root, name) {
  const file = join(directory(root, name), 'original.mp4')
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat?.isFile() || !stat.size) return json(res, 404, { error: '找不到原片' })
  const { size } = stat
  const range = req.headers.range
  let start = 0, end = size - 1
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range)
    if (m) {
      start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
      end = m[1] && m[2] ? Math.min(end, Number(m[2])) : end
    }
    if (!m || start > end || start >= size) {
      res.writeHead(416, { 'Content-Range': 'bytes */' + size })
      return res.end()
    }
    res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`)
  }
  res.writeHead(range ? 206 : 200, {
    'Content-Type': 'video/mp4', 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes'
  })
  if (req.method === 'HEAD') return res.end()
  await pipeline(createReadStream(file, { start, end }), res)
}

// 仅限回环，拒绝跨站写入，不提供凭据、任意路径读取或透传协议。
export async function serve({ root, open, port = 0, timing, shared=false, prewarm=true, folder }) {
  const workspaceId = identify(resolve(root,'..'))
  const accounts = new AccountRequests()
  const readCatalog=createCatalogReader(root)
  let opening, currentDesk, submitting=0, writes=0
  function get() {
    opening ??= open().then(driver => {
      currentDesk = new ProductionPool(driver, root, timing)
      if(prewarm)currentDesk.start()
      return currentDesk
    }).catch(e => {
      opening = undefined
      throw e
    })
    return opening
  }
  async function route(req, res) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Content-Security-Policy', "default-src 'self'; media-src 'self' blob:; img-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'")
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== url) ||
        (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])))
      return json(res, 403, { error: '仅接受本机同源请求' })
    if (req.headers['x-muse-workspace'] && req.headers['x-muse-workspace']!==workspaceId) {
      res.setHeader('X-Muse-Workspace',workspaceId)
      return json(res,409,{error:'工作台属于其他工作区，请核对端口'})
    }
    const {pathname:path,searchParams:query} = new URL(req.url, url)
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (pages.has(path)) {
        const [file, type] = pages.get(path)
        const bytes = readFileSync(new URL('../web/' + file, import.meta.url))
        res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' })
        return res.end(bytes)
      }
      if(path==='/api/workspace')return json(res,200,folder?.info()??{path:workspace(root),readonly:true})
      if(path==='/api/environment')return json(res,200,await environment())
      if (path === '/api/identity') return json(res,200,{app:'muse-video',version,buildId,workspace:workspaceId,store:identify(accountDir),shared})
      if (path.startsWith('/api/video/')) return video(req, res, root, decodeURIComponent(path.slice(11)))
      if (path === '/api/projects') {
        const name = new URL(req.url,url).searchParams.get('name')
        // 浏览和剪辑本地作品无需等待 Studio 账号库打开。
        const snapshot = currentDesk?.state()
        const active = snapshot?.activeTasks ?? snapshot?.active ?? null
        if(name)return json(res,200,detail(root,name,active))
        const {etag,body}=await readCatalog(active,query.has('report'))
        res.setHeader('ETag',etag)
        if(req.headers['if-none-match']===etag){
          res.writeHead(304)
          return res.end()
        }
        res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'})
        return res.end(body)
      }
      if (path === '/api/drafts') {
        const id=query.get('id')
        if (!id) return json(res,200,listDrafts(root))
        if (!query.has('index')) return json(res,200,readDraft(root,id))
        const file=draftFile(root,id,Number(query.get('index')),Number(query.get('revision')))
        res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':'attachment',
          'Content-Length':lstatSync(file.path).size})
        return pipeline(createReadStream(file.path),res)
      }
      if (path === '/api/styles') return json(res,200,styles(root))
      if (path === '/api/characters') return json(res,200,roles(root).map(c=>c.name))
      if (path === '/api/diagnostics') {
        const warnings=[]
        const groups=diagnostics(root,warnings)
        return json(res,200,query.has('report')?{groups,warnings,recent:recentFailures(root)}:groups)
      }
      if (path === '/api/clip') return json(res,200,await clip(root,query.get('name')))
      if (path === '/api/sheet') {
        const {dir}=locate(root,query.get('name'))
        const page=query.get('page')
        if(!/^page-\d+\.jpg$/.test(page)) throw new VideoError('无效的审片页')
        const file=member(dir,join('review',page))
        if(!lstatSync(file,{throwIfNoEntry:false})?.isFile()) throw new VideoError('审片页不存在')
        res.writeHead(200,{'Content-Type':'image/jpeg'})
        return pipeline(createReadStream(file),res)
      }
      if (path === '/api/gif' || path === '/api/preview') {
        const file = path==='/api/gif' ? exportFile(root,query.get('name'),Number(query.get('index')))
          : previewFile(root,query.get('name'),query.get('key'))
        const stat = lstatSync(file,{throwIfNoEntry:false})
        if (!stat?.isFile()) return json(res,404,{error:'预览已失效，请重新生成'})
        res.writeHead(200,{'Content-Type':'image/gif','Content-Length':stat.size})
        return pipeline(createReadStream(file),res)
      }
      if (path === '/api/character' || path === '/api/input') {
        const file = path === '/api/character' ? roles(root).find(c=>c.name===query.get('name'))
          : inputOf(root,query.get('name'),Number(query.get('index')))
        if (!file) throw new VideoError('找不到角色')
        const source = member(workspace(root),file.path)
        res.writeHead(200,{'Content-Type':file.mime,'Content-Length':lstatSync(source).size})
        return pipeline(createReadStream(source),res)
      }
      if (path === '/api/state') {
        const loaded = !!opening
        const desk = await get()
        if (loaded && new URL(req.url, url).searchParams.has('refresh') && !desk.task && !desk.connected)
          await desk.exclusive(() => desk.driver.refresh?.())
        const state = desk.state()
        return json(res, 200, { app: 'muse-video', version, ...state,
          jobs: query.has('brief') ? undefined : jobs(root, state.activeTasks ?? state.active) })
      }
    }
    if (req.method === 'POST') {
      if (req.headers['x-muse-video'] !== '1') return json(res, 403, { error: '缺少本机请求标识' })
      if(path==='/api/workspace'){
        if(!folder)throw new VideoError('请从工作台启动后更改目录')
        const data=await new Request(url+path,{method:'POST',body:req,duplex:'half'}).json()
        if(data.action==='open')return json(res,200,await folder.open())
        if(folder.locked)throw new VideoError('工作目录正在切换，请完成后重新打开工作台')
        if(data.action==='choose')return json(res,200,await folder.choose())
        if(data.action!=='move')throw new VideoError('未知工作目录操作')
        if(writes>1||currentDesk?.state().activeTasks?.length||currentDesk?.logins.size)
          throw new VideoError('请等待当前任务完成后再迁移')
        return json(res,200,await folder.move(data.token))
      }
      if(folder?.locked)return json(res,409,{error:'工作目录正在切换，请完成后重新打开工作台'})
      if(path==='/api/environment'){
        const {action}=await new Request(url+path,{method:'POST',body:req,duplex:'half'}).json()
        // HTTP 不接收可执行文件路径或下载地址。通过本机文件选择器确认文件。
        if(action==='install')return json(res,200,await mediaTools.install())
        if(action==='pick')return json(res,200,await mediaTools.pick())
        if(action==='auto')return json(res,200,await mediaTools.auto())
        throw new VideoError('不支持此环境操作')
      }
      if(path==='/api/production-session') {
        const {name}=await new Request(url+path,{method:'POST',body:req,duplex:'half'}).json()
        return json(res,200,await (await get()).session(name))
      }
      if(path==='/api/jobs'||path==='/api/jobs/free'||path==='/api/jobs/deliver'){
        let attempted,registered=false
        try{
          const desk=await get()
          if(submitting>=desk.dispatch.settings.maxParallel)
            throw new VideoError(`已达到最大并行制作数（${desk.dispatch.settings.maxParallel}），请等待现有任务完成或先暂停查询`)
          submitting++
          registered=true
          const result=await withUpload(req,async form=>{
            if(form.get('mode')==='direct' && form.get('confirmed')!=='1')
              throw new VideoError('请先确认创作方案，再生成视频')
            desk.requireSlot()
            attempted=form.get('name')||undefined
            const {name,plan,rollback}=await stageForm(root,form)
            try{
              // 独立路径让旧版服务明确拒绝受限请求，防止忽略新字段后按普通任务提交。
              plan.freeOnly=true
              plan.delivery=path==='/api/jobs/deliver'
              await prepare(root,form,plan)
              if(plan.mode==='direct'){
                plan.accountKey=form.get('accountKey')||undefined
                if(Boolean(plan.alias)!==Boolean(plan.accountKey))throw new VideoError('请重新选择制作账号')
              }
              attempted=name
              return await desk.send(name,plan)
            }catch(error){await rollback();throw error}
          })
          return json(res,202,result)
        }catch(error){
          // HTTP 错误也可能发生在云端收件之后。仅依据本次发包阶段与落盘回执判断。
          let submission='not_sent'
          if(attempted){
            try{
              const receipt=join(directory(root,attempted),'receipt.json')
              if(lstatSync(receipt,{throwIfNoEntry:false}))submission='receipt'
            }catch(cause){
              submission='unknown'
              httpFailure(root,req.url,cause)
            }
          }
          const {status,...body}=httpFailure(root,req.url,error)
          return json(res,status,{...body,submission})
        }finally{if(registered)submitting--}
      }
      if(path==='/api/characters')return json(res,201,await withUpload(req,form=>addCharacter(root,form)))
      if(path==='/api/import')return json(res,201,await withUpload(req,form=>importVideo(root,form)))
      if(path==='/api/drafts'&&req.headers['content-type']?.startsWith('multipart/form-data')){
        return json(res,200,await withUpload(req,data=>writeDraft(root,JSON.parse(data.get('draft')),data.getAll('files'))))
      }
      const input = new Request(url + path, { method: 'POST', headers: req.headers, body: req, duplex: 'half' })
      if (path === '/api/drafts') return json(res,200,await writeDraft(root,await input.json()))
      if (path === '/api/styles') return json(res,200,saveStyles(root,await input.json()))
      if (path === '/api/creation-preview') return json(res,200,previewDirect(root,await input.json()))
      if (path === '/api/discussion') {
        const args = await input.json()
        const reply = await discuss(root,args,async(selection,fn)=>{
          if(selection.action==='send'&&selection.step===0&&selection.alias&&!selection.accountKey)
            throw new VideoError('请重新选择讨论账号')
          return (await get()).discuss(selection,fn)
        })
        return json(res,200,reply)
      }
      if (path === '/api/accounts' || path === '/api/accounts/recheck') {
        const data = await input.json().catch(cause => {throw new VideoError('无法读取账号操作',{cause})})
        if(path==='/api/accounts/recheck')return json(res,200,accounts.recheck(data?.id))
        return accounts.handle(req,res,data,await get(),json)
      }
      if (path === '/api/export' || path === '/api/preview' || path === '/api/adopt') {
        const {name,options,index} = await input.json()
        if (path === '/api/adopt') return json(res,200,adopt(root,name,index))
        const convert=path==='/api/export'?exportGif:preview
        return json(res,200,await convert(root,name,options))
      }
      if (path === '/api/notes') {
        const data = await input.json()
        return json(res,200,annotate(root,data.name,data,currentDesk?.state().activeTasks ?? currentDesk?.state().active))
      }
      if (path === '/api/review') return json(res,200,await review(root,(await input.json()).name))
      if (path === '/api/control') {
        const desk = await get()
        const data = await input.json().catch(cause => { throw new VideoError('无法读取操作', { cause }) })
        switch (data?.action) {
          case 'policy': return json(res, 200, await desk.configure(data))
          case 'quota': return json(res, 200, await desk.checkQuota(data.alias))
          case 'connect': return json(res, 200, await desk.connect(data.alias))
          case 'disconnect': return json(res, 200, await desk.disconnect())
          case 'evidence': return json(res,200,await desk.session(data.name,true))
          case 'retrieve': return json(res,200,await desk.retrieve(data.name,data.candidate))
          case 'recover': return json(res, 200, await desk.recover(data.name))
          case 'resume': return json(res, 200, await desk.resume(data.name,data.background===true))
          case 'pause': return json(res, 200, await desk.pause(data.name))
          default: throw new VideoError('不支持的操作')
        }
      }
    }
    json(res, 404, { error: '没有这个入口' })
  }
  const server = createServer((req, res) => {
    if(req.method==='POST')writes++
    route(req, res).catch(e => {
      if (res.headersSent || res.destroyed) { res.destroy(); return }
      const {status,...body}=httpFailure(root,req.url,e)
      json(res,status,body)
    }).finally(()=>{if(req.method==='POST')writes--})
  })
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
  const host = '127.0.0.1:' + server.address().port
  const url = 'http://' + host
  return {
    url, desk:get,
    async close() {
      const done = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await done
      if (opening) await (await opening).close()
    }
  }
}
