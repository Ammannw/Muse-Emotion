import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempDisposableSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { serve } from '../server/http.mjs'

test('本地真实 HTTP 从表单到回片，重连不重复提交，刷新不泄露回执，分段请求可用', async t => {
  const dir = mkdtempDisposableSync(join(tmpdir(), 'muse-http-'))
  let sends = 0, opens = 0, connected = false, closed = false, checking = 0
  const video = Buffer.from('0000ftypmock-file')
  const events = []
  const driver = {
    accounts: () => [{ alias: '小猫', id: 'should-not-be-public' }],
    async quota(){return {planType:'FREE',usedPercent:1}},
    async warm() { assert.equal(connected, false); opens++; connected = true },
    async drop() { connected = false },
    async close() { closed = true },
    async ping() { assert.ok(connected) },
    fleet: {
      uploads: { async saveBuffer(name, mime, b) {
        assert.equal(name, '猫.png')
        assert.equal(mime, 'image/png')
        assert.equal(b.toString(), 'fixture')
        return { id: 'image' }
      } },
      protocol: { ensureGroupSession: async () => 'private-session' },
      protocolSessions: async () => ({ sessions: [] }),
      async protocolChatHistory(id, sessionId) {
        if (sends && !checking++) throw Object.assign(Error('private-error'), { code: 'NETWORK_ERROR' })
        return { sessionId, events, maxSeq: events.length }
      },
      async sendProtocolChat(id, input) {
        assert.deepEqual(input.attachmentIds, ['image'])
        assert.equal(id, 'should-not-be-public')
        sends++
        events.push({ role: 'user', seq: 1, text: input.text, files: [{ name: '猫.png', byteLen: 7 }] },
          { role: 'assistant', seq: 2, files: [{ mime: 'video/mp4', name: 'result.mp4', path: 'file' }] })
        return { sent: true }
      },
      async protocolMedia() { return { buffer: video } }
    }
  }
  const app = await serve({ root: dir.path, open: async () => driver, timing: { poll: 25, retry: 10 } })
  t.after(async () => { await app.close(); dir.remove(); assert.ok(closed) })
  const get = path => fetch(app.url + path)
  const send = (body, extra) => fetch(app.url + '/api/jobs', { method: 'POST', headers: { 'X-Muse-Video': '1', ...extra }, body })
  const form = new FormData()
  form.set('title', '猫')
  form.set('prompt', 'private-prompt')
  form.append('files', new Blob(['fixture'], { type: 'image/png' }), '猫.png')
  assert.equal((await send(form, { origin: 'https://example.org' })).status, 403)
  form.set('name', '../oops')
  assert.equal((await send(form)).status, 409)
  assert.equal(readdirSync(dir.path).length, 0)
  form.set('name', 'demo')
  const first = await send(form)
  assert.equal(first.status, 202, await first.text())
  assert.equal((await send(form)).status, 409)
  let state
  for (let n = 0; n < 100; n++) {
    await delay(20)
    state = await (await get('/api/state')).json()
    assert.doesNotMatch(JSON.stringify(state), /should-not-be-public|private-|MV-/)
    if (!state.active) break
  }
  assert.equal(state.jobs[0].status, 'downloaded')
  assert.equal(sends, 1)
  assert.equal(opens, 2)
  assert.equal((await send(form)).status, 409)
  assert.deepEqual(readFileSync(join(dir.path, 'demo', 'original.mp4')), video)
  const sub = await fetch(app.url + '/api/video/demo', { headers: { Range: 'bytes=4-7' } })
  assert.equal(sub.status, 206)
  assert.equal(await sub.text(), 'ftyp')
  assert.equal((await get('/api/video/demo%2F..')).status, 409)
  assert.equal((await get('/api/video/demo/receipt.json')).status, 409)
})
