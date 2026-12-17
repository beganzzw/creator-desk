import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const worker = fileURLToPath(new URL('./pi-sdk-worker.mjs', import.meta.url))
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))

// Only the locally verified Bun launcher, SDK version and user provider are eligible.
// Never probe the network or load Pi into the desk process.
export function sdkConfig() {
  const env = process.env
  if (process.platform !== 'win32' || 'NODE_TEST_CONTEXT' in env || env.CREATOR_DESK_AGENT_SDK !== '1' ||
      env.CREATOR_DESK_PI || env.PI_CODING_AGENT_DIR) return null
  const home = homedir()
  const bin = join(home, '.bun', 'bin')
  const pkg = join(home, 'node_modules', '@earendil-works', 'pi-coding-agent')
  const entry = join(pkg, 'dist', 'index.js')
  const launcher = readFileSync(join(bin, 'pi.bunx'), 'utf16le').split('"')[0]
  if (!existsSync(join(bin, 'pi.exe')) || resolve(bin, '..', launcher) !== join(pkg, 'dist', 'bundle', 'cli.js') ||
      !existsSync(entry) || readJson(join(pkg, 'package.json')).version !== '1.10.0') return null
  const agentDir = join(home, '.pi', 'agent')
  const { defaultProvider, defaultModel } = readJson(join(agentDir, 'settings.json'))
  if (defaultProvider !== 'magpie' || !defaultModel) return null
  const provider = readJson(join(agentDir, 'models.json')).providers?.[defaultProvider]
  if (!provider?.models?.some(model => model.id === defaultModel)) return null
  return { entry, agentDir, defaultProvider, defaultModel }
}

export function canUsePiSdk() {
  try { return Boolean(sdkConfig()) } catch { return false }
}

export function spawnSdkPlanner(cwd, args, { env = process.env, stdio = 'pipe' } = {}) {
  // Even a disabled call returns a normal failed child. Only the runner may retry via CLI.
  const enabled = canUsePiSdk() && env.CREATOR_DESK_AGENT_SDK !== '0'
  return spawn(process.execPath, [worker, ...args], {
    cwd, stdio, windowsHide: true,
    env: { ...env, CREATOR_DESK_AGENT_SDK: enabled ? '1' : '0' },
  })
}
