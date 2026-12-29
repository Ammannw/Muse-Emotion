import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempDisposableSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { QuotaBook } from '../server/quota/index.mjs'
import { Dispatch } from '../server/connection/policy.mjs'
import { extraLines } from '../web/accounts/cards.js'

const ids = list => list.map(a => a.id)
const accounts = (...names) => names.map(id => ({ id, alias: id.toUpperCase() }))
const sample = (planType, usedPercent, fields) => () => ({ planType, usedPercent, ...fields })

test('优先展示官方额外额度说明，缺失时按本账号余额和总量计算，保留原值', async () => {
  const book = new QuotaBook()
  const raw = {extraBalance: 40_000_000, extraTotal: 40_000_000}
  await book.refresh('a', sample('FREE', 25, {...raw, extraLabel: '0% used (1B tokens left)'}))
  assert.deepEqual(extraLines(book.get('a')), [['额外额度','已使用 0% · 剩余 10 亿词元']])
  await book.refresh('a', sample('FREE', 25, {...raw, extraLabel: '12.5% used (875M tokens left)'}))
  assert.deepEqual(extraLines(book.get('a')), [['额外额度','已使用 12.5% · 剩余 8.75 亿词元']])
  await book.refresh('a', sample('FREE', 25, {...raw, extraLabel: '  可用 10 亿  '}))
  assert.deepEqual(extraLines(book.get('a')), [['额外额度', '可用 10 亿']])
  await book.refresh('a', sample('FREE', 25, raw))
  assert.deepEqual(extraLines(book.get('a')), [['额外额度', '已使用 0%'], ['接口原值', '剩余 4000万 / 总量 4000万']])
  await book.refresh('b', sample('FREE', 25, {...raw, extraTotal:1_000_000_000}))
  assert.deepEqual(extraLines(book.get('b')), [['额外额度','已使用 96%'],['接口原值','剩余 4000万 / 总量 10亿']])
  await book.refresh('c', sample('FREE', null, {extraBalance:0}))
  assert.deepEqual(extraLines(book.get('c')), [['额外额度', '剩余 0 / 总量未知（接口原值）']])
  await book.refresh('d', sample(null, null, {extraLabel:'暂不可用'}))
  assert.deepEqual(extraLines(book.get('d')), [['额外额度','暂不可用']])
})

test('基础、额外、免费和未知严格分开，百分比未取整前参加排序', async () => {
  const book = new QuotaBook()
  const group = accounts('paid','extra','empty','anon','free','hi','unknown')
  await book.refresh('paid', sample('PAID', 0))
  await book.refresh('extra', sample('FREE', 100, { extraBalance: 3, extraTotal: 5 }))
  await book.refresh('empty', sample('FREE', 100, { extraBalance: 0 }))
  await book.refresh('free', sample('FREE', 99.8))
  await book.refresh('hi', sample('FREE', 0))
  await book.refresh('anon', sample(null, null))
  assert.equal(book.get('unknown'), null)
  assert.equal(book.get('anon').remainingPercent, null)
  assert.equal(book.get('extra').extraUsedPercent, 40)
  assert.equal(book.get('hi').remainingPercent, 100)
  assert.equal(book.get('free').remainingPercent > 0, true)
  assert.equal(book.depleted('empty'), true)
  assert.equal(book.depleted('extra'), false)
  assert.equal(book.depleted('anon'), false)
  assert.deepEqual(ids(book.order(group)), ['hi','free','anon','unknown','paid','extra','empty'])
  assert.deepEqual(ids(book.order(group, 'sequence')), ['free','hi','anon','unknown','paid','extra','empty'])
  assert.equal(group[0].id, 'paid')
})

