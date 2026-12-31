import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempDisposableSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { sampleVideo } from './video-fixture.mjs'
import { encode, optionsOf, probe } from '../server/encode.mjs'
import { VideoError } from '../server/video.mjs'

const sample = mkdtempDisposableSync(join(tmpdir(), 'muse-sample-'))
after(() => sample.remove())
const source = join(sample.path, 'test.mp4')
sampleVideo(source)
function output(t) {
  const tmp = mkdtempDisposableSync(join(tmpdir(), 'muse-gif-'))
  t.after(() => tmp.remove())
  return join(tmp.path, '短片', '成片.gif')
}

test('原片按显示时间解码，默认导出保留连续 96 帧和整四秒', async t => {
  const orig = await probe(source)
  assert.deepEqual([orig.width, orig.height, orig.duration, orig.times.length, orig.audio], [720,720,4,96,true])
  const dest = output(t)
  const result = await encode(source, dest)
  assert.deepEqual([result.width,result.height,result.duration,result.frames,result.audio], [320,320,4,96,false])
  assert.equal(result.bytes, statSync(dest).size)
  const gif = await probe(dest)
  assert.deepEqual(gif.times.map(t => Math.round(t*100)), orig.times.map(t => Math.round(t*100)))
  assert.equal(result.options.loop, 0)
  assert.equal(result.options.dither, 'sierra2_4a')
  await assert.rejects(encode(source, dest), /已存在/)
  assert.equal(statSync(dest).size, result.bytes)
})

test('实景表情预设关闭抖色，沿用原比例、原速和原帧，显式设置优先', async t=>{
  const preset='anime-live'
  const result=await encode(source,output(t),{preset})
  assert.deepEqual([result.width,result.height,result.duration,result.frames],[320,320,4,96])
  assert.deepEqual(result.options,{preset,size:320,colors:256,fps:0,loop:0,dither:'none',segments:[{start:0,end:4,speed:1}]})
  const src=await probe(source)
  const manual={preset,size:200,colors:64,fps:12,loop:2,dither:'bayer',segments:[{start:1,end:2,speed:1.5}]}
  assert.deepEqual(optionsOf(src,manual),manual)
  assert.throws(()=>optionsOf(src,{preset:'typo'}),/预设/)
})

test('显式选择原始 24 fps 不因时间基舍入重复或跳过帧', async t => {
  const dest = output(t)
  await encode(source, dest, {fps:24, size:110})
  const hashes = execFileSync('ffmpeg', ['-v','error','-i',dest,'-f','framemd5','-'],
    {encoding:'utf8', windowsHide:true}).trim().split(/\r?\n/).filter(s => !s.startsWith('#')).map(s => s.split(',').at(-1))
  assert.equal(new Set(hashes).size, 96)
})

test('像素裁切后按长边缩放，自定帧率、速度、颜色、抖动和循环', async t => {
  const dest = output(t)
  const result = await encode(source, dest, {
    segments: [{ start: 1, end: 3, speed: 2 }],
    crop: {x: 13, y: 27, width: 321, height: 642},
    size: 160, fps: 12, colors: 64, dither: 'none', loop: 3,
  })
  assert.deepEqual([result.width,result.height,result.duration,result.frames],[80,160,1,12])
  assert.equal(result.options.colors, 64)
  assert.equal(result.options.loop, 3)
})

test('按左闭右开边界取原帧，单帧慢放保留末帧时间', async t => {
  const dest = output(t)
  const result = await encode(source,dest, {
    segments: [{ start: 2/24, end: 3/24, speed: 0.5 }], size: 81, dither: 'bayer', loop: -1,
  })
  assert.equal(result.frames, 1)
  assert.equal(result.duration, 0.08)
})

