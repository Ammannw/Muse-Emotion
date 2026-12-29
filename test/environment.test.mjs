import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempDisposableSync,existsSync,writeFileSync,copyFileSync,mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {MediaTools} from '../server/environment.mjs'
import {runtime} from '../server/paths.mjs'

test('没有媒体环境时只提示，下载校验失败不会发布工具',async()=>{
  using tmp=mkdtempDisposableSync(join(tmpdir(),'muse-env-'))
  let calls=0
  const tools=new MediaTools(tmp.path,[],async path=>{calls++;writeFileSync(path,'not a 7z')})
  assert.equal((await tools.inspect()).ready,false)
  await assert.rejects(tools.require(),{code:'MEDIA_REQUIRED'})
  assert.equal(calls,0)
  const result=await Promise.allSettled([tools.install(),tools.install()])
  assert.equal(calls,1)
  for(const x of result)assert.match(x.reason.message,/校验/)
  assert.equal((await tools.inspect()).ready,false)
  assert.equal(existsSync(join(tmp.path,'choice.json')),false)
})

test('不能跨目录拼出工具对，指定路径可记住；选择失败保留可用版本',async()=>{
  using tmp=mkdtempDisposableSync(join(tmpdir(),'muse-env-'))
  const a=join(tmp.path,'一'),b=join(tmp.path,'二')
  mkdirSync(a);mkdirSync(b)
  for(const [src,dir] of [['ffmpeg.exe',a],['ffprobe.exe',b]])copyFileSync(join(runtime,src),join(dir,src))
  const tools=new MediaTools(tmp.path,[a,b])
  assert.equal((await tools.inspect()).ready,false)
  const chosen=await tools.use(runtime)
  assert.equal(chosen.ready,true)
  await assert.rejects(tools.use(a),/FFmpeg/)
  const next=new MediaTools(tmp.path,[])
  assert.equal((await next.require()).ffmpeg,join(runtime,'ffmpeg.exe'))
})

test('传输中断不能覆盖原有选择，恢复自动查找后仍能处理本机视频',async()=>{
  using tmp=mkdtempDisposableSync(join(tmpdir(),'muse-offline-'))
  const tools=new MediaTools(tmp.path,[runtime],async file=>{
    writeFileSync(file,'partial')
    throw Error('ECONNRESET')
  })
  assert.equal((await tools.use(join(runtime,'ffmpeg.exe'))).kind,'local')
  await assert.rejects(tools.install(),/ECONNRESET/)
  assert.equal((await tools.inspect()).kind,'local')
  assert.equal((await tools.auto()).kind,'runtime')
})