test('同档轮流使用，顺序模式保留列表次序，仅读缓存不触发网络', async () => {
  const temp = mkdtempDisposableSync(join(tmpdir(),'muse-quota-'))
  try {
    const book = new QuotaBook(temp.path)
    let queries = 0
    const read = async () => {
      queries++
      return { planType:'FREE', usedPercent:30, extraBalance:1, extraTotal:2, unrelated:'do-not-keep' }
    }
    const group = accounts('first','second','third')
    for (const {id} of group) await book.refresh(id, read)
    book.used('first')
    await book.refresh('first', read)
    book.used('second')
    assert.deepEqual(ids(book.order(group)), ['third','first','second'])
    assert.deepEqual(ids(book.order(group, 'sequence')), ['first','second','third'])
    const restart = new QuotaBook(temp.path)
    assert.deepEqual(ids(restart.order(group)), ['third','first','second'])
    assert.equal(queries, 4)
    assert.equal(restart.get('first').remainingPercent, 70)
    await restart.refresh('first', () => { throw Error('do-not-keep') })
    const saved = restart.get('first')
    assert.equal(saved.remainingPercent, 70)
    assert.equal(saved.stale, true)
    assert.ok(saved.error)
    assert.equal(restart.rank('first'), 1)
    for (const name of readdirSync(temp.path))
      assert.doesNotMatch(readFileSync(join(temp.path,name),'utf8'), /do-not-keep|first|second|third/)
    restart.forget('first')
    assert.equal(new QuotaBook(temp.path).get('first'), null)
  } finally { temp.remove() }
})

test('实查时已过的重置点不能补满；无限套餐与未知有别', async () => {
  const book = new QuotaBook()
  await book.refresh('old',sample('FREE',100,{extraBalance:0,resetAt:1710000000}))
  await book.refresh('vip',sample('PAID',null,{unlimited:true}))
  await book.refresh('new',sample('PARTNER',50))
  assert.equal(book.get('old').stale,true)
  assert.equal(book.get('old').remainingPercent,0)
  assert.equal(book.depleted('old'),false)
  assert.equal(book.get('vip').unlimited,true)
  assert.equal(book.get('vip').remainingPercent,null)
  assert.equal(book.rank('vip'),2)
  assert.equal(book.get('new').planType,'PARTNER')
  await book.refresh('bad',() => ({usedPercent:'unknown'}))
  assert.equal(book.get('bad').remainingPercent,null)
  assert.ok(book.get('bad').error)
})

test('实查后的重置时刻仅投影订阅余量，重启、排序和重复查看不改快照也不查网',async t=>{
  const now=Date.UTC(2030,0,1)
  t.mock.timers.enable({apis:['Date'],now})
  using temp=mkdtempDisposableSync(join(tmpdir(),'muse-reset-'))
  const book=new QuotaBook(temp.path)
  let reads=0
  const raw=await book.refresh('expired',()=>{
    reads++
    return {planType:'FREE',usedPercent:100,extraBalance:0,extraTotal:50,resetAt:(now+1000)/1000}
  })
  assert.equal(raw.checkedAt,new Date(now).toISOString())
  assert.equal(raw.resetAt,new Date(now+1000).toISOString())
  await book.refresh('other',sample('FREE',1))
  const path=join(temp.path,'quota.json'),original=readFileSync(path,'utf8')
  const group=accounts('other','expired')
  t.mock.timers.tick(999)
  assert.equal(book.depleted('expired'),true)
  assert.deepEqual(ids(book.order(group)),['other','expired'])
  t.mock.timers.tick(1)
  const reset=book.get('expired')
  assert.deepEqual(reset,{...raw,estimatedReset:true,remainingPercent:100,usedPercent:0,stale:false})
  const again=new QuotaBook(temp.path)
  assert.deepEqual(again.get('expired'),reset)
  assert.equal(again.depleted('expired'),false)
  assert.deepEqual(ids(again.order(group)),['expired','other'])
  assert.deepEqual(ids(again.order(group,'sequence')),['other','expired'])
  assert.equal(reads,1)
  assert.equal(readFileSync(path,'utf8'),original)
  const failed=await again.refresh('expired',()=>{throw Object.assign(Error('fail'),{code:'TIMEOUT'})})
  assert.deepEqual(failed,{...raw,error:'额度查询超时',stale:true})
  assert.equal(again.rank('expired'),1)
  assert.deepEqual(new QuotaBook(temp.path).get('expired'),failed)
})

