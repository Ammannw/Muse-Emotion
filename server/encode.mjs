import { execFile } from 'node:child_process'
import {mediaTools} from './environment.mjs'
import { randomUUID } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { VideoError } from './video.mjs'

const run = promisify(execFile)
const processOptions = { windowsHide: true, maxBuffer: Infinity }

// 从显示时间戳计算时间轴，保留可变帧率及末帧时长。GIF 最小延时为百分之一秒。
export async function probe(source) {
  const {ffprobe}=await mediaTools.require()
  try {
    const { stdout } = await run(ffprobe, [
      '-v','error', ...(/\.gif$/i.test(source) ? ['-min_delay','1'] : []), '-show_entries',
      'stream=index,width,height,duration_ts,codec_type,time_base:stream_side_data=rotation:frame=stream_index,best_effort_timestamp,duration',
      '-of','json',resolve(source),
    ], processOptions)
    const { streams, frames } = JSON.parse(stdout)
    const video = streams.find(s => s.codec_type === 'video')
    const data = frames.filter(f => f.stream_index === video.index)
    const [num, den] = video.time_base.split('/').map(Number)
    const first = data[0].best_effort_timestamp
    const times = data.map(f => (f.best_effort_timestamp - first) * num / den)
    const last = data.at(-1)
    const ticks = last.duration > 0 ? last.best_effort_timestamp - first + last.duration : video.duration_ts
    const duration = ticks * num / den
    if (!Number.isFinite(duration) || duration <= times.at(-1) ||
        times.some((t,i) => !Number.isFinite(t) || (i && t < times[i-1])))
      throw new VideoError('无法确定视频帧的显示时间')
    const {width, height} = video
    const rotated = video.side_data_list?.some(s => Math.abs(s.rotation) % 180 === 90)
    return { width: rotated ? height : width, height: rotated ? width : height,
      duration, times, audio: streams.some(s => s.codec_type === 'audio') }
  } catch (cause) {
    if (cause instanceof VideoError) throw cause
    throw new VideoError('视频无法解码，请检查源文件与 FFprobe', {cause})
  }
}

// 预设只提供相对通用设置的差异，用户的显式选项和已保存的选段始终优先。
export const gifPresets=[{id:'anime-live',label:'实景表情',dither:'none'}]

export function optionsOf(src, raw = {}) {
  if (!raw || typeof raw!=='object') throw new VideoError('请检查 GIF 导出设置')
  const preset=gifPresets.find(item=>item.id===raw.preset)
  if (raw.preset!=null && !preset) throw new VideoError('无法识别 GIF 导出预设，请核对预设名称')
  const {size=320, fps=0, loop=0, crop, colors=256, dither=preset?.dither??'sierra2_4a',
    segments=[{start:0,end:src.duration}]} = raw
  if (!Number.isInteger(size) || size < 1 || size > 65535) throw new VideoError('GIF 长边应为 1 到 65535 像素')
  if (!Number.isFinite(fps) || fps < 0 || fps > 100) throw new VideoError('帧率超出 GIF 定时范围')
  if (!Number.isInteger(colors) || colors < 2 || colors > 256) throw new VideoError('GIF 色数应为 2 到 256')
  if (!Number.isInteger(loop) || loop < -1 || loop > 65535) throw new VideoError('GIF 循环次数无效')
  if (!['none','bayer','sierra2_4a'].includes(dither)) throw new VideoError('不支持此抖动模式')
  if (crop != null) {
    const {x,y,width,height} = crop
    if (![x,y,width,height].every(Number.isInteger) || x<0 || y<0 || width<1 || height<1 ||
        x+width>src.width || y+height>src.height) throw new VideoError('请在原片范围内按像素裁切')
  }
  if (!Array.isArray(segments) || !segments.length) throw new VideoError('请选择导出片段')
  let elapsed=0
  const parts = segments.map((segment,i) => {
    let {start,end,startFrame,endFrame,speed=1} = segment ?? {}
    const byFrame=startFrame!==undefined||endFrame!==undefined
    if(byFrame){
      if(start!==undefined||end!==undefined||!Number.isSafeInteger(startFrame)||!Number.isSafeInteger(endFrame)||
         startFrame<0||startFrame>=endFrame||endFrame>src.times.length)
        throw new VideoError('请检查第 '+(i+1)+' 段帧号，从 0 开始，结束帧不包含在选段内')
      start=src.times[startFrame]
      end=src.times[endFrame]??src.duration
    }
    if(![start,end,speed].every(Number.isFinite)||speed<=0||start< -0.5||end>src.duration+0.5)
      throw new VideoError('请检查第 '+(i+1)+' 段起止时间和播放速度')
    start=Math.max(0,start)
    end=Math.min(src.duration,end)
    if(start>=end)throw new VideoError('请检查第 '+(i+1)+' 段起止时间和播放速度')
    // 只修正按秒选段的零延时尾帧。完整帧、精确帧号和可表示的原选段均原样保留。
    if(!byFrame&&!fps&&end<src.duration&&src.times){
      const first=src.times.find(t=>t>=start)
      const last=src.times.findLast(t=>t<end)
      const tick=t=>Math.round((elapsed+(t-start)/speed)*100+1e-8)
      if(last>first&&end-last<=0.5&&end-last<=0.5*speed&&
         !src.times.includes(end)&&tick(end)===tick(start+last-first))end=last
    }
    elapsed+=(end-start)/speed
    return {start,end,speed}
  })
  const {targetKB} = raw
  if (targetKB != null && (!Number.isFinite(targetKB) || targetKB<=0))
    throw new VideoError('目标体积应大于零')
  return {size, fps, loop, ...(preset ? {preset:preset.id} : {}), ...(crop ? {crop:{x:crop.x,y:crop.y,width:crop.width,height:crop.height}} : {}), colors, dither, segments:parts,
    ...(targetKB != null ? {targetKB} : {})}
}

