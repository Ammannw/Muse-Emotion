import { existsSync, mkdirSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { resolveFolder,workspaceFolder } from './workspace-folder.mjs'

export const program = fileURLToPath(new URL('../',import.meta.url))
export const runtime = join(program,'runtime')
export const installed = existsSync(join(program,'installed.flag'))
const home = join(process.env.LOCALAPPDATA || homedir(),'Muse Video')
const fallback = installed ? join(home,'Workspace') : resolve(program)
const config = join(installed ? home : join(program,'desktop','runtime'),'workspace.json')
export const workspace = resolveFolder(fallback,config)
export const accountDir = resolve(process.env.MUSE_VIDEO_ACCOUNTS || join(home,'Accounts'))
export const python = join(runtime,'python','python.exe')

export function activeFolder(root){
  if(resolve(root)!==workspace)return
  return workspaceFolder({root,config,project:!installed&&workspace===fallback,
    protectedDirs:[accountDir,program,join(home,'Media'),join(home,'Desktop')]})
}

export function enterWorkspace() {
  mkdirSync(workspace,{recursive:true})
  if(installed) {
    mkdirSync(join(workspace,'assets','characters'),{recursive:true})
    mkdirSync(join(workspace,'briefs'),{recursive:true})
  }
  process.chdir(workspace)
}

if (existsSync(join(runtime,'node.exe')) || installed) {
  process.env.PATH = runtime + delimiter + (process.env.PATH || '')
  process.env.MUSE_PYTHON_BIN = python
}
