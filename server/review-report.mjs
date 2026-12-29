import { readFileSync, statSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { annotate, locate, workspace } from './projects.mjs'

// 保留标题与标点，仅定位 Markdown 行内目标。允许文件名带成对括号或转义括号。
function linkEnd(line,start) {
  let depth=1,quote
  for(let i=start;i<line.length;i++){
    const ch=line[i]
    if(ch==='\\'){i++;continue}
    if(quote){
      if(ch===quote)quote=null
      continue
    }
    if(ch==='<')quote='>'
    if((ch==='"'||ch==="'") && /\s/.test(line[i-1]))quote=ch
    if(ch==='(')depth++
    if(ch===')' && --depth===0)return i
  }
  return -1
}

function destinations(line,rebase) {
  const definition=/^ {0,3}\[[^\]]+\]:[ \t]*(?:<([^>]+)>|(\S+))/.exec(line)
  if(definition){
    const href=definition[1]??definition[2]
    const start=definition[0].length-href.length-(definition[1]?1:0)
    return line.slice(0,start)+rebase(href)+line.slice(start+href.length)
  }
  let text='',last=0,brackets=0
  const token=/\\.|[`]+|\[|\]/g
  for(let part; (part=token.exec(line));){
    const value=part[0]
    if(value[0]==='\\')continue
    if(value[0]==='`'){
      const close=new RegExp('(?<!`)'+value+'(?!`)','g')
      close.lastIndex=token.lastIndex
      if(close.test(line))token.lastIndex=close.lastIndex
      continue
    }
    if(value==='['){brackets++;continue}
    if(!brackets)continue
    brackets--
    if(line[token.lastIndex]!=='(')continue
    const start=token.lastIndex+1
    const end=linkEnd(line,start)
    if(end<0)continue
    const body=line.slice(start,end)
    const href=body.trim().replace(/\s+(?:"[^"]*"|'[^']*'|\([^()]*\))$/,'').replace(/^<(.*)>$/,'$1')
    const pos=start+body.indexOf(href)
    text+=line.slice(last,pos)+rebase(href)
    last=pos+href.length
    token.lastIndex=end+1
  }
  return text+line.slice(last)
}

function archiveText(text,from,dir,links) {
  function move(href,line){
    const path=href.split(/[?#]/,1)[0]
    if(!path || /^[a-z][\w+.-]*:|^[/\\]/i.test(path))return href
    let decoded
    try { decoded=decodeURIComponent(path.replace(/\\([() ])/g,'$1').replace(/%(?![\da-f]{2})/ig,'%25')) }
    catch { links.warnings.push({line,message:'链接编码无效，已保留原文'});return href }
    if(isAbsolute(decoded))return href
    const target=resolve(from,decoded)
    const next=relative(dir,target)
    if(isAbsolute(next)){
      links.warnings.push({line,message:'跨卷链接无法转换为相对路径，已保留原文'})
      return href
    }
    try {
      if(!statSync(target,{throwIfNoEntry:false}))links.missing.push({line,path})
      links.checked++
    } catch {
      links.warnings.push({line,message:'链接目标无法核对，请检查路径或读取权限'})
    }
    if(from===dir)return href
    const encoded=next.split(sep).map(encodeURIComponent).join('/').replaceAll('(','%28').replaceAll(')','%29')||'.'
    const result=encoded+(/[/\\]$/.test(path)?'/':'')+href.slice(path.length)
    if(result!==href)links.rewritten++
    return result
  }

  let fence
  return text.split('\n').map((line,index)=>{
    const marker=/^ {0,3}([`]{3,}|~{3,})(.*)/.exec(line)
    if(fence){
      if(marker?.[1].startsWith(fence) && !marker[2].trim())fence=null
      return line
    }
    if(marker){fence=marker[1];return line}
    if(/^(?: {4}|\t)/.test(line))return line
    return destinations(line,href=>move(href,index+1))
  }).join('\n')
}

export function report(root,name,file){
  const source=resolve(workspace(root),file)
  const original=readFileSync(source,'utf8').replace(/^\uFEFF/,'')
  const {dir}=locate(root,name)
  const links={checked:0,rewritten:0,missing:[],warnings:[]}
  const text=archiveText(original,dirname(source),dir,links)
  return {...annotate(root,name,{kind:'review',text}),links}
}
