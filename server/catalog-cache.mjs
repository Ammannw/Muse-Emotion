import { lstatSync } from 'node:fs'
import { lstat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { catalog } from './projects.mjs'

// 原地编辑看修改时间，替换文件看文件编号。缺失也是状态，原片和导出可能稍后才出现。
function stamp(info) {
  return info ? [info.ino,info.mode,info.size,info.mtimeNs,info.ctimeNs].join('/') : null
}

async function unchanged(path,previous) {
  try {
    return stamp(await lstat(path,{bigint:true}))===previous
  } catch (error) {
    return error.code==='ENOENT' && previous===null
  }
}

function snapshot(root,active) {
  const files=new Map(),checks=[],warnings=[]
  let reusable=true
  // 在读取前登记实际依赖。遇到无法可靠核对的路径，下一次仍按原入口重读并显示诊断。
  const projects=catalog(root,active,warnings,{
    file(path) {
      if (files.has(path)) return
      try {
        const info=lstatSync(path,{bigint:true,throwIfNoEntry:false})
        if (info?.isSymbolicLink()) reusable=false
        files.set(path,stamp(info))
      } catch { reusable=false }
    },
    check(test) { checks.push(test) }
  })
  const responses=new Map()
  return {
    active,
    async fresh() {
      if (!reusable) return false
      const current=await Promise.all(Array.from(files,([path,value])=>unchanged(path,value)))
      return current.every(Boolean) && checks.every(test=>test())
    },
    response(report) {
      if (!responses.has(report)) {
        const body=JSON.stringify(report?{projects,warnings}:projects)
        const etag='"'+createHash('sha256').update(body).digest('hex')+'"'
        responses.set(report,{body,etag})
      }
      return responses.get(report)
    }
  }
}

// 每个本机服务只持有本工作区最近一份列表，详情和所有写操作仍然直接读取磁盘。
export function createCatalogReader(root) {
  let current
  return async (active,report=false)=>{
    const prior=current
    if (prior && prior.active===active && await prior.fresh()) return prior.response(report)
    current=snapshot(root,active)
    return current.response(report)
  }
}
