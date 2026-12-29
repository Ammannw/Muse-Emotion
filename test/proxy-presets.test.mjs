import test from 'node:test'
import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import {mkdtempDisposableSync, readFileSync, readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

test('命名出口只在应用时写入默认或单号，改删不影响旧地址，认证信息只进本机加密库',async()=>{
  using tmp=mkdtempDisposableSync(join(tmpdir(),'muse-proxies-'))
  process.env.MUSE_VIDEO_ACCOUNTS=join(tmp.path,'accounts')
  process.env.MUSE_VAULT_BACKEND='env'
  process.env.MUSE_VAULT_KEY=randomBytes(32).toString('hex')
  const {openStudio,openWorkbench}=await import('../server/studio.mjs')
  const credentials=randomBytes(20).toString('hex')
  const address='http://u:'+credentials+'@edge.invalid:8000'
  const other='socks5://edge.invalid:8000'
  // 此例核对用户显式选本机解析时浏览器和网关的原始地址一致性。
  // 默认代理解析及显式本机解析另见 studio.test.mjs 中的冷启动验证。
  process.env.MUSE_VIDEO_PROXY_DNS='0'
  let loginUrl,verifiedUrl
  async function open() {
    const studio=await openStudio()
    assert.equal(studio.dir,process.env.MUSE_VIDEO_ACCOUNTS)
    studio.privateLogin=(url,signal,verify)=>{
      loginUrl=url
      return verify('hatch_sess='+randomBytes(20).toString('hex'),undefined,signal)
    }
    studio.fleet.protocol.bridge.createPool=()=>({
      async call(url,method,{accountId}){
        assert.equal(method,'account.verify')
        verifiedUrl=url
        return {ok:true,remoteIdentity:accountId,vmId:'offline'}
      },
      async closeAll(){}
    })
    return studio
  }
  const driver=await openWorkbench(undefined,open)
  const state=()=>driver.defaultProxy()
  const manage=async input=>{
    const reply=await driver.manage(input)
    assert.ok(!JSON.stringify([reply,state(),driver.accountInfo()]).includes(credentials))
    return reply
  }
  try {
    assert.deepEqual(state().presets,[])
    await manage({action:'saveProxyPreset',name:'东区',url:address})
    await manage({action:'saveProxyPreset',name:'西区',url:other})
    assert.equal(state().mode,'direct')
    const [east,west]=state().presets
    assert.equal(east.display,'http://***@edge.invalid:8000')
    assert.equal(west.display,other)
    await assert.rejects(manage({action:'saveProxyPreset',name:' 东区 ',url:other}),/名称已存在/)
    await assert.rejects(manage({action:'saveProxyPreset',name:'同址',url:address+'/'}),/已保存为「东区」/)
    await assert.rejects(manage({action:'saveProxyPreset',name:address,url:other}),e=>
      /地址栏/.test(e.message)&&!e.message.includes(credentials))
    await assert.rejects(manage({action:'saveProxyPreset',name:'坏地址',url:'bad://'+credentials}),e=>
      /代理地址/.test(e.message)&&!e.message.includes(credentials))
    const active='preset:'+east.id
    await manage({action:'defaultProxy',mode:active})
    assert.equal(state().presetId,east.id)
    await manage({action:'add',alias:'跟随',mode:'inherit'})
    assert.ok(loginUrl===address&&verifiedUrl===address)
    await manage({action:'add',alias:'单号',mode:'preset:'+west.id})
    assert.ok(loginUrl===other&&verifiedUrl===other)
    assert.equal(driver.accountInfo()[1].proxyName,'西区')
    await manage({action:'proxy',alias:'单号',mode:active})
    await manage({action:'saveProxyPreset',presetId:east.id,name:'东区 A'})
    assert.equal(driver.accountInfo()[1].proxyName,'东区 A')
    await manage({action:'saveProxyPreset',presetId:east.id,name:'东区 A',url:address.replace(credentials,'new')})
    assert.equal(state().presetId,undefined)
    assert.equal(driver.accountInfo()[1].proxyName,undefined)
    await manage({action:'login',alias:'单号'})
    assert.ok(loginUrl===address&&verifiedUrl===address)
    await manage({action:'defaultProxy',mode:'preset:'+west.id})
    await manage({action:'removeProxyPreset',presetId:west.id})
    await assert.rejects(manage({action:'proxy',alias:'单号',mode:'preset:'+west.id}),/出口已不存在/)
    await manage({action:'login',alias:'跟随'})
    assert.ok(loginUrl===other&&verifiedUrl===other)
    await manage({action:'login',alias:'单号'})
    assert.ok(loginUrl===address&&verifiedUrl===address)
    await manage({action:'login',alias:'单号',mode:active})
    assert.ok(loginUrl===address.replace(credentials,'new')&&verifiedUrl===loginUrl)
    assert.equal(driver.accountInfo()[1].proxyName,'东区 A')
    for (const file of readdirSync(tmp.path,{recursive:true,withFileTypes:true})) {
      if (file.isFile()) assert.ok(!readFileSync(join(file.parentPath,file.name)).includes(credentials))
    }
    const studio=await open()
    try { await studio.fleet.prefs.vault.set('workbench-proxy-presets','{') }
    finally { await studio.close() }
    await driver.refresh()
    assert.match(state().presetIssue,/无法读取代理出口/)
    assert.equal(driver.accounts().length,2)
    await assert.rejects(manage({action:'saveProxyPreset',name:'新出口',url:address}),/无法读取代理出口/)
    await manage({action:'login',alias:'跟随'})
    assert.ok(loginUrl===other&&verifiedUrl===other)
  } finally { await driver.close() }
})