test('仅有有效未来重置时刻且未满的已知订阅可预估，保留额外额度和查询失败',async t=>{
  const now=Date.UTC(2030,0,1)
  t.mock.timers.enable({apis:['Date'],now})
  const book=new QuotaBook()
  const resetAt=now+1000
  const partial=await book.refresh('partial',sample('PAID',25,{resetAt,extraBalance:3,extraTotal:10,extraLabel:'备用余额'}))
  await book.refresh('full',sample('FREE',0,{resetAt}))
  await book.refresh('unknown',sample('FREE',null,{resetAt}))
  await book.refresh('unlimited',sample('PAID',null,{resetAt,unlimited:true}))
  await book.refresh('missing',sample('FREE',95))
  await book.refresh('invalid',sample('FREE',95,{resetAt:'invalid'}))
  await book.refresh('equal',sample('FREE',95,{resetAt:now}))
  await book.refresh('error',sample('FREE',95,{resetAt}))
  await book.refresh('error',()=>{throw Object.assign(Error('fail'),{code:'AUTH_EXPIRED'})})
  t.mock.timers.tick(1001)
  assert.deepEqual(book.get('partial'),{...partial,estimatedReset:true,remainingPercent:100,usedPercent:0,stale:false})
  for(const [id,left] of Object.entries({full:100,unknown:null,unlimited:null,missing:5,invalid:5,equal:5,error:5})){
    assert.equal(book.get(id).estimatedReset,false,id)
    assert.equal(book.get(id).remainingPercent,left,id)
  }
  assert.equal(book.get('error').error,'登录已失效')
})

test('发送前按预估选择首个账号，实查后重新排序，不使用已耗尽的候选',async t=>{
  const now=Date.UTC(2030,0,1)
  t.mock.timers.enable({apis:['Date'],now})
  using temp=mkdtempDisposableSync(join(tmpdir(),'muse-reset-dispatch-'))
  const book=new QuotaBook()
  await book.refresh('a',sample('FREE',100,{extraBalance:0,resetAt:now+1000}))
  await book.refresh('b',sample('FREE',25))
  const reads=[]
  const dispatch=new Dispatch({
    accounts:()=>accounts('b','a'),
    quota:id=>{
      reads.push(id)
      return {planType:'FREE',usedPercent:id==='a'?100:25,extraBalance:0,resetAt:now+5000}
    }
  },join(temp.path,'runs'),book)
  t.mock.timers.tick(1000)
  assert.equal(dispatch.describe().find(a=>a.alias==='A').quota.estimatedReset,true)
  assert.deepEqual(reads,[])
  const picked=await dispatch.select({using:true},async()=>{},()=>false)
  assert.deepEqual(reads,['a','b'])
  assert.equal(picked.id,'b')
  assert.equal(book.get('a').estimatedReset,false)
  assert.equal(book.get('a').remainingPercent,0)
  assert.equal(book.get('a').checkedAt,new Date(now+1000).toISOString())
})

test('已用完基础但额外未知时不宣称全耗尽；额外只在基础之后比较', async () => {
  const book = new QuotaBook()
  await book.refresh('maybe',sample('FREE',100))
  await book.refresh('few',sample('FREE',100,{extraBalance:1}))
  await book.refresh('more',sample('PAID',100,{extraBalance:10}))
  await book.refresh('base',sample('PAID',99))
  assert.equal(book.depleted('maybe'),false)
  assert.deepEqual(ids(book.order(accounts('few','more','base','maybe'))),['base','more','few','maybe'])
  assert.equal(book.get('few').extraUsedPercent,null)
})

test('缓存文件损坏时明确报错，保留原始记录', async () => {
  const temp=mkdtempDisposableSync(join(tmpdir(),'muse-quota-'))
  try {
    await new QuotaBook(temp.path).refresh('abc',sample('FREE',15))
    const file=join(temp.path,readdirSync(temp.path)[0])
    writeFileSync(file,'{')
    assert.throws(()=>new QuotaBook(temp.path), /额度缓存/)
    assert.equal(readFileSync(file,'utf8'),'{')
  } finally { temp.remove() }
})