test('越界、无法表示的速度及无效滤镜参数明确报错，不生成交付文件', async t => {
  const dest = output(t)
  for (const options of [
    { segments: [{ start: 2, end: 1 }] }, { segments: [{start:0,end:1,speed:0}] },
    { segments: [{start:0,end:1,speed:8}] }, { crop: {x:700,y:12,width:21,height:100} },
    { dither:'bayer:foo' }, { size:0 }, { fps:-1 }, { colors:257 }, { loop:65536 },
  ]) await assert.rejects(encode(source, dest, options), VideoError)
  assert.equal(existsSync(dest), false)
})

test('重排、分段变速、重复选段，以累计时刻保留每段的所有原帧', async t => {
  const dest = output(t)
  const first = { start: 2, end: 2.5, speed: 2 }
  const segments = [first, {start: 0, end: 0.25, speed: 0.5}, first]
  const result = await encode(source,dest,{size:100, segments, dither:'none'})
  assert.deepEqual([result.frames,result.duration],[30,1])
  const gif = await probe(dest)
  assert.deepEqual([gif.times[0],gif.times[12],gif.times[18]],[0,0.25,0.75])
  const hashes = execFileSync('ffmpeg', ['-v','error','-i',dest,'-fps_mode','passthrough','-f','framemd5','-'],
    {encoding:'utf8', windowsHide:true}).trim().split(/\r?\n/).filter(s => !s.startsWith('#')).map(s => s.split(',').at(-1))
  assert.deepEqual(hashes.slice(0,12), hashes.slice(18))
  assert.notEqual(hashes[0],hashes[12])
})

test('指定目标后只缩尺寸，保留分段速度、输出帧率和时长', async t => {
  const dest = output(t)
  const segments = [{ start: 0, end: 1, speed: 2 }, {start: 3, end: 3.25, speed: 0.5}]
  const result = await encode(source,dest,{size:240, fps:12, segments, targetKB:55})
  assert.ok(result.targetMet)
  assert.ok(result.width<240 && result.width>1)
  assert.equal(result.requestedSize, 240)
  assert.equal(result.options.size, result.width)
  assert.deepEqual(result.options.segments, segments)
  assert.deepEqual([result.frames,result.duration],[12,1])
  assert.ok(result.bytes<=55*1024)
  assert.equal(result.bytes,statSync(dest).size)
})

test('极小目标达不到时保留正常尺寸并如实反馈，不删除原帧凑体积', async t => {
  const dest = output(t)
  const result = await encode(source,dest,{size:100, targetKB:1})
  assert.equal(result.targetMet,false)
  assert.ok(result.bytes>1024)
  assert.equal(result.width,100)
  assert.equal(result.frames,96)
  assert.equal(result.bytes,statSync(dest).size)
})


test('秒数只容忍半秒内的片尾误差，读回与落档使用实际边界',async t=>{
  for(const end of [2.9167,2.92,4.5]){
    const r=await encode(source,output(t),{size:90,segments:[{start:0,end}]})
    assert.equal(r.frames,end>4?96:70)
    assert.ok(Math.abs(r.duration-end)<=0.5)
    assert.equal(r.options.segments[0].end,end>4?4:70/24)
  }
  await assert.rejects(encode(source,output(t),{segments:[{start:0,end:4.51}]}),/起止时间/)
})
test('帧号从零起、终点不含该帧，兼容分段变速与可变帧率',async t=>{
  const r=await encode(source,output(t),{size:90,segments:[{startFrame:0,endFrame:12,speed:2},{startFrame:90,endFrame:96}]})
  assert.deepEqual([r.frames,r.duration],[18,0.5])
  const src={duration:1,times:[0,0.04,0.28,0.45]}
  assert.deepEqual(optionsOf(src,{segments:[{startFrame:1,endFrame:3}]}).segments,[{start:0.04,end:0.45,speed:1}])
  for(const bad of [{startFrame:1,endFrame:5},{startFrame:2,endFrame:1},{startFrame:1,end:1}]){
    assert.throws(()=>optionsOf(src,{segments:[bad]}),VideoError)
  }
})
