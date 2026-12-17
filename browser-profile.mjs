import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as wait } from 'node:timers/promises'

export function egoExecutable() {
  if (process.env.CREATOR_DESK_EGO_BROWSER) return process.env.CREATOR_DESK_EGO_BROWSER
  if (process.platform !== 'win32') return 'ego-browser'
  const active = join(homedir(), '.local/share/ego/active_version_dir/ego-browser.exe')
  return existsSync(active) ? active : 'ego-browser.exe'
}

async function create(name) {
  const encoded = Buffer.from(name).toString('base64url')
  const code = `const p=await ego.createProfile(Buffer.from('${encoded}','base64url').toString('utf8'));console.log('DESK_PROFILE='+JSON.stringify(typeof p==='string'?p:p?.id??p?.profileId??null))`
  const { stdout } = await promisify(execFile)(egoExecutable(), ['nodejs', '-e', code], { shell: false, windowsHide: true, timeout: 30000, maxBuffer: 65536 })
  const lines = stdout.split(/\r?\n/).filter(line => line.startsWith('DESK_PROFILE='))
  return lines.length === 1 ? JSON.parse(lines[0].slice('DESK_PROFILE='.length)) : null
}

// Creation is never retried. A delayed or ambiguous result must not create another profile.
export async function createBrowserProfile(readProfiles, name, launch = create, pause = wait) {
  const before = await readProfiles().catch(() => null)
  if (!Array.isArray(before?.profiles) || before.error) return { error: '无法读取现有登录环境，请检查 Ego Lite。' }
  const known = new Set(before.profiles.map(p => p.id))
  if (before.profiles.some(p => p.name === name)) return { error: '该账号的同名环境已存在，请刷新后选择已有环境。' }
  let id
  try { id = await launch(name) } catch { return { error: 'Ego Lite 未确认创建结果，请刷新环境列表，核实浏览器版本和新环境。' } }
  for (let i = 0; i < 5; i++) {
    if (i) await pause(500)
    const result = await readProfiles().catch(() => null)
    if (!Array.isArray(result?.profiles) || result.error) continue
    const matches = result.profiles.filter(p => !known.has(p.id) && (id ? p.id === id : p.name === name))
    if (matches.length === 1) return { profile: matches[0], profiles: result.profiles }
  }
  return { error: '未能确认新环境的独立 ID，请刷新环境列表后核对。' }
}
