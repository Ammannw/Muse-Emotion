import { workspaceFetch } from './workspace.js'

const clamp = (n, min, max) => Math.max(min, Math.min(n, max))
const sec = t => t.toFixed(3)
const sizeOf = bytes => bytes >= 1048576 ? (bytes / 1048576).toFixed(2) + ' MB' : Math.ceil(bytes / 1024) + ' KB'

// 帧号用于操作，导出时交给编码器原始时间戳，避免把四舍五入后的时间当作边界。
function frameAt(times, t, nearest = false) {
  let lo = 0, hi = times.length - 1
  while (lo < hi) {
    const m = Math.ceil((lo + hi) / 2)
    if (times[m] <= t) lo = m
    else hi = m - 1
  }
  if (nearest && times[lo + 1] - t < t - times[lo]) return lo + 1
  return lo
}

function thumbnails(canvas, source, clip) {
  const video = document.createElement('video')
  const buffer = document.createElement('canvas')
  const ctx = buffer.getContext('2d')
  const ratio = clip.width / clip.height
  buffer.height = 128
  buffer.width = Math.round(canvas.clientWidth * buffer.height / canvas.clientHeight) || 1
  const count = Math.max(1, Math.min(clip.times.length, Math.round(buffer.width / (buffer.height * ratio))))
  const w = buffer.width / count
  const fit = Math.max(w / clip.width, buffer.height / clip.height)
  const cw = w / fit, ch = buffer.height / fit
  let index = 0
  function draw() {
    if (index >= count || video.seeking) return
    const time = clip.duration * (index + 0.5) / count
    if (Math.abs(video.currentTime - time) > 0.001) {
      video.currentTime = time
      return
    }
    ctx.drawImage(video, (clip.width - cw) / 2, (clip.height - ch) / 2, cw, ch,
      Math.floor(index * w), 0, Math.ceil(w), buffer.height)
    index++
    if (index < count) return draw()
    // 完成一整条后再替换，避免拖动窗口时出现逐块补齐的空白。
    canvas.width = buffer.width
    canvas.height = buffer.height
    canvas.getContext('2d').drawImage(buffer,0,0)
  }
  video.muted = true
  video.onloadeddata = video.onseeked = draw
  video.onerror = () => { canvas.title = '时间轴缩略图加载失败' }
  video.src = source
  return () => {
    video.onerror = video.onloadeddata = video.onseeked = null
    video.removeAttribute('src')
    video.load()
  }
}

// 从已编码的 GIF 读取实际帧和延时。只保留首尾两段，避免常驻整片解码图像。
async function playSeam(url, canvas, signal) {
  if (!globalThis.ImageDecoder) throw Error('接头预览需要 WebView2 或新版 Edge')
  const response = await workspaceFetch(url, {signal})
  if (!response.ok) throw Error('请重新生成 GIF 预览')
  const data = await response.arrayBuffer()
  signal.throwIfAborted()
  const decoder = new ImageDecoder({data, type:'image/gif'})
  const head = [], tail = []
  let first = 0, last = 0, raf
  const release = () => {
    cancelAnimationFrame(raf)
    for (const item of [...head,...tail]) item.image.close()
  }
  try {
    await decoder.tracks.ready
    const count = decoder.tracks.selectedTrack.frameCount
    for (let i=0; i<count; i++) {
      signal.throwIfAborted()
      const { image } = await decoder.decode({frameIndex:i})
      const ms = image.duration / 1000 || 100
      if (first < 450) {
        head.push({image,ms})
        first += ms
      } else {
        tail.push({image,ms})
        last += ms
        while (last - tail[0].ms >= 450) {
          last -= tail[0].ms
          tail.shift().image.close()
        }
      }
    }
    signal.throwIfAborted()
    const frames = tail.concat(head)
    canvas.width = frames[0].image.displayWidth
    canvas.height = frames[0].image.displayHeight
    const ctx = canvas.getContext('2d')
    let i = 0, next = performance.now()
    function draw(now) {
      if (now >= next) {
        const {image,ms} = frames[i]
        ctx.clearRect(0,0,canvas.width,canvas.height)
        ctx.drawImage(image,0,0)
        i = (i+1) % frames.length
        next = Math.max(next+ms,now)
      }
      raf = requestAnimationFrame(draw)
    }
    draw(next)
    signal.addEventListener('abort', release, {once:true})
  } catch (e) {
    release()
    throw e
  } finally { decoder.close() }
}

