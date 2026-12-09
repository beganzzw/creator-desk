import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

function userCache() {
  if (process.env.CREATOR_DESK_CACHE_DIR) return resolve(process.env.CREATOR_DESK_CACHE_DIR)
  const base = process.platform === 'win32' ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
    : process.platform === 'darwin' ? join(homedir(), 'Library', 'Caches') : process.env.XDG_CACHE_HOME || join(homedir(), '.cache')
  return join(base, 'creator-desk')
}

export const frontendCache = resolve(userCache())

function build(project, cli) {
  return new Promise((accept, reject) => {
    const child = spawn(process.execPath, [cli, 'build', '--webpack'], {
      cwd: project,
      env: { ...process.env, NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' },
      stdio: 'inherit',
    })
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      if (code === 0) accept()
      else reject(new Error(`Next.js 构建失败 (${signal ?? code})`))
    })
  })
}

export async function ensureFrontend(app) {
  // A source checkout may already have an explicitly built production frontend.
  if (existsSync(join(app, '.next', 'BUILD_ID'))) return app

  const manifest = JSON.parse(await readFile(join(app, 'package.json'), 'utf8'))
  const require = createRequire(join(app, 'package.json'))
  const inputs = manifest.files.filter(file => /^(pages\/|ui\/|style\.css$)/.test(file) || file === 'chrome-extension/desk-api.js' || file === 'traffic-metrics.mjs' || file === 'work-editions.mjs')
  const files = await Promise.all(inputs.map(async file => [file, await readFile(join(app, file))]))
  // A package can expose its entry point while keeping package.json private via exports.
  const packages = Object.keys(manifest.dependencies).map(name => {
    const root = require.resolve.paths(name)?.map(base => join(base, name)).find(path => existsSync(join(path, 'package.json')))
    if (!root) throw new Error(`缺少前端依赖 ${name}`)
    return [name, root]
  })
  const hash = createHash('sha256').update(JSON.stringify([app, process.version, process.platform, process.arch, manifest.version, packages]))
  hash.update(await readFile(import.meta.filename))
  for (const [file, contents] of files) hash.update(file).update('\0').update(contents)
  for (const [, path] of packages) hash.update(await readFile(join(path, 'package.json')))

  const cache = join(frontendCache, 'frontend', hash.digest('hex').slice(0, 24))
  await mkdir(cache, { recursive: true, mode: 0o700 })
  // Concurrent launches can build independently. Only completed projects are reused.
  for (const name of (await readdir(cache)).sort()) {
    const project = join(cache, name)
    if (name.startsWith('build-') && existsSync(join(project, '.ready')) && existsSync(join(project, '.next', 'BUILD_ID'))) return project
  }

  const project = await mkdtemp(join(cache, 'build-'))
  console.error(`正在构建工作台界面：${project}`)
  try {
    await mkdir(join(project, 'node_modules'))
    let cli = require.resolve('next/dist/bin/next')
    for (const [name, path] of packages) {
      const target = join(project, 'node_modules', name)
      await mkdir(dirname(target), { recursive: true })
      if (name === 'next' && isAbsolute(relative(await realpath(project), path))) {
        // Webpack constructs its client entry relative to the project. On Windows
        // a relative path cannot span volumes, including through an npm junction.
        await cp(path, target, { recursive: true, verbatimSymlinks: true })
        const nextPackage = JSON.parse(await readFile(join(path, 'package.json')))
        const resolver = createRequire(join(path, 'package.json'))
        for (const dep of Object.keys({ ...nextPackage.dependencies, ...nextPackage.optionalDependencies, ...nextPackage.peerDependencies })) {
          if (manifest.dependencies[dep]) continue
          const depRoot = resolver.resolve.paths(dep)?.map(base => join(base, dep)).find(dir => existsSync(join(dir, 'package.json')))
          if (!depRoot) continue
          const dest = join(project, 'node_modules', dep)
          await mkdir(dirname(dest), { recursive: true })
          await symlink(depRoot, dest, 'junction')
        }
        cli = join(target, 'dist', 'bin', 'next')
      } else await symlink(path, target, 'junction')
    }
    await writeFile(join(project, 'package.json'), JSON.stringify({ private: true, dependencies: manifest.dependencies }))
    await writeFile(join(project, 'next.config.mjs'), 'export default { outputFileTracingRoot: import.meta.dirname }\n')
    for (const [file, contents] of files) {
      const dest = join(project, file)
      await mkdir(dirname(dest), { recursive: true })
      await writeFile(dest, contents)
    }
    await build(project, cli)
    await rm(join(project, '.next', 'cache'), { recursive: true, force: true })
    await writeFile(join(project, '.ready'), '')
    return project
  } catch (error) {
    await rm(project, { recursive: true, force: true })
    throw error
  }
}