function segmentOf(src, {start,end,speed}, fps) {
  const first = src.times.findIndex(t => t >= start)
  const after = src.times.findIndex(t => t >= end)
  const stop = after < 0 ? src.times.length : after
  if (first < 0 || first >= stop) throw new VideoError('所选区间里没有视频帧')
  const seconds = (end-start)/speed
  const filters = ['trim=start_frame='+first+':end_frame='+stop, 'setpts=PTS-STARTPTS']
  if (speed !== 1) filters.push('settb=AVTB', 'setpts=round(PTS/'+speed+')')
  let timestamps
  if (fps) {
    const frames = Math.max(1, Math.round(seconds*fps))
    // 逐帧向上取整会把刚越过采样点的帧推到下一格，造成重复与跳帧。
    filters.push('tpad=stop_mode=clone:stop_duration='+seconds, 'fps='+fps+':round=near', 'trim=end_frame='+frames)
    timestamps = Array.from({length:frames}, (_, i) => i/fps)
  } else {
    timestamps = src.times.slice(first,stop).map(t => (t-src.times[first])/speed)
  }
  return {filters,seconds,timestamps}
}

function timeline(src, {segments, fps}) {
  const timestamps = []
  // 片段边界相减后可能把 12.5 厘秒算成 12.49999999999999。
  const ticks = seconds => Math.round(seconds*100+1e-8)
  let elapsed = 0
  const parts = segments.map(segment => {
    const part = segmentOf(src, segment, fps)
    for (const t of part.timestamps) timestamps.push(ticks(elapsed+t))
    // 每段都有独立起止点。按累计起点合流，避免拼接器按平均帧率猜测末帧时长。
    if (segments.length > 1) part.filters.push('settb=AVTB', 'setpts=PTS+'+Math.round(elapsed*1e6))
    elapsed += part.seconds
    return part.filters.join(',')
  })
  const duration = ticks(elapsed)
  // 累计后再取整，不用相同的整数延时近似 24 fps。
  const delays = timestamps.map((t,i) => (timestamps[i+1] ?? duration) - t)
  if (delays.some(d => d < 1 || d > 65535)) throw new VideoError('帧间隔超出 GIF 表示范围，请调整帧率或速度')
  const labels = prefix => parts.map((_,i) => '['+prefix+i+']').join('')
  const graph = parts.length===1 ? '[0:v:0]'+parts[0] :
    '[0:v:0]split='+parts.length+labels('src')+';'+
    parts.map((filter,i) => '[src'+i+']'+filter+'[cut'+i+'];').join('')+
    labels('cut')+'interleave=n='+parts.length+':duration=longest'
  return {graph,duration,timestamps,finalDelay:delays.at(-1)}
}

