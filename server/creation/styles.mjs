import { createHash, randomUUID } from 'node:crypto'
import { existsSync,readFileSync } from 'node:fs'
import { join } from 'node:path'
import { workspace,writeAtomic } from '../projects.mjs'
import { VideoError } from '../video.mjs'

const read=name=>readFileSync(new URL('../../handbook/prompts/'+name+'.md',import.meta.url),'utf8').trim()
const builtins=[
  {id:'anime-live',name:'实景表情',description:read('anime-live')},
  {id:'anime',name:'手绘动画',description:'角色与背景统一为二维手绘动画。线条简洁、色块清晰，光影随动作变化，保持笔触和轮廓稳定。'},
  {id:'clay',name:'黏土定格',description:'以手工黏土角色和微缩布景拍摄定格动画。保留材质纹理、柔和侧光和清晰的接触阴影。'},
  {id:'none',name:'不限定风格',description:''}
]
const defaults={guidance:read('guidance'),discuss:read('discuss'),direct:read('direct')}
const rules={discuss:read('discuss-rules'),direct:read('direct-rules')}
const path=root=>join(workspace(root),'settings','creation.json')
const filled=value=>typeof value==='string'&&!!value.trim()
const validNote=p=>filled(p?.name)&&filled(p.text)&&Object.hasOwn(defaults,p.scope)

function load(root){
  const file=path(root)
  if(!existsSync(file))return {custom:[],notes:[],overrides:{}}
  try{
    const data={notes:[],overrides:{},...JSON.parse(readFileSync(file,'utf8'))}
    const {custom,notes,overrides}=data
    if(!Array.isArray(custom)||!Array.isArray(notes)||!overrides||typeof overrides!=='object'||Array.isArray(overrides)
      ||Object.keys(defaults).some(key=>key in data&&typeof data[key]!=='string')
      ||Object.values(overrides).some(value=>typeof value!=='string')
      ||custom.some(p=>!filled(p?.id)||!filled(p.name)||!filled(p.description))
      ||notes.some(p=>!filled(p?.id)||!validNote(p))
      ||new Set([...builtins,...custom,...notes].map(p=>p.id)).size!==builtins.length+custom.length+notes.length)
      throw Error('invalid settings')
    return data
  }catch(cause){throw new VideoError('提示词设置无法读取，请检查 settings/creation.json',{cause})}
}

export function styles(root) {
  return describe(load(root))
}

function describe(data) {
  const packs=builtins.map(p=>({...p,builtin:true,description:data.overrides[p.id]??p.description}))
  const result={default:builtins[0].id,...defaults,notes:data.notes,
    packs:[...packs,...data.custom],defaults:{...defaults,packs:builtins},rules}
  for(const key of Object.keys(defaults))result[key]=data[key]??defaults[key]
  return {...result,revision:createHash('sha256').update(JSON.stringify(result)).digest('hex')}
}

export function saveStyles(root,input) {
  if(!input||typeof input!=='object')throw new VideoError('请核对提示词设置')
  const data=load(root)
  const {revision,packs}=describe(data)
  if(input.revision!==undefined&&input.revision!==revision)throw new VideoError('提示词已更新，请刷新后核对再保存')
  for(const key of Object.keys(defaults))if(key in input){
    if(typeof input[key]!=='string')throw new VideoError('请核对提示词内容')
    if(input[key].trim()===defaults[key])delete data[key]
    else data[key]=input[key].trim()
  }
  if(input.remove){
    const list=[data.custom,data.notes].find(rows=>rows.some(p=>p.id===input.remove))
    if(!list)throw new VideoError('仅可删除自定义提示词，内置项可恢复默认')
    list.splice(list.findIndex(p=>p.id===input.remove),1)
  }
  if(input.note){
    if(!validNote(input.note))throw new VideoError('请填写提示词名称、用途和内容')
    const {id,name,text,scope}=input.note
    const existing=data.notes.find(p=>p.id===id)
    if(id&&!existing)throw new VideoError('找不到原提示词，请刷新后重试')
    const note={id:id||randomUUID(),name:name.trim(),text:text.trim(),scope}
    if(existing)Object.assign(existing,note)
    else data.notes.push(note)
  }
  if(input.pack){
    const {id,name,description}=input.pack
    const builtin=builtins.find(p=>p.id===id)
    if(!filled(name)||typeof description!=='string'||(!description.trim()&&builtin?.description!==''))
      throw new VideoError('请填写风格名称和描述')
    if(packs.some(p=>p.name===name.trim()&&p.id!==id))throw new VideoError('已有同名风格，请换个名称')
    if(builtin){
      // 原模板保留，用显式版本编辑本地副本，旧客户端不能误覆盖内置风格。
      if(!input.revision||name!==builtin.name)throw new VideoError('请在提示词设置中编辑内置风格，改名请另存')
      if(description.trim()===builtin.description)delete data.overrides[id]
      else data.overrides[id]=description.trim()
    }else{
      const existing=data.custom.find(p=>p.id===id)
      if(id&&!existing)throw new VideoError('找不到原风格，请刷新后重试')
      const pack={id:id||randomUUID(),name:name.trim(),description:description.trim()}
      if(existing)Object.assign(existing,pack)
      else data.custom.push(pack)
    }
  }
  writeAtomic(path(root),data)
  return describe(data)
}

function layer(settings,key){
  return [settings[key],...settings.notes.filter(n=>n.scope===key).map(n=>n.name+'\n'+n.text)].filter(Boolean).join('\n\n')
}

export function template(settings,stage){
  if(!settings)return rules[stage]+'\n\n'+defaults[stage]
  return [settings.rules[stage],layer(settings,stage)].filter(Boolean).join('\n\n')
}

export function guidance(settings,id) {
  const pack=settings.packs.find(p=>p.id===(id||settings.default))
  if(!pack)throw new VideoError('所选风格已不可用，请重新选择')
  const global=layer(settings,'guidance')
  return [global&&'全局创作偏好\n'+global,
    pack.description&&'画面风格 · '+pack.name+'\n'+pack.description].filter(Boolean).join('\n\n')
}
