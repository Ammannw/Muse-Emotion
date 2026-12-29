import {mediaType} from '../web/media-type.js'
import {mediaTools} from './environment.mjs'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import Busboy from 'busboy'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempDisposable} from 'node:fs/promises'
import {createWriteStream,openAsBlob} from 'node:fs'
import {pipeline} from 'node:stream/promises'
import {VideoError} from './video.mjs'

// 文件流写到私有临时目录，表单只持有磁盘 Blob。文件名仅作标签，顺序按请求到达顺序保留。
export async function withUpload(req,handle){
  await using tmp=await mkdtempDisposable(join(tmpdir(),'muse-upload-'))
  const parts=[],writes=[]
  let failure
  try{
    const parser=Busboy({headers:req.headers,defParamCharset:'utf8',preservePath:true,limits:{fieldSize:Infinity}})
    parser.on('field',(key,value)=>parts.push({key,value}))
    parser.on('file',(key,stream,{filename,mimeType})=>{
      const path=join(tmp.path,String(parts.length))
      parts.push({key,path,filename,mimeType})
      writes.push(pipeline(stream,createWriteStream(path,{flags:'wx',mode:0o600})).catch(error=>{
        failure??=error
        parser.destroy(error)
      }))
    })
    await pipeline(req,parser)
  }catch(error){failure??=error}
  await Promise.all(writes)
  if(failure)throw new VideoError('素材表单读取失败，请检查文件和本机空间',{cause:failure})
  const form=new FormData()
  for(const {key,path,filename,mimeType,value} of parts){
    if(!path)form.append(key,value)
    else {
      const type=mediaType(filename,mimeType)
      if(type!==mimeType&&key!=='video'){
        const {ffprobe}=await mediaTools.require()
        try{
          const {stdout}=await promisify(execFile)(ffprobe,['-v','error','-protocol_whitelist','file,pipe',
            '-select_streams','v:0','-show_entries','stream=codec_type','-of','csv=p=0',path],{windowsHide:true})
          if(stdout.trim()!=='video')throw Error('missing visual stream')
        }catch(cause){throw new VideoError('素材无法识别，请核对图片或视频格式',{cause})}
      }
      form.append(key,await openAsBlob(path,{type}),filename||'')
    }
  }
  return await handle(form)
}

export async function writeUpload(file,path){
  await pipeline(file.stream(),createWriteStream(path,{flags:'wx',mode:0o600}))
}
