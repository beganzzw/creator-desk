import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const cacheKey = /^[a-f0-9]{24}$/
const buildName = /^build-[A-Za-z0-9]{6}$/
const retiredName = /^prune-[A-Za-z0-9]{6}$/
const recentBuildMs = 10 * 60_000
const abandonedBuildMs = 24 * 60 * 60_000

function locked(frontend, operation) {
  mkdirSync(frontend, { recursive: true, mode: 0o700 })
  const lock = new DatabaseSync(join(frontend, '.maintenance.sqlite'))
  try {
    lock.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE')
    const result = operation(realpathSync(frontend))
    lock.exec('COMMIT')
    return result
  } finally { lock.close() }
}

function entries(dir) {
  try { return readdirSync(dir, { withFileTypes: true }) } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

function alive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (error) { return error.code !== 'ESRCH' }
}

function readyAt(project) {
  const marker = lstatSync(join(project, '.ready'), { throwIfNoEntry: false })
  return marker?.isFile() && existsSync(join(project, '.next', 'BUILD_ID')) ? marker.mtimeMs : null
}

// Register the process while holding the same lock used to retire old builds.
export function reserveFrontend(frontend, key) {
  return locked(frontend, root => {
    const bucket = join(root, key)
    mkdirSync(bucket, { recursive: true, mode: 0o700 })
    if (!lstatSync(bucket).isDirectory()) throw new Error('工作台构建缓存目录无效。')
    const reusable = entries(bucket).filter(entry => entry.isDirectory() && buildName.test(entry.name))
      .map(entry => join(bucket, entry.name)).find(project => readyAt(project) !== null)
    const project = reusable ?? mkdtempSync(join(bucket, 'build-'))
    writeFileSync(join(project, `.pid-${process.pid}`), '', { flag: 'a', mode: 0o600 })
    return { project, reusable: Boolean(reusable) }
  })
}

function contains(dir, path) {
  const rel = relative(dir, path)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)
}

function controlBindings(controlDir) {
  return entries(controlDir).filter(entry => entry.isFile() && /^desk-\d+\.control\.json$/.test(entry.name)).flatMap(entry => {
    try { return [JSON.parse(readFileSync(join(controlDir, entry.name), 'utf8'))] } catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
  }).filter(binding => alive(binding?.pid))
}

function physicalPaths(paths) {
  return paths.filter(path => typeof path === 'string' && path).flatMap(path => {
    try { return [resolve(path), realpathSync(path)] } catch (error) {
      if (error.code === 'ENOENT') return [resolve(path)]
      throw error
    }
  })
}

function hasLease(project) {
  return entries(project).some(file => file.isFile() && /^\.pid-\d+$/.test(file.name) && alive(Number(file.name.slice(5))))
}

function stagedFrontends(cacheRoot) {
  const retained = new Set()
  const updates = join(cacheRoot, 'launch-updates')
  for (const scope of entries(updates).filter(entry => entry.isDirectory() && /^[a-f0-9]{32}$/.test(entry.name))) {
    const dir = join(updates, scope.name)
    for (const runtime of entries(dir).filter(entry => entry.isDirectory())) {
      const slots = join(dir, runtime.name)
      for (const stage of entries(slots).filter(entry => entry.isDirectory() && entry.name.startsWith('stage-'))) {
        try {
          const { frontend } = JSON.parse(readFileSync(join(slots, stage.name, 'ready.json'), 'utf8'))
          if (typeof frontend === 'string') retained.add(realpathSync(frontend))
        } catch (error) { if (error.code !== 'ENOENT') throw error }
      }
    }
  }
  return retained
}

export async function pruneFrontendCache(cacheRoot, controlDir, protectedPaths = [], now = Date.now()) {
  const frontend = join(cacheRoot, 'frontend')
  if (!lstatSync(frontend, { throwIfNoEntry: false })?.isDirectory()) return 0
  const { retired, buckets } = locked(frontend, root => {
    const buckets = []
    const builds = []
    const retired = []
    const running = controlBindings(controlDir)
    if (running.some(binding => !binding.frontendCacheManaged)) return { retired, buckets }
    const retained = stagedFrontends(cacheRoot)
    const protectedFiles = physicalPaths([...protectedPaths, ...running.flatMap(binding => [binding.workspace, binding.database])])
    for (const hash of entries(root).filter(entry => entry.isDirectory() && cacheKey.test(entry.name))) {
      const bucket = join(root, hash.name)
      buckets.push(bucket)
      for (const entry of entries(bucket).filter(entry => entry.isDirectory())) {
        const project = join(bucket, entry.name)
        if ((!buildName.test(entry.name) && !retiredName.test(entry.name)) || protectedFiles.some(path => contains(project, path))) continue
        if (retiredName.test(entry.name)) { retired.push(project); continue }
        const ready = readyAt(project)
        builds.push({ project, ready, inUse: hasLease(project) || retained.has(project), age: now - (ready ?? lstatSync(project).mtimeMs) })
      }
    }
    // Keep one known-good fallback outside the active or staged builds.
    const fallback = builds.filter(build => build.ready !== null && !build.inUse).sort((a, b) => b.ready - a.ready)[0]
    for (const build of builds) {
      if (build.inUse || build === fallback || build.age < (build.ready === null ? abandonedBuildMs : recentBuildMs)) continue
      const path = build.project.replace(/build-([A-Za-z0-9]{6})$/, 'prune-$1')
      try { renameSync(build.project, path); retired.push(path) } catch (error) {
        if (!['ENOENT', 'EEXIST', 'ENOTEMPTY', 'EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error
      }
    }
    return { retired, buckets }
  })
  let removed = 0
  for (const path of retired) {
    try { await rm(path, { recursive: true, force: true, maxRetries: 2 }); removed++ } catch (error) {
      if (!['EPERM', 'EBUSY', 'EACCES', 'ENOTEMPTY'].includes(error.code)) throw error
    }
  }
  if (removed) locked(frontend, () => {
    for (const path of buckets) {
      try { rmdirSync(path) } catch (error) {
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST', 'EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error
      }
    }
  })
  return removed
}