test('内置 Python 桥使用同源官方只读订阅查询，隔离响应，使用前后各一次', () => {
  const script = String.raw`
from types import SimpleNamespace
import json
import quota_read as quota

gets, posts = [], []
def get(url, **kwargs):
    gets.append(url)
    assert kwargs['allow_redirects'] is False
    if url == 'https://muse.ai/':
        return SimpleNamespace(status_code=200, text='<script src="https://other.example/_next/static/a.js"></script><script src="/_next/static/b.js"></script><p>createServerReference("abcdef",x,"fetchSubscriptionAction")</p>')
    assert url == 'https://muse.ai/_next/static/b.js'
    assert 'Cookie' not in kwargs['headers']
    return SimpleNamespace(status_code=200,text='(0,n.createServerReference)("'+('a'*42)+'",x,void 0,y,"modifyAccountAction");(0,n.createServerReference)("'+('b'*42)+'",x,void 0,y,"fetchSubscriptionAction")')
def post(url, **kwargs):
    posts.append(url)
    assert kwargs['allow_redirects'] is False
    assert url=='https://muse.ai/'
    assert kwargs['headers']['Next-Action']=='b'*42
    assert len(json.loads(kwargs['data']))==1
    sub={'tier':{'is_paid':False},'usage':{'percent_used':70,'resets_at':1912345678},'topup_total':100,'topup_balance':20,'private':'do-not-keep'}
    return SimpleNamespace(status_code=200, text='0:{"a":"$@1"}\n1:'+json.dumps({'result':{'subscription':sub}}))
fake=SimpleNamespace(rq=SimpleNamespace(get=get,post=post),_hatch_headers=lambda _:{'Cookie':'test-only'})
for _ in range(2):
    out=quota.read_quota({'cookies':'test-only'},fake)
    assert out['planType']=='FREE' and out['usedPercent']==70 and out['resetAt']==1912345678
    assert out['extraTotal']==100 and out['extraBalance']==20 and 'do-not-keep' not in str(out)
assert len(gets)==2 and len(posts)==2
def expired(url, **kwargs):
    posts.append(url)
    return SimpleNamespace(status_code=404, text='provider-private-message')
fake.rq.post=expired
try:
    quota.read_quota({'cookies':'test-only'},fake)
    raise AssertionError("failed subscription read accepted")
except ValueError as exc:
    assert 'provider-private-message' not in str(exc)
assert len(gets)==2 and len(posts)==3
assert quota.parse_subscription('{"subscription":{"usage":{"quotaStatus":"DEPLETED"}}}')['usedPercent']==100
assert quota.parse_subscription('{"subscription":{"usage":{"state":"UNLIMITED","percentUsed":20}}}')['unlimited']
assert quota.parse_subscription('{"subscription":{"usage":{"state":"UNKNOWN"}}}')['usedPercent'] is None
for key in ('topupRowValueLabel', 'topup_row_value_label'):
    assert quota.parse_subscription(json.dumps({'subscription':{key:'  100% available  '}}))['extraLabel']=='100% available'
    assert quota.parse_subscription(json.dumps({'subscription':{key:{"private":"bad"}}}))['extraLabel'] is None
try:
    quota.parse_subscription('{"success":false,"subscription":{"usage":{"percentUsed":70}}}')
    raise AssertionError("failed subscription read accepted")
except ValueError as exc:
    assert 'percentUsed' not in str(exc)
`
  execFileSync(join('runtime','python','python.exe'),['-B','-c',script],{windowsHide:true})
})