const rail = `
  <div class="cut-transport">
    <div>
      <button data-do="back" aria-label="上一帧" title="上一帧（←）"><svg viewBox="0 0 24 24"><path d="M5 5v14M19 5 9 12l10 7z"/></svg></button>
      <button data-do="play" aria-label="播放选段" title="播放或暂停（空格）"><svg viewBox="0 0 24 24"><path d="M6 4l13 8-13 8z"/></svg></button>
      <button data-do="next" aria-label="下一帧" title="下一帧（→）"><svg viewBox="0 0 24 24"><path d="M19 5v14M5 5l10 7-10 7z"/></svg></button>
      <span class="cut-clock"></span>
    </div>
    <span class="cut-length"></span>
  </div>
  <div class="cut-track" tabindex="-1" title="点击定位，拖动两端裁剪或拖动中间平移">
    <canvas></canvas>
    <div class="cut-span" data-part="move"></div>
    <div class="cut-playhead" data-part="seek"></div>
    <div class="cut-grip cut-left" data-part="start" role="slider" tabindex="0" aria-label="选段起点" title="起点（← → 逐帧微调）"></div>
    <div class="cut-grip cut-right" data-part="end" role="slider" tabindex="0" aria-label="选段终点" title="终点（← → 逐帧微调）"></div>
  </div>
  <div class="cut-limits">
    <button data-do="in" title="将当前帧设为起点（I）"></button>
    <button data-do="all">选取全片</button>
    <button data-do="out" title="保留至当前帧（O）"></button>
  </div>
  <div class="cut-actions">
    <button data-do="add">＋ 添加片段</button>
    <span class="cut-total"></span>
    <button data-do="join" hidden disabled>拼接预览</button>
    <button data-do="seam" disabled>循环接头</button>
  </div>
  <div class="cut-pieces"></div>`

const panel = `
  <h2>GIF 导出<small class="cut-origin"></small></h2>
  <label>预设<select name="preset"><option value="">通用</option></select></label>
  <label>长边<select name="size"><option value="240">240 px</option><option value="320" selected>320 px</option><option value="480">480 px</option><option value="custom">自定义</option></select></label>
  <label hidden>像素<input name="pixels" type="number" min="1" max="65535" value="320" required></label>
  <label>帧率<select name="fps"><option value="0">跟随原片</option><option>12</option><option>15</option><option>20</option><option>24</option><option value="custom">自定义</option></select></label>
  <label hidden>每秒帧数<input name="rate" type="number" min="0" max="100" step="any" value="24" required></label>
  <label>速度<span class="cut-speed"><input name="pace" type="range" min="0.25" max="2" step="0.05" value="1" aria-label="调整速度"><input name="speed" type="number" min="0" step="any" value="1" aria-label="速度倍数" required>×</span></label>
  <label>循环<select name="loop"><option value="0">无限循环</option><option value="-1">播放一次</option><option value="custom">指定次数</option></select></label>
  <label hidden>播放次数<input name="repeat" type="number" min="2" max="65536" value="2" required></label>
  <details><summary>更多参数</summary>
    <label>目标体积<span class="cut-speed"><input type="number" name="targetKB" min="0" step="any" placeholder="不限">KB</span></label>
    <label>裁切<select name="crop"><option value="full">原比例</option><option value="square">居中方形</option><option value="custom">自定义区域</option></select></label>
    <div class="cut-bounds" hidden></div>
    <label>色数<input type="number" min="2" max="256" name="colors" value="256" required></label>
    <label>抖动<select name="dither"><option value="sierra2_4a">自动扩散</option><option value="bayer">有序</option><option value="none">关闭</option></select></label>
  </details>
  <button class="cut-preview" disabled type="button" aria-label="放大 GIF 预览">
    <img alt="" hidden><span><strong>GIF 预览</strong><small role="status">正在生成…</small></span>
  </button>
  <p class="cut-warning" role="status" hidden></p>
  <p class="error" hidden role="alert"></p>
  <button class="primary" type="button" data-do="export">导出 GIF</button>`

