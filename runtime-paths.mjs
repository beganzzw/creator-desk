import { createHash } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

export const app = dirname(realpathSync(fileURLToPath(import.meta.url)))
const packageParent = dirname(app)
const modulesDir = basename(packageParent).startsWith('@') ? dirname(packageParent) : packageParent
export const installed = basename(modulesDir).toLowerCase() === 'node_modules'
export const workspace = resolve(process.env.CREATOR_DESK_WORKSPACE || (installed ? process.cwd() : dirname(app)))
const stateDir = installed || process.env.CREATOR_DESK_WORKSPACE ? join(workspace, '自媒体工作台') : app
export const database = resolve(process.env.CREATOR_DESK_DB ?? join(stateDir, 'data', 'desk.sqlite'))
export const port = Number(process.env.CREATOR_DESK_PORT ?? 8789)

export function controlFingerprint({ pid, startedAt, port, workspace, database, token }) {
  return createHash('sha256').update(JSON.stringify([pid, startedAt, port, workspace, database, token])).digest('hex')
}

export function controlPath(portNumber) {
  // The installed CLI can find the port's binding from any working directory.
  const userState = process.platform === 'win32'
    ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    : process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state')
  return join(userState, 'creator-desk', `desk-${portNumber}.control.json`)
}

// Resolve existing junctions and symlinks even when the data directory is new.
function physicalPath(path) {
  try { return realpathSync(path) } catch (error) {
    if (error.code !== 'ENOENT' || dirname(path) === path) throw error
    return join(physicalPath(dirname(path)), basename(path))
  }
}

export function checkStorage() {
  for (const path of [database, controlPath(port)]) {
    if (physicalPath(path).split(sep).some(part => part.toLowerCase() === 'node_modules')) {
      throw new Error(`工作台数据须保存在 node_modules 以外：${path}`)
    }
  }
}