function readLoop(bytes) {
  const header = Buffer.from('!\xff\x0bNETSCAPE2.0\x03\x01','latin1')
  const pos = bytes.indexOf(header)
  return pos < 0 ? -1 : bytes.readUInt16LE(pos+header.length)
}

async function render(source, tmp, src, options, clock) {
  const {size, crop, colors, dither, loop} = options
  const shape = crop || src
  const factor = size / Math.max(shape.width,shape.height)
  const width = Math.max(1,Math.round(shape.width*factor))
  const height = Math.max(1,Math.round(shape.height*factor))
  const filters = [
    clock.graph, ...(crop ? ['crop='+crop.width+':'+crop.height+':'+crop.x+':'+crop.y+':exact=1'] : []),
    'scale='+width+':'+height+':flags=lanczos','setsar=1','format=rgb24','split[a][b]',
  ]
  const graph = filters.join(',')+';[a]palettegen=stats_mode=full:max_colors='+colors+
    ':reserve_transparent='+(colors>2 ? 1 : 0)+'[p];[b][p]paletteuse=diff_mode=rectangle:dither='+
    (dither === 'none' ? 0 : dither)+'[out]'
  await run((await mediaTools.require()).ffmpeg, [
    '-v','error','-xerror','-nostdin','-n','-i',resolve(source),'-filter_complex',graph,'-map','[out]','-an',
    '-fps_mode','passthrough','-enc_time_base','1:100','-loop',String(loop),'-final_delay',String(clock.finalDelay),tmp,
  ],processOptions)
  return {width,height,bytes:statSync(tmp).size}
}

async function verify(tmp, {width,height}, options, clock) {
  const gif = await probe(tmp)
  const bytes = readFileSync(tmp)
  if (gif.width!==width || gif.height!==height || gif.audio || readLoop(bytes)!==options.loop ||
      gif.times.length!==clock.timestamps.length || Math.round(gif.duration*100)!==clock.duration ||
      gif.times.some((t,i) => Math.abs(Math.round(t*100)-clock.timestamps[i])>1))
    throw new VideoError('GIF 回读与设定不符，请检查时间范围和速度')
  return { width,height,duration:gif.duration,frames:gif.times.length,bytes:bytes.length,audio:gif.audio,options }
}

export async function encode(source, dest, raw = {}, src) {
  if (existsSync(dest)) throw new VideoError('导出文件已存在，请换一个名称')
  src ??= await probe(source)
  const options = optionsOf(src, raw)
  const clock = timeline(src, options)
  const folder = dirname(resolve(dest))
  const tmp = join(folder,'.'+randomUUID()+'.gif')
  const trial = tmp+'.trial.gif'
  try {
    mkdirSync(folder,{recursive:true})
    const target = options.targetKB == null ? Infinity : options.targetKB * 1024
    // GIF 头尾及每帧控制块、图像描述和数据块的最少开销，不含调色板及像素。
    const minimum = 14 + 21*clock.timestamps.length
    const full = await render(source,tmp,src,options,clock)
    let output = full, size = options.size
    while (target>minimum && output.bytes>target && size>1) {
      // 根据已编码的每像素开销估算下一档，留少量余量，避免逐像素反复编码。
      const factor = Math.sqrt((target-minimum)/(output.bytes-minimum))
      size = Math.max(1,Math.floor(size*factor*0.98))
      if (existsSync(trial)) unlinkSync(trial)
      output = await render(source,trial,src,{...options,size},clock)
    }
    // 连单像素也超标时交付用户原先选的尺寸，避免交付不可辨认的缩略图。
    const reduced = size<options.size && output.bytes<=target
    const file = reduced ? trial : tmp
    const result = await verify(file,reduced ? output : full,reduced ? {...options,size} : options,clock)
    if (options.targetKB != null) {
      result.requestedSize = options.size
      result.targetMet = result.bytes<=target
    }
    linkSync(file,dest)
    return result
  } catch (cause) {
    if (cause instanceof VideoError) throw cause
    throw new VideoError('GIF 导出失败，请检查 FFmpeg 和输出目录',{cause})
  } finally {
    for (const path of [tmp,trial]) if (existsSync(path)) unlinkSync(path)
  }
}
