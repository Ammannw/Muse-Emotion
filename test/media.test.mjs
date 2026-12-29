import assert from 'node:assert/strict'
import test from 'node:test'
import { sampleVideo } from './video-fixture.mjs'
import { existsSync,mkdtempDisposableSync,mkdirSync,writeFileSync,readFileSync } from 'node:fs'
import { basename,join } from 'node:path'
import { tmpdir } from 'node:os'
import { preview,exportGif,adopt,exportFile,clip } from '../server/media.mjs'
import { register,catalog,annotate } from '../server/projects.mjs'
import { review } from '../server/frames.mjs'
import { ChildProcess, execFileSync } from 'node:child_process'
import { unlinkSync } from 'node:fs'
import { previewFile } from '../server/media.mjs'
import { probe } from '../server/encode.mjs'

test('审片检测所有音轨的真实电平，复看已有图集也能读出信号',async()=>{
  using temp=mkdtempDisposableSync(join(tmpdir(),'muse-levels-'))
  const root=join(temp.path,'runs')
  const dir=join(root,'one')
  mkdirSync(dir,{recursive:true})
  const create=(tracks=[])=>execFileSync('ffmpeg',['-nostdin','-v','error','-y',
    '-f','lavfi','-i','color=size=80x60:duration=0.25',
    ...tracks.flatMap(input=>['-f','lavfi','-i',input]),'-map','0:v',
    ...tracks.flatMap((_,i)=>['-map',String(i+1)+':a']),'-t','0.25','-c:v','libx264',
    '-c:a','aac',join(dir,'original.mp4')],{windowsHide:true})
  create()
  register(root,'one',{mode:'import',title:'音量测试'})
  const absent=await review(root,'one')
  assert.equal(absent.audio.status,'absent')
  assert.deepEqual(absent.audio.tracks,[])
  create(['anullsrc','sine=frequency=600'])
  const mixed=await review(root,'one')
  assert.deepEqual(mixed.pages,absent.pages)
  assert.equal(mixed.audio.status,'signal')
  assert.equal(mixed.audio.tracks.length,2)
  assert.equal(mixed.audio.tracks[0].peakDbfs,null)
  assert.ok(mixed.audio.peakDbfs>-22 && mixed.audio.peakDbfs<-12)
  assert.equal(mixed.audio.tracks[1].peakDbfs,mixed.audio.peakDbfs)
  assert.ok(mixed.audio.tracks[1].rmsDbfs<mixed.audio.peakDbfs)
})

test('预览与导出复用同一编码，参数、原片或预览文件变动时重算，成品字节独立',async t=>{
  using temp=mkdtempDisposableSync(join(tmpdir(),'muse-preview-'))
  const root=join(temp.path,'runs')
  const source=join(root,'one','original.mp4')
  mkdirSync(join(root,'one'),{recursive:true})
  const create=filter=>execFileSync('ffmpeg',['-nostdin','-v','error','-y','-f','lavfi',
    '-i',filter+'=size=160x120:rate=24:duration=2','-c:v','libx264','-pix_fmt','yuv420p',source],{windowsHide:true})
  create('testsrc2')
  register(root,'one',{title:'临时剪辑',mode:'import'})
  let renders=0
  const spawn=ChildProcess.prototype.spawn
  t.mock.method(ChildProcess.prototype,'spawn',function(options){
    if(/^ffmpeg(?:\.exe)?$/i.test(basename(options.file))&&options.args.includes('-filter_complex'))renders++
    return spawn.call(this,options)
  })
  const options={size:96,segments:[{start:0,end:0.5},{start:1,end:2,speed:2}],
    crop:{x:5,y:10,width:140,height:80},fps:12,loop:2,dither:'none',colors:64}
  const cached=result=>previewFile(root,'one',new URL(result.url,'http://localhost').searchParams.get('key'))
  const first=await preview(root,'one',options)
  assert.equal(renders,1)
  const same={...options,crop:{width:140,height:80,x:5,y:10},segments:first.options.segments}
  assert.equal((await preview(root,'one',same)).url,first.url)
  const record=await exportGif(root,'one',same)
  assert.equal(renders,1)
  assert.equal(record.frames,12)
  assert.equal(record.duration,1)
  const output=exportFile(root,'one',record.index)
  const original=readFileSync(output)
  const corrupt=Buffer.from(original)
  corrupt[corrupt.length-1]=0
  writeFileSync(cached(first),corrupt)
  assert.deepEqual(readFileSync(output),original)
  const next=await exportGif(root,'one',options)
  assert.equal(renders,2)
  assert.deepEqual(readFileSync(exportFile(root,'one',next.index)),original)
  const second=await preview(root,'one',{...options,colors:32})
  assert.equal(renders,3)
  unlinkSync(cached(second))
  await exportGif(root,'one',{...options,colors:32})
  assert.equal(renders,4)
  const before=await preview(root,'one',options)
  assert.equal(renders,5)
  create('testsrc')
  const replaced=await exportGif(root,'one',options)
  assert.equal(renders,6)
  assert.notDeepEqual(readFileSync(exportFile(root,'one',replaced.index)),readFileSync(cached(before)))
  assert.equal((await probe(output)).times.length,12)
  const reduced=await preview(root,'one',{...options,size:300,targetKB:12})
  assert.ok(reduced.options.size<300)
  const previous=renders
  const copy=await exportGif(root,'one',{...options,size:300,targetKB:12})
  assert.equal(renders,previous)
  assert.equal(copy.requestedSize,300)
  assert.deepEqual(copy.options,reduced.options)
})

test('用临时样片独立验收预览、逐帧审片、导出归档和采用',async t=>{
  const tmp=mkdtempDisposableSync(join(tmpdir(),'gif-archive-'))
  t.after(()=>tmp.remove())
  const root=join(tmp.path,'runs')
  mkdirSync(join(root,'one'),{recursive:true})
  sampleVideo(join(root,'one','original.mp4'))
  const {dir}=register(root,'one',{title:'测试',character:'星豆',mode:'import'})
  const p=await clip(root,'one')
  assert.equal(p.times.length,96)
  const frames=await review(root,'one')
  assert.equal(frames.pages.length,4)
  assert.equal(frames.audio.status,'silent')
  assert.equal(frames.audio.peakDbfs,null)
  annotate(root,'one',{kind:'review',text:'检查存档关联'})
  const options={segments:[{start:0,end:1}],size:240}
  const temp=await preview(root,'one',options)
  assert.equal(temp.frames,24)
  assert.equal(catalog(root)[0].versions[0].exports.length,0)
  const gif=await exportGif(root,'one',options)
  assert.ok(existsSync(join(dir,'exports')))
  assert.equal(gif.frames,24)
  assert.equal(catalog(root)[0].versions[0].exports[0].index,1)
  assert.equal(gif.width,240)
  const recipe=JSON.parse(readFileSync(join(tmp.path,gif.path.replace(/\.gif$/,'.json'))))
  assert.deepEqual(recipe.options,gif.options)
  assert.equal(catalog(root)[0].adopted,undefined)
  assert.throws(()=>exportFile(root,'one',0))
  mkdirSync(join(tmp.path,'成品','星豆'),{recursive:true})
  const old=join(tmp.path,'成品','星豆','测试.gif')
  writeFileSync(old,'preserve')
  const adopted=adopt(root,'one',1)
  assert.notEqual(adopted.path,'成品/星豆/测试.gif')
  assert.equal(readFileSync(old,'utf8'),'preserve')
  assert.deepEqual(readFileSync(join(tmp.path,adopted.path)),readFileSync(exportFile(root,'one',1)))
})
