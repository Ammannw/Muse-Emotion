// Compare the development runtime and the installer's full shared FFmpeg build.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { basename, join, resolve } from 'node:path'
import { cpSync, mkdirSync, mkdtempDisposableSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { sampleVideo } from '../test/video-fixture.mjs'
import { encode, probe } from '../server/encode.mjs'
import { importVideo } from '../server/import.mjs'

const root = resolve(import.meta.dirname, '..')
const original = join(root, 'runtime')
const candidate = join(root, 'desktop/build/ffshared/bin')
const evidence = resolve(root, process.env.MUSE_REVIEW_DIR || 'runs/ui-review/ffshared')
mkdirSync(evidence, {recursive:true})
using temp = mkdtempDisposableSync(join(evidence, 'compare-'))
const shared = join(temp.path, 'shared-bin')
cpSync(candidate, shared, {recursive:true})
const sample = join(temp.path, 'sample.mp4')
const report = {sample:'synthetic testsrc2 + anullsrc', versions:{}, capabilities:{}}
const sha256 = data => createHash('sha256').update(data).digest('hex')
const run = (file,...args) => execFileSync(file,args,{windowsHide:true,encoding:'utf8'})
const ff = (folder,tool,flag) => run(join(folder,tool+'.exe'),'-hide_banner','-'+flag)

function checkCapabilities(tool) {
  const before = ff(original,tool,'version')
  const after = ff(shared,tool,'version')
  assert.match(before,/--enable-static/)
  assert.equal(after,before.replace('--enable-static','--enable-shared'))
  report.versions[tool] = after.split(/\r?\n/)[0]
  const flags = ['formats','muxers','demuxers','codecs','encoders','decoders','filters','devices',
    'protocols','pix_fmts','sample_fmts','layouts','colors','bsfs','dispositions']
  if (tool==='ffmpeg') flags.push('hwaccels')
  for (const flag of flags) {
    const expected = ff(original,tool,flag)
    assert.ok(expected.trim())
    assert.equal(ff(shared,tool,flag),expected,tool+' -'+flag)
    report.capabilities[tool+'/'+flag] = sha256(expected)
  }
}

async function checkSample(folder,name) {
  const stage = join(temp.path,name)
  mkdirSync(stage)
  process.env.PATH = folder
  for (const tool of ['ffmpeg','ffprobe'])
    assert.equal(run(tool,'-hide_banner','-version'),ff(folder,tool,'version'))
  const source = await probe(sample)
  assert.deepEqual([source.width,source.height,source.times.length,source.duration,source.audio],[720,720,96,4,true])
  const form = new FormData()
  form.set('video',new File([readFileSync(sample)],'sample.mp4',{type:'video/mp4'}))
  const runs = join(stage,'runs')
  const imported = join(runs,(await importVideo(runs,form)).name,'original.mp4')
  const media = await probe(imported)
  assert.equal(media.audio,false)
  assert.deepEqual(media.times,source.times)
  const gif = join(stage,'默认导出.gif')
  const normal = await encode(sample,gif)
  assert.deepEqual([normal.width,normal.height,normal.duration,normal.frames,normal.audio],[320,320,4,96,false])
  const edited = join(stage,'选段导出.gif')
  const cut = await encode(imported,edited,{
    segments:[{start:1,end:3,speed:2}],crop:{x:13,y:27,width:321,height:642},
    size:160,fps:12,colors:64,dither:'none',loop:3
  })
  assert.deepEqual([cut.width,cut.height,cut.frames,cut.duration],[80,160,12,1])
  const review = join(stage,'review')
  run(join(original,'python/python.exe'),'-B','-X','utf8',join(root,'tools/review_video.py'),sample,review)
  const pages = readdirSync(review).sort()
  assert.deepEqual(pages,['frames.csv','page-001.jpg','page-002.jpg','page-003.jpg','page-004.jpg','sticker-240.gif'])
  const files = {}
  for (const file of [gif,edited,imported,...pages.map(f=>join(review,f))]) {
    const data = readFileSync(file)
    files[basename(file)] = {bytes:data.length,sha256:sha256(data)}
  }
  return {normal,cut,files}
}

process.chdir(temp.path)
try {
  process.env = {SystemRoot:process.env.SystemRoot,WINDIR:process.env.WINDIR,TEMP:temp.path,TMP:temp.path,
    USERPROFILE:temp.path,LOCALAPPDATA:temp.path,APPDATA:temp.path,PATH:original}
  checkCapabilities('ffmpeg')
  checkCapabilities('ffprobe')
  sampleVideo(sample,join(original,'ffmpeg.exe'))
  const before = await checkSample(original,'static')
  const after = await checkSample(shared,'shared')
  assert.deepEqual(after,before)
  report.sampleSHA256 = sha256(readFileSync(sample))
  report.identicalOutputs = after
  writeFileSync(join(evidence,'synthetic.json'),JSON.stringify(report,null,2)+'\n')
  console.log(report.sample,Object.keys(report.capabilities).length,'identical listings,',
    Object.keys(after.files).length,'identical import, GIF and review files')
} finally {
  process.chdir(root)
}