test('官网更新时跳过旧分包，首次命中后只访问当前的只读脚本，不接受缓存中的任意网址', () => {
  const script = String.raw`
import quota_read as quota
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from pathlib import Path

paths=[]
def get(url, **kwargs):
    assert url.startswith('https://muse.ai/')
    path=url.removeprefix('https://muse.ai')
    paths.append(path)
    if path=='/':
        data='<script src="'+source+'"></script><script src="/_next/static/example.js"></script>'
    elif path==source:
        data='(0,x.createServerReference)("'+('c'*42)+'",x,void 0,y,"fetchSubscriptionAction")'
    elif path=='/_next/static/example.js':
        data='(0,x.createServerReference)("'+('d'*42)+'",x,void 0,y,"updateSubscriptionAction")'
    else:
        raise AssertionError('unexpected request')
    return SimpleNamespace(status_code=200,text=data)
def post(url,**kwargs):
    assert kwargs['headers']['Next-Action']=='c'*42
    return SimpleNamespace(status_code=200,text='{"subscription":{"subscription_type":"FREE","usage":{"percentUsed":0}}}')
gateway=SimpleNamespace(rq=SimpleNamespace(get=get,post=post), _hatch_headers=lambda _: {})
with TemporaryDirectory() as root:
    params={'cookies':'test-only','cacheDir':root}
    source=quota._BUNDLED_SCRIPT
    quota.read_quota(params,gateway)
    assert paths==['/',source]
    source='/_next/static/immutable/chunks/updated.js'
    for cached in [quota._BUNDLED_SCRIPT, 'https://elsewhere.invalid/unknown.js']:
        path=Path(root,'quota-script.txt')
        path.write_text(cached,encoding='utf-8')
        paths.clear()
        quota._action_id=None
        quota.read_quota(params,gateway)
        assert source in paths and path.read_text(encoding='ascii')==source
        paths.clear()
        quota._action_id=None
        quota.read_quota(params,gateway)
        assert paths==['/',source]
`
  execFileSync(join('runtime','python','python.exe'),['-B','-c',script],{windowsHide:true})
})

test('官网明确限流时停止当前查询，重启后按该账号的重试时间恢复，不影响其他账号', async t=>{
  const now=Date.UTC(2030,0,1)
  t.mock.timers.enable({apis:['Date'],now})
  using tmp=mkdtempDisposableSync(join(tmpdir(),'quota-limit-'))
  const book=new QuotaBook(tmp.path)
  const old=await book.refresh('a',sample('FREE',26))
  const limited=await book.refresh('a',()=>({limited:true,retryAfter:60}))
  assert.equal(limited.checkedAt,old.checkedAt)
  assert.equal(limited.remainingPercent,74)
  assert.match(limited.error,/频繁/)
  let calls=0
  const read=()=>{calls++;return {planType:'FREE',usedPercent:72}}
  const again=new QuotaBook(tmp.path)
  t.mock.timers.tick(59999)
  assert.equal((await again.refresh('a',read)).stale,true)
  assert.equal(calls,0)
  await again.refresh('b',read)
  assert.equal(calls,1)
  t.mock.timers.tick(1)
  assert.equal((await again.refresh('a',read)).remainingPercent,28)
  assert.equal(calls,2)
})

test('首页、静态脚本、订阅操作被拒绝或限流时不继续探测其他分包',()=>{
  const script=String.raw`
from types import SimpleNamespace
import quota_read as q
for response in [403,429]:
    for scenario in ['home','script','post']:
        calls=[]
        def block():
            return SimpleNamespace(status_code=response,headers={'Retry-After':'17'},text='private-response')
        def get(url,**kwargs):
            calls.append(url)
            if scenario=='home' or len(calls)>1:
                return block()
            return SimpleNamespace(status_code=200,text='<script src="'+q._BUNDLED_SCRIPT+'"></script><script src="/_next/static/a.js"></script>')
        def post(url,**kwargs):
            assert scenario=='post'
            calls.append(url)
            return block()
        q._action_id='cached' if scenario=='post' else None
        gateway=SimpleNamespace(rq=SimpleNamespace(get=get,post=post),_hatch_headers=lambda _: {})
        try:
            result=q.read_quota({'cookies':'test-only'},gateway)
            assert response==429 and result=={'limited':True,'retryAfter':17}
        except ValueError as e:
            assert response==403 and 'private' not in str(e)
        assert len(calls)==(2 if scenario=='script' else 1)
`
  execFileSync(join('runtime','python','python.exe'),['-B','-c',script],{windowsHide:true})
})
