// Injected only into the native window. Leave file drops and normal web links alone.
(() => {
  if (window !== window.top || !window.chrome?.webview) return
  let pending
  const source = e => e.target.closest?.('[data-muse-gif]')
  document.addEventListener('pointerdown', e => {
    const el = source(e)
    pending = e.button === 0 && el ? { el, x: e.clientX, y: e.clientY } : null
  }, true)
  function begin(e) {
    if (!pending) return
    const path = pending.el.dataset.museGif
    pending = null
    e.preventDefault()
    window.chrome.webview.postMessage({ action: 'drag', path })
  }
  document.addEventListener('pointermove', e => {
    if (!pending || !(e.buttons & 1)) return
    if (Math.hypot(e.clientX - pending.x, e.clientY - pending.y) > 5) begin(e)
  }, true)
  document.addEventListener('dragstart', e => {
    if (source(e)) { e.preventDefault(); begin(e) }
  }, true)
  for (const type of ['pointercancel', 'pointerup']) document.addEventListener(type, () => { pending = null }, true)
})()
