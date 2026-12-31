import {createHash, randomUUID} from 'node:crypto'
import {appendFileSync, closeSync, existsSync, linkSync, lstatSync, openSync, readFileSync,
  readSync, renameSync, truncateSync, unlinkSync, writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {VideoError, local} from './video-error.mjs'

const hash=()=>createHash('sha256')
const digest=value=>hash().update(JSON.stringify(value)).digest('hex')
const invalid=()=>new VideoError('下载范围或字节数与原附件不符，请核对制作会话')
const idleLimit=60_000
function checkIdle(elapsed){
  if(elapsed>=idleLimit)throw Object.assign(Error('下载停滞'),{code:'DOWNLOAD_IDLE'})
}

function fileHash(path, length) {
  const h=hash(), bytes=Buffer.allocUnsafe(256*1024)
  const fd=openSync(path,'r')
  try {
    for(let pos=0;pos<length;){
      const n=readSync(fd,bytes,0,Math.min(bytes.length,length-pos),pos)
      if(!n)throw invalid()
      h.update(bytes.subarray(0,n))
      pos+=n
    }
    return h
  } finally {closeSync(fd)}
}

function regular(path) {
  const st=lstatSync(path,{throwIfNoEntry:false})
  if(st && !st.isFile())throw new VideoError('下载目录中存在异常文件，已停止写入')
  return st
}

// 数据先落盘，再原子替换断点。进程中途退出时只信最后一段已核实的前缀。
function restore(part, meta, key) {
  const data=regular(part)
  if(!regular(meta)||!data||data.nlink!==1)return
  let saved
  try { saved=JSON.parse(readFileSync(meta,'utf8')) }
  catch(e){if(e instanceof SyntaxError)return;throw e}
  if(saved?.key!==key||!saved.validator||!Number.isSafeInteger(saved.bytes)||
     saved.bytes<=0||saved.bytes>data.size||saved.bytes>=saved.total)return
  const h=fileHash(part,saved.bytes)
  if(h.copy().digest('hex')!==saved.hash)return
  if(data.size!==saved.bytes)truncateSync(part,saved.bytes)
  return {...saved,h}
}

function save(meta, record){
  const tmp=meta+'.'+randomUUID()
  try {
    writeFileSync(tmp,JSON.stringify(record),{flag:'wx',flush:true})
    renameSync(tmp,meta)
  } finally {if(existsSync(tmp))unlinkSync(tmp)}
}

function parseReply(reply, offset, size) {
  let total, start=0
  const length=reply.length==null?null:Number(reply.length)
  if(reply.status===206){
    const range=/^bytes (\d+)-(\d+)\/(\d+)$/i.exec(reply.range)
    if(!range)throw invalid()
    start=Number(range[1])
    total=Number(range[3])
    if(start!==offset || Number(range[2])!==total-1 || start>=total ||
       (length!=null && length!==total-start))throw invalid()
  }else if(reply.status===200){
    total=length??size
  }else {
    const cause=Object.assign(Error('media request failed'),{code:'GATEWAY_ERROR',httpStatus:reply.status})
    throw new VideoError(reply.status===404?'Muse 已找不到该附件（404），已保留会话记录':'原附件暂时无法读取，请核对制作会话',{cause})
  }
  if(total!=null && (!Number.isSafeInteger(total)||total<8 || (size!=null&&total!==size)))throw invalid()
  // 不存原链接和响应头。没有可靠的版本信息时不能安全拼接。
  const strong=reply.etag && !/^W\//i.test(reply.etag)
  const validator=strong||reply.modified ? digest([reply.etag,reply.modified]) : null
  return {start,total,validator}
}

function publish(part, dest, state, bytes, expected){
  const same=path=>regular(path)?.size===bytes && fileHash(path,bytes).digest('hex')===expected
  const head=Buffer.alloc(8),fd=openSync(part,'r')
  try { readSync(fd,head) } finally { closeSync(fd) }
  if(head.toString('ascii',4)!=='ftyp'||!same(part))throw invalid()
  for(const input of state.inputs||[]){
    if(!input.mime?.startsWith('video/') || input.size!=null && input.size!==bytes)continue
    if(!input.digest && (!input.path || !regular(input.path)))
      throw new VideoError('旧回执的参考视频不可用，无法核对同大小回片')
    if(input.digest ? input.digest===expected : same(input.path))
      throw new VideoError('取回的内容是原始动作参考')
  }
  if(regular(dest)){
    if(!same(dest))throw new VideoError('原片已存在且内容不同，停止覆盖')
  }else linkSync(part,dest)
  unlinkSync(part)
}

export async function downloadVideo(fleet,id,state,file,dir,{signal,onProgress,now=Date.now}={}){
  const part=join(dir,'video.part'), meta=part+'.json', dest=join(dir,'original.mp4')
  const key=digest([id,state.sessionId,state.marker,file.path,file.byteLen])
  const saved=local('无法核对下载断点',()=>restore(part,meta,key))
  let transfer
  async function open(offset){
    signal?.throwIfAborted()
    transfer=randomUUID()
    if(fleet.videoRequest){
      const started=now()
      let response=await fleet.videoRequest(id,'video.open',{transfer,path:file.path,offset})
      while(response.awaitingHeaders){
        signal?.throwIfAborted()
        checkIdle(now()-started)
        response=await fleet.videoRequest(id,'video.pull',{transfer})
      }
      return response
    }
    // 旧适配器只能返回完整内容，按 HTTP 200 处理，绝不追加到断点。
    const {buffer}=await fleet.protocolMedia(id,file.path,'video/mp4')
    if(!Buffer.isBuffer(buffer))throw invalid()
    return {status:200,length:buffer.length,data:buffer.toString('base64'),end:true}
  }
  let offset=saved?.bytes??0
  let reply=await open(offset)
  if(offset && reply.status===416){
    offset=0
    reply=await open(0)
  }
  let header=parseReply(reply,offset,file.byteLen)
  if(header.start && (header.validator!==saved.validator || header.total!==saved.total)){
    reply=await open(0)
    header=parseReply(reply,0,file.byteLen)
  }
  let bytes=header.start
  const h=bytes?saved.h:hash()
  if(!bytes)local('无法创建下载临时文件',()=>{
    if(regular(meta))unlinkSync(meta)
    if(regular(part))unlinkSync(part)
    writeFileSync(part,'',{flag:'wx'})
  })
  const {total,validator}=header
  let lastByte=now()
  onProgress?.({bytes,total})
  for(;;){
    signal?.throwIfAborted()
    if(typeof reply.data!=='string'||typeof reply.end!=='boolean')throw invalid()
    const data=Buffer.from(reply.data,'base64')
    if(data.length){
      bytes+=data.length
      if(total!=null && bytes>total)throw invalid()
      h.update(data)
      local('下载写入失败，请检查磁盘空间和权限',()=>{
        appendFileSync(part,data,{flag:'a',flush:true})
        if(!reply.end && total && validator && bytes<total)
          save(meta,{key,bytes,total,validator,hash:h.copy().digest('hex')})
      })
      lastByte=now()
      onProgress?.({bytes,total})
    }
    if(reply.end)break
    checkIdle(now()-lastByte)
    signal?.throwIfAborted()
    try {
      reply=await fleet.videoRequest(id,'video.pull',{transfer})
    } catch(cause) {
      // 部分网关关闭只返回通用错误。本次已推进断点才重连，避免协议不兼容时空转。
      if(cause.code==='BRIDGE_ERROR' && validator && total && bytes>header.start && bytes<total)
        throw Object.assign(Error('视频传输中断',{cause}),{code:'DOWNLOAD_INTERRUPTED'})
      throw cause
    }
  }
  if(!bytes || (total!=null&&bytes!==total))throw invalid()
  local('保存原片失败，请检查目标目录',()=>{
    publish(part,dest,state,bytes,h.digest('hex'))
    if(regular(meta))unlinkSync(meta)
  })
}
