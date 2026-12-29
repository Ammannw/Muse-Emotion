import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { join, resolve } from 'node:path'
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { register } from '../server/projects.mjs'

function fixture(t) {
  const temp=mkdtempDisposableSync(join(tmpdir(),'muse-report-'))
  t.after(()=>temp.remove())
  const root=join(temp.path,'runs')
  const from=join(temp.path,'briefs','旧 稿')
  const run=join(root,'scene')
  for(const folder of [from,run])mkdirSync(folder,{recursive:true})
  const {dir}=register(root,'scene',{title:'表情 (一)'})
  const input=join(from,'检查.md')
  const archive=join(dir,'审片报告.md')
  const submit=(source=input)=>JSON.parse(execFileSync(process.execPath,[
    '--import','data:text/javascript,process.chdir%3D()%3D%3E%7B%7D',
    resolve('tools/workbench.mjs'),'report','scene',source
  ],{cwd:temp.path,windowsHide:true,encoding:'utf8'}))
  return {from,run,input,archive,submit,dir}
}

test('真实 report 入口在版本目录重定位正文、图片和引用式链接，保留原稿并可随工作区搬移',t=>{
  const {from,run,input,archive,submit,dir}=fixture(t)
  writeFileSync(join(run,'原片.mp4'),'sample')
  writeFileSync(join(from,'第 1 帧 (副本)#.png'),'sample')
  writeFileSync(join(from,'稿(2).txt'),'sample')
  const original=[
    '[原片](../../runs/scene/原片.mp4?t=3#片尾 "看结尾")',
    '![截图](<第 1 帧 (副本)%23.png>) 和 [稿件](稿(2).txt)',
    '![参考][图]',
    '[图]: 第%201%20帧%20%28副本%29%23.png "参考"',
    '[本页](#对照) [站点](https://example.org/a(b)) [地址](//example.org/a) [邮箱](mailto:a@example.org)'
  ].join('\r\n')
  writeFileSync(input,original)
  const archiveIndex=join(dir,'..','作品档案.md')
  assert.ok(!readFileSync(archiveIndex,'utf8').includes('[审片报告]'))
  const result=submit()
  assert.ok(readFileSync(archiveIndex,'utf8').includes('[审片报告](V01/审片报告.md)'))
  const saved=readFileSync(archive,'utf8')
  assert.equal(readFileSync(input,'utf8'),original)
  assert.equal(result.number,'V01')
  assert.equal(result.name,'scene')
  assert.deepEqual(result.links,{checked:4,rewritten:4,missing:[],warnings:[]})
  const lines=saved.split('\r\n')
  assert.ok(lines[0].endsWith('?t=3#片尾 "看结尾")'))
  assert.ok(lines[3].endsWith(' "参考"'))
  assert.equal(lines[4],original.split('\r\n')[4])
  const targets=[lines[0].split('(')[1].split('?')[0],lines[1].split('<')[1].split('>')[0],
    lines[1].match(/稿件\]\((.+)\)$/)[1],lines[3].split(' ')[1]]
  assert.deepEqual(targets.map(s=>resolve(dir,decodeURIComponent(s))),[
    join(run,'原片.mp4'),join(from,'第 1 帧 (副本)#.png'),join(from,'稿(2).txt'),join(from,'第 1 帧 (副本)#.png')
  ])
  assert.equal(submit(archive).links.rewritten,0)
  assert.equal(readFileSync(archive,'utf8'),saved)
})

test('示例中的反引号、代码块和转义保留，文件缺失时仍归档并指出源行',t=>{
  const {input,archive,submit}=fixture(t)
  const example=['~~未变~~','~~~md','[示例](ignore)','~~~','    [示例](ignore)','```js',
    '![示例](ignore)','```','\\[示例](ignore) `[示例](ignore)`']
  writeFileSync(input,[...example,'``[示`例](ignore)`` [候选](missing.png#图)','[编码错误](bad%FF.png)'].join('\n'))
  const {links}=submit()
  const saved=readFileSync(archive,'utf8')
  assert.ok(saved.startsWith(example.join('\n')+'\n``[示`例](ignore)`` [候选]('))
  assert.ok(saved.endsWith('missing.png#图)\n[编码错误](bad%FF.png)'))
  assert.equal(links.checked,1)
  assert.deepEqual(links.missing,[{line:10,path:'missing.png'}])
  assert.equal(links.warnings.length,1)
  assert.equal(links.warnings[0].line,11)
})

test('图片可嵌入链接，尖括号路径与引号标题内的右括号不截断目标',t=>{
  const {from,input,archive,submit,dir}=fixture(t)
  writeFileSync(join(from,'图片) 50%.jpg'),'sample')
  writeFileSync(join(from,'查看 (详情).txt'),'sample')
  writeFileSync(input,'[![关键帧](<图片) 50%.jpg>)](查看 (详情).txt "备注 ) 保留")')
  assert.deepEqual(submit().links,{checked:2,rewritten:2,missing:[],warnings:[]})
  const saved=readFileSync(archive,'utf8')
  const [,image,doc]=saved.match(/^\[!\[关键帧\]\(<([^>]+)>\)\]\((.*) "备注 \) 保留"\)$/)
  assert.equal(resolve(dir,decodeURIComponent(image)),join(from,'图片) 50%.jpg'))
  assert.equal(resolve(dir,decodeURIComponent(doc)),join(from,'查看 (详情).txt'))
})