export function mountCutter({ name, area, options, video, api, refresh }) {
  const abort = new AbortController()
  const { signal } = abort
  const editor = document.createElement('section')
  editor.className = 'cut-editor'
  const form = document.createElement('form')
  form.className = 'cut-settings'
  form.textContent = '读取原片…'
  form.onsubmit = e => e.preventDefault()
  area.append(editor)
  options.append(form)
  const preview = document.createElement('dialog')
  preview.className = 'cut-full'
  preview.innerHTML = '<div class="heading"><strong>GIF 预览</strong><button aria-label="关闭">×</button></div><img alt="导出效果"><canvas hidden></canvas><p role="status" hidden></p>'
  preview.querySelector('button').onclick = () => preview.close()
  document.body.append(preview)
  const saved = { controls:video.controls, loop:video.loop, playbackRate:video.playbackRate }
  let stopThumbs, observer, timer, thumbTimer, raf, revision = 0
  const ready = api('clip?name=' + encodeURIComponent(name)).then(clip => {
    if (!signal.aborted) return attach(clip)
  }).catch(e => {
    form.className = 'error'
    form.textContent = '无法读取时间轴。' + e.message
  })

  function attach(clip) {
    const n = clip.times.length, edges = [...clip.times, clip.duration]
    let left = 0, right = n, pointer, rendering = false, waiting = false
    let pieces = [{left, right, speed:1}]
    const startOf = part => part.start ?? edges[part.left]
    const endOf = part => part.end ?? edges[part.right]
    let active = 0, seam
    editor.innerHTML = rail
    form.innerHTML = panel
    video.controls = video.loop = false
    const el = s => editor.querySelector(s)
    const key = id => el('[data-do="' + id + '"]')
    const f = name => form.elements.namedItem(name)
    const presets=clip.presets??[]
    for (const preset of presets) f('preset').add(new Option(preset.label,preset.id))
    f('preset').parentElement.hidden=!presets.length
    const track = el('.cut-track')
    const error = form.querySelector('.error')
    const proof = form.querySelector('.cut-preview')
    const warning = form.querySelector('.cut-warning')
    const img = proof.querySelector('img'), hint = proof.querySelector('small')
    const output = form.querySelector('[data-do=export]')
    const bounds = form.querySelector('.cut-bounds')
    const mask = document.createElement('canvas')
    mask.className = 'cut-mask'
    area.append(mask)
    signal.addEventListener('abort', () => mask.remove())
    const current = () => frameAt(clip.times, video.currentTime + 1e-6)
    function failure(msg) {
      error.hidden = !msg
      error.textContent = msg || ''
    }

    for (const [id, title, max] of [['x','左',clip.width],['y','上',clip.height],['width','宽',clip.width],['height','高',clip.height]]) {
      const label = document.createElement('label')
      label.textContent = title
      const input = document.createElement('input')
      input.name = id
      input.type = 'number'
      input.required = true
      input.min = id.length === 1 ? 0 : 1
      input.max = max - Number(id.length === 1)
      input.value = id.length === 1 ? 0 : max
      label.append(input)
      bounds.append(label)
    }
    function crop() {
      if (f('crop').value === 'full') return
      if (f('crop').value === 'custom')
        return Object.fromEntries(['x','y','width','height'].map(id => [id, f(id).valueAsNumber]))
      const size = Math.min(clip.width, clip.height)
      return { x:Math.floor((clip.width-size)/2), y:Math.floor((clip.height-size)/2), width:size, height:size }
    }
    function drawCrop() {
      const box = crop()
      mask.hidden = !box
      if (!box) return
      const w = mask.width = video.clientWidth, h = mask.height = video.clientHeight
      const scale = Math.min(w / clip.width, h / clip.height)
      const x = (w - clip.width * scale) / 2 + box.x * scale
      const y = (h - clip.height * scale) / 2 + box.y * scale
      const ctx = mask.getContext('2d')
      ctx.fillStyle = '#0008'
      ctx.fillRect(0, 0, w, h)
      ctx.clearRect(x, y, box.width * scale, box.height * scale)
      ctx.strokeStyle = '#fff'
      ctx.strokeRect(x, y, box.width * scale, box.height * scale)
    }
    // 窗口缩放会改变可容纳的缩略图数量，布局稳定后再按新比例采样。
    const strip = el('.cut-track canvas')
    let drawnWidth
    function drawStrip() {
      stopThumbs?.()
      drawnWidth = strip.clientWidth
      stopThumbs = thumbnails(strip, video.currentSrc || video.src, clip)
    }
    observer = new ResizeObserver(() => {
      drawCrop()
      clearTimeout(thumbTimer)
      if (strip.clientWidth && strip.clientWidth !== drawnWidth) thumbTimer = setTimeout(drawStrip, 130)
    })
    observer.observe(video)
    observer.observe(track)
    function drawPieces() {
      const list = el('.cut-pieces')
      const multi = pieces.length > 1
      f('speed').closest('label').firstChild.textContent = multi ? '片段 ' + (active+1) + ' 速度' : '速度'
      key('join').hidden = !multi
      el('.cut-total').textContent = multi
        ? '合计 ' + pieces.reduce((sum,p) => sum + (endOf(p)-startOf(p))/p.speed, 0).toFixed(2) + ' 秒' : ''
      if (!multi) { list.replaceChildren(); return }
      while (list.childElementCount > pieces.length) list.lastElementChild.remove()
      pieces.forEach((part,i) => {
        if (!list.children[i]) {
          const item = document.createElement('span')
          const pick = document.createElement('button')
          const remove = document.createElement('button')
          pick.onclick = () => switchTo(i)
          remove.textContent = '×'
          remove.setAttribute('aria-label', '删除片段 ' + (i+1))
          remove.onclick = () => {
            pieces.splice(i,1)
            switchTo(i < active ? active-1 : Math.min(active,pieces.length-1), true)
          }
          item.append(pick,remove)
          list.append(item)
        }
        const pick = list.children[i].firstElementChild
        pick.setAttribute('aria-pressed', i === active)
        pick.title = sec(startOf(part)) + ' – ' + sec(endOf(part)) + ' 秒'
        pick.textContent = '片段 ' + (i+1) + ' · ' + part.speed + '×'
      })
    }
    function switchTo(i, edited = false) {
      video.pause()
      active = i
      const part = pieces[active]
      left = part.left
      right = part.right
      f('pace').value = part.speed
      f('speed').value = String(part.speed)
      seek(left)
      if (edited) changed()
      else { drawPieces(); updateTrack() }
    }
    key('add').onclick = () => {
      pieces.push({left: right < n ? right : 0, right:n, speed:1})
      switchTo(pieces.length-1, true)
    }
    function settings() {
      if (!form.checkValidity()) throw Error('请检查参数范围')
      if (f('speed').valueAsNumber <= 0 || (f('fps').value === 'custom' && f('rate').valueAsNumber <= 0))
        throw Error('速度和自定义帧率应大于零')
      const box = crop()
      if (box && (box.x + box.width > clip.width || box.y + box.height > clip.height))
        throw Error('裁切范围超出原片 ' + clip.width + ' × ' + clip.height)
      const value = (select, custom) => f(select).value === 'custom' ? f(custom).valueAsNumber : Number(f(select).value)
      const targetKB = f('targetKB').value ? f('targetKB').valueAsNumber : undefined
      if (targetKB <= 0) throw Error('目标体积应大于零')
      return {
        preset:f('preset').value||undefined,
        segments:pieces.map(p => ({ start:startOf(p), end:endOf(p), speed:p.speed })), targetKB,
        size:value('size','pixels'), fps:value('fps','rate'),
        loop:f('loop').value === 'custom' ? f('repeat').valueAsNumber - 1 : Number(f('loop').value),
        colors:f('colors').valueAsNumber, dither:f('dither').value, crop:box
      }
    }

    function show(result) {
      key('seam').disabled = key('join').disabled = proof.disabled = img.hidden = false
      img.src = result.url
      proof.querySelector('strong').textContent = result.width + ' × ' + result.height + ' · ' + sizeOf(result.bytes)
      hint.textContent = result.duration.toFixed(2) + ' 秒 · ' + result.frames + ' 帧'
      warning.hidden = result.targetMet !== false
      if (!warning.hidden) warning.textContent = '未达到目标体积，实际为 ' + sizeOf(result.bytes) + '，仍可导出'
    }
    img.onerror = () => {
      if (!signal.aborted && !img.hidden) {
        key('seam').disabled = key('join').disabled = proof.disabled = img.hidden = true
        hint.textContent = '预览文件无法读取'
      }
    }
    const canvas = preview.querySelector('canvas')
    const full = preview.querySelector('img'), status = preview.querySelector('p')
    function enlarge(title) {
      video.pause()
      preview.querySelector('strong').textContent = title
      status.hidden = canvas.hidden = true
      full.hidden = false
      full.src = img.src
      preview.showModal()
    }
    proof.onclick = () => enlarge('GIF 预览')
    key('join').onclick = () => enlarge('拼接预览')
    key('seam').onclick = async () => {
      video.pause()
      preview.querySelector('strong').textContent = '循环接头'
      full.hidden = canvas.hidden = true
      status.textContent = '正在读取首尾帧…'
      status.hidden = false
      preview.showModal()
      seam = new AbortController()
      const task = seam.signal
      try {
        await playSeam(img.src, canvas, task)
        if (!task.aborted) { status.hidden = true; canvas.hidden = false }
      } catch (e) { if (!task.aborted) status.textContent = e.message }
    }
    preview.onclose = () => seam?.abort()
    signal.addEventListener('abort', () => seam?.abort())
    // 同时最多跑一次预览。过期的返回不能替换用户刚刚调整的选区。
    async function render() {
      if (rendering) { waiting = true; return }
      const token = revision
      rendering = true
      try {
        const result = await api('preview', { name, options:settings() })
        if (!signal.aborted && token === revision) show(result)
      } catch (e) {
        if (token === revision) {
          hint.textContent = '预览不可用'
          failure(e.message)
        }
      } finally {
        rendering = false
        if (waiting && !signal.aborted) { waiting = false; render() }
      }
    }
    output.onclick = async () => {
      const token = ++revision
      clearTimeout(timer)
      waiting = false
      output.disabled = true
      output.textContent = '正在导出…'
      failure('')
      try {
        const result = await api('export', { name, options:settings() })
        if (signal.aborted) return
        if (token === revision) show(result)
        await refresh(result)
      } catch (e) {
        failure(e.message)
        if (proof.disabled) hint.textContent = '导出失败'
      } finally {
        output.disabled = false
        output.textContent = '导出 GIF'
      }
    }

    function changed() {
      const speed = f('speed').valueAsNumber
      const part = pieces[active]
      // 命令行导出的秒数可能落在两帧之间。只在移动对应边界后改用原片帧时间。
      if (part.left !== left) { part.left = left; delete part.start }
      if (part.right !== right) { part.right = right; delete part.end }
      if (speed > 0) part.speed = speed
      drawPieces()
      revision++
      waiting = false
      clearTimeout(timer)
      warning.hidden = key('seam').disabled = key('join').disabled = proof.disabled = img.hidden = true
      proof.querySelector('strong').textContent = 'GIF 预览'
      hint.textContent = '正在生成…'
      failure('')
      for (const [selector, input] of [['size','pixels'],['fps','rate'],['loop','repeat']])
        f(input).disabled = f(input).parentElement.hidden = f(selector).value !== 'custom'
      bounds.hidden = f('crop').value !== 'custom'
      for (const input of bounds.querySelectorAll('input')) input.disabled = bounds.hidden
      drawCrop()
      updateTrack()
      if (!pointer) timer = setTimeout(render, 480)
    }
    form.oninput = e => {
      if (e.target === f('preset')) {
        const selected=presets.find(item=>item.id===f('preset').value)
        f('dither').value=selected?.dither??f('dither').options[0].value
      }
      if (e.target === f('pace')) f('speed').value = f('pace').value
      if (e.target === f('speed')) f('pace').value = f('speed').value
      changed()
    }

    function paint() {
      el('.cut-clock').textContent = sec(clip.times[current()]) + ' / ' + sec(clip.duration) + ' 秒'
      el('.cut-playhead').style.left = 100 * video.currentTime / clip.duration + '%'
    }
    function updateTrack() {
      const end = endOf(pieces[active]), start = startOf(pieces[active])
      const speed = f('speed').valueAsNumber
      if (speed > 0) {
        try { video.playbackRate = speed }
        catch { video.playbackRate = 1; failure('此速度仅支持 GIF 预览，原片按正常速度播放') }
      }
      el('.cut-length').textContent = '选中 ' + (end-start).toFixed(2) + ' 秒 · ' + (right-left) + ' 帧'
      track.style.setProperty('--start', (100 * start / clip.duration) + '%')
      track.style.setProperty('--end', (100 * end / clip.duration) + '%')
      key('in').textContent = '起点 ' + sec(start)
      key('out').textContent = '终点 ' + sec(end)
      for (const [id, min, max, at] of [['start',0,right-1,left],['end',left+1,n,right]]) {
        const grip = el('[data-part="' + id + '"]')
        grip.setAttribute('aria-valuemin', min)
        grip.setAttribute('aria-valuemax', max)
        grip.setAttribute('aria-valuenow', at)
        grip.setAttribute('aria-valuetext', sec(id==='start'?start:end) + ' 秒')
      }
      paint()
    }
    function seek(index) {
      const i = clamp(index,0,n-1)
      video.currentTime = edges[i] + Math.min(0.0001, (edges[i+1]-edges[i])/2)
      paint()
    }
    function select(a,b,frame) {
      video.pause()
      left = a; right = b
      seek(frame)
      changed()
    }
    function toggle() {
      if (!video.paused) { video.pause(); return }
      if (current() < left || current() >= right || video.ended) seek(left)
      video.play().catch(e => { if (!signal.aborted && e.name !== 'AbortError') failure('无法播放原片。' + e.message) })
    }
    function progress() {
      if (video.paused || signal.aborted) return
      if (video.currentTime >= edges[right]) seek(left)
      paint()
      raf = requestAnimationFrame(progress)
    }
    function playback() {
      const paused = video.paused
      key('play').querySelector('path').setAttribute('d', paused ? 'M6 4l13 8-13 8z' : 'M7 5v14M17 5v14')
      key('play').setAttribute('aria-label', paused ? '播放选段' : '暂停')
      cancelAnimationFrame(raf)
      if (!paused) progress()
    }
    video.addEventListener('play', playback, {signal})
    video.addEventListener('pause', playback, {signal})
    video.addEventListener('ended', () => { seek(left); toggle() }, {signal})
    video.addEventListener('seeked', paint, {signal})
    video.addEventListener('click', toggle, {signal})
    key('play').onclick = toggle
    key('next').onclick = () => { video.pause(); seek(current()+1) }
    key('back').onclick = () => { video.pause(); seek(current()-1) }
    key('in').onclick = () => select(current(),Math.max(current()+1,right),current())
    key('out').onclick = () => select(Math.min(left,current()),current()+1,current())
    key('all').onclick = () => {
      delete pieces[active].start
      delete pieces[active].end
      select(0,n,0)
    }

    const indexOf = e => {
      const r = track.getBoundingClientRect()
      return frameAt(edges, (e.clientX - r.left) / r.width * clip.duration, true)
    }
    track.onpointerdown = e => {
      if (e.button !== 0 || pointer) return
      e.preventDefault()
      video.pause()
      track.setPointerCapture(e.pointerId)
      let part = e.target.dataset.part || 'seek'
      if (part === 'move' && left === 0 && right === n) part = 'seek'
      pointer = { id:e.pointerId, part, left, right, index:indexOf(e), edited:false }
      if (part === 'start' || part === 'end') e.target.focus({preventScroll:true})
      else { track.focus({preventScroll:true}); seek(pointer.index) }
    }
    track.onpointermove = e => {
      if (!pointer || e.pointerId !== pointer.id) return
      const i = indexOf(e)
      const p = pointer
      if (p.part === 'seek') return seek(i)
      const delta = i - p.index
      if (p.part === 'start') left = clamp(p.left+delta,0,right-1)
      if (p.part === 'end') right = clamp(p.right+delta,left+1,n)
      if (p.part === 'move') {
        const move = clamp(delta,-p.left,n-p.right)
        left = p.left+move
        right = p.right+move
      }
      if (left !== p.left || right !== p.right || p.edited) {
        p.edited = true
        seek(p.part === 'end' ? right-1 : p.part === 'start' ? left : i)
        changed()
      }
    }
    track.onlostpointercapture = e => {
      if (e.pointerId !== pointer?.id) return
      const edited = pointer.edited
      pointer = null
      if (edited) changed()
    }
    document.addEventListener('keydown', e => {
      if (e.altKey || e.metaKey || e.ctrlKey || e.isComposing || document.querySelector('dialog[open]')) return
      if (e.target.closest('input, select, textarea, summary, [contenteditable]')) return
      if (e.target.closest('a, button') && (e.key===' ' || !e.target.closest('.cut-transport, .cut-limits'))) return
      const id = {' ':'play', ArrowLeft:'back', ArrowRight:'next', i:'in', o:'out'}[e.key]
      if (!id || !area.isConnected) return
      e.preventDefault()
      const delta = id === 'back' ? -1 : id === 'next' ? 1 : 0
      if (delta && e.target.dataset.part === 'start') {
        const a = clamp(left+delta,0,right-1)
        select(a,right,a)
      } else if (delta && e.target.dataset.part === 'end') {
        const b = clamp(right+delta,left+1,n)
        select(left,b,b-1)
      } else if (!e.repeat || delta) key(id).click()
    }, {signal})
    drawStrip()
    changed()
    return ({index,options:cut,requestedSize}) => {
      if (!Array.isArray(cut.segments) || !cut.segments.length) throw Error('此导出缺少剪辑片段')
      const next = cut.segments.map((segment,i)=>{
        const {start,end,speed=1}=segment||{}
        const left=edges.findIndex(t=>t>=start), right=edges.findIndex(t=>t>=end)
        if (![start,end,speed].every(Number.isFinite) || start<0 || speed<=0 || left<0 || right<=left)
          throw Error('导出 '+index+' 的第 '+(i+1)+' 段与当前原片不符')
        return {left,right,start,end,speed}
      })
      const choose = (name,input,value) => {
        const preset = Array.from(f(name).options).some(option=>option.value===String(value))
        f(name).value = preset ? String(value) : 'custom'
        if (!preset) f(input).value = name==='loop' ? value+1 : value
      }
      form.reset()
      f('preset').value = presets.some(p=>p.id===cut.preset) ? cut.preset : ''
      choose('size','pixels',requestedSize??cut.size)
      choose('fps','rate',cut.fps)
      choose('loop','repeat',cut.loop)
      f('colors').value = cut.colors
      f('dither').value = cut.dither
      f('targetKB').value = cut.targetKB??''
      if (cut.crop) {
        f('crop').value = 'custom'
        for (const id of ['x','y','width','height']) f(id).value = cut.crop[id]
      }
      form.querySelector('details').open = !!cut.crop || !!cut.targetKB || cut.colors!==256 || cut.dither!=='sierra2_4a'
      form.querySelector('.cut-origin').textContent = '来自导出 '+index
      pieces = next
      switchTo(0,true)
      area.scrollIntoView({block:'start'})
    }
  }
  function cleanup() {
    revision++
    abort.abort()
    stopThumbs?.()
    observer?.disconnect()
    clearTimeout(thumbTimer)
    clearTimeout(timer)
    cancelAnimationFrame(raf)
    video.pause()
    Object.assign(video, saved)
    preview.remove()
    form.remove()
    editor.remove()
  }
  cleanup.load = async record => {
    const restore=await ready
    if (!signal.aborted) restore?.(record)
  }
  return cleanup
}
