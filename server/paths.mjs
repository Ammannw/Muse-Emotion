import { existsSync, mkdirSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

export const program = fileURLToPath(new URL('../',import.meta.url))
export const runtime = join(program,'runtime')
export const installed = existsSync(join(program,'installed.flag'))
const home = join(process.env.LOCALAPPDATA || homedir(),'Muse Video')
export const workspace = installed ? join(home,'Workspace') : resolve(program)
export const accountDir = resolve(process.env.MUSE_VIDEO_ACCOUNTS || join(home,'Accounts'))
export const python = join(runtime,'python','python.exe')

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
