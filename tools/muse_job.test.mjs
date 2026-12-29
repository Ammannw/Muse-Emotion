import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inspect, matchTurn, startVideoSession, proxyEndpoint } from './muse_job.mjs'

const ref = { name: 'motion.mp4', path: 'incoming.mp4', mime: 'video/mp4', byteLen: 73 }
const mp4 = { name: 'sleep.mp4', path: 'sleep.mp4', mime: 'video/mp4' }
const state = { marker: 'MV-own', baseline: 4, inputs: [{ name: ref.name, size: 73 }] }
const request = { role: 'user', seq: 7, text: 'MV-own 请制作', files: [ref] }
const reply = { role: 'assistant', seq: 10, files: [mp4] }

test('只有显式要求代理解析域名时才改变 SOCKS 的解析方式', () => {
  const endpoint = 'socks5://127.0.0.1:7902'
  assert.equal(proxyEndpoint(endpoint, false), endpoint)
  assert.equal(proxyEndpoint(endpoint, true), 'socks5h://127.0.0.1:7902')
  assert.equal(proxyEndpoint('http://localhost:7897', true), 'http://localhost:7897')
  assert.equal(proxyEndpoint('', true), '')
})

test('收件未确认、已收件、只有最终文字均不算拿到视频', async () => {
  const events = []
  const fleet = { protocolChatHistory: async () => ({ sessionId: 'test', events }) }
  const check = () => inspect(fleet, 'acct', { ...state, sessionId: 'test' }, '.')
  assert.equal(await check(), 'unconfirmed')
  events.push(request)
  assert.equal(await check(), 'received')
  events.push({ ...reply, files: [], isFinalReply: true, text: '生成中' })
  assert.equal(await check(), 'no_video')
})

test('每个新作品只使用新建的空会话，主会话和旧旁聊均不复用', async () => {
  let sid = 'new'
  let events = []
  const driver = {
    protocolSessions: async () => ({ sessions: [{ sessionId: 'primary', isPrimary: true }, { sessionId: 'side' }] }),
    protocol: { ensureGroupSession: async () => sid },
    protocolChatHistory: async (_, id) => ({ sessionId: id, events, maxSeq: 0 }),
  }
  assert.deepEqual(await startVideoSession(driver, 'acct', 'test'), { sessionId: 'new', baseline: 0 })
  for (sid of ['primary', 'side', '']) await assert.rejects(startVideoSession(driver, 'acct', 'test'), /新会话/)
  sid = 'new'
  events = [request]
  await assert.rejects(startVideoSession(driver, 'acct', 'test'), /已有消息/)
})

test('发送标志、旧视频、上一轮同名消息均不代表本次收件', () => {
  assert.equal(matchTurn([{ ...request, seq: 3 }, { ...reply, seq: 4 }], state), null)
})
test('只有回片在本次请求范围内才命中，重复引用同一个输出只取一次', () => {
  const turn = matchTurn([request, reply, { ...reply, seq: 11 }], state)
  assert.equal(turn.file, mp4)
  const next = { ...request, seq: 9, text: '下一条' }
  assert.equal(matchTurn([request, next, reply], state).file, undefined)
  assert.equal(matchTurn([request, { ...reply, isProactivePush: true }], state).file, undefined)
})
test('拒绝缺附件、原片回声、多个候选和重复收件', () => {
  assert.throws(() => matchTurn([{ ...request, files: [] }], state), /附件/)
  assert.throws(() => matchTurn([request, { ...reply, files: [ref] }], state), /母版/)
  assert.throws(() => matchTurn([request, { ...reply, files: [mp4, { ...mp4, path: 'b.mp4' }] }], state), /多个/)
  assert.throws(() => matchTurn([request, { ...request, seq: 8 }], state), /多次/)
})
