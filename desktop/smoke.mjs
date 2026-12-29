// Run inside the offscreen WebView2 after the real backend and app have loaded.
(() => {
  const $ = selector => document.querySelector(selector)
  const visible = selector => !!$(selector)?.getClientRects().length
  if ($('#connection span').innerText !== '本地模式' || !$('#create-send').disabled) return false
  $('#tasks').click()
  if (!visible('#import') || visible('#create-prompt')) return false
  $('#people').click()
  if (!visible('#accountbar') || !$('#empty').innerText.includes('添加账号')) return false
  $('#settings').click()
  if(!visible('#prompt-settings'))return false
  $('[data-setting=about]').click()
  if(!visible('.app-info')||!$('#app-version').textContent)return false
  $('#home').click()
  return visible('#create-prompt') && !visible('#problem')
})()
