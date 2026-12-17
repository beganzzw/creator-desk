import { createHash } from 'node:crypto'
import { closeSync, lstatSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'

// Whiteboard keeps source and build trees side by side. A number only limits
// the search. Several unrelated projects can have exactly the same number.
function dirs(path) {
  return readdirSync(path, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name)
}
function ordinary(root, path) {
  let current = root
  for (const part of path.split('/')) {
    current = join(current, part)
    const st = lstatSync(current, { throwIfNoEntry: false })
    if (!st || st.isSymbolicLink()) return null
    if (st.isFile()) return current === join(root, path) ? st : null
    if (!st.isDirectory()) return null
  }
  return null
}
function hashVideo(path) {
  const fd = openSync(path, 'r')
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024), hash = createHash('sha256')
    let size
    while ((size = readSync(fd, buffer))) hash.update(buffer.subarray(0, size))
    return hash.digest('hex')
  } finally { closeSync(fd) }
}
function matchesVideo(dir, video) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = join(dir, entry.name)
    if (entry.isDirectory() && matchesVideo(file, video)) return true
    if (entry.isFile() && /\.mp4$/i.test(file) && lstatSync(file).size === video.size &&
      hashVideo(file) === video.hash()) return true
  }
  return false
}
function match(root, row, candidates, videoPath) {
  const delivery = row.relativePath, folder = basename(delivery)
  const title = folder.replace(/^第\d+期[_-]/, '').replaceAll('_', '-')
  const evidence = new Set()
  for (const name of candidates.keys()) {
    if (name.replace(/^\d+-/, '') === title) evidence.add(name)
  }
  const report = `${delivery}/发布包/发布包验收.json`
  if (ordinary(root, report)) {
    const text = JSON.stringify(JSON.parse(readFileSync(join(root, report), 'utf8').replace(/^\uFEFF/, ''))).replace(/\\+/g, '/')
    for (const result of text.matchAll(/白板\/(?:episodes|build)\/(\d+-[^/"\r\n]+)\//g)) {
      if (Number(result[1].split('-')[0]) === Number(row.episode)) evidence.add(result[1])
    }
  }
  if (videoPath?.startsWith(delivery + '/')) {
    const stat = ordinary(root, videoPath)
    if (stat?.size) {
      let sha
      const video = { size: stat.size, hash: () => sha ??= hashVideo(join(root, videoPath)) }
      for (const [name, paths] of candidates) {
        if (paths.build && matchesVideo(join(root, paths.build), video)) evidence.add(name)
      }
    }
  }
  return evidence.size === 1 ? candidates.get([...evidence][0]) : null
}

export function pairWhiteboards({ root, rows, selected, videoOf }) {
  const groups = new Map(), extra = new Map()
  for (const row of rows) {
    const [series, section, folder] = row.relativePath.split('/')
    if (row.supported || section !== '交付' || !/^第\d+期[_-]/.test(folder) || !/^\d+$/.test(row.episode)) continue
    if (Number(folder.match(/\d+/)[0]) !== Number(row.episode)) continue
    if (!groups.has(series)) groups.set(series, [])
    groups.get(series).push(row)
  }
  for (const [series, deliveries] of groups) {
    if (!deliveries.some(selected)) continue
    const base = `${series}/白板`, byNumber = new Map()
    try {
      if (!dirs(join(root, series)).includes('白板')) continue
      for (const section of dirs(join(root, base)).filter(d => d === 'episodes' || d === 'build')) {
        for (const name of dirs(join(root, base, section))) {
          if (!/^\d+-.+/.test(name)) continue
          const number = Number(name.split('-')[0])
          if (!byNumber.has(number)) byNumber.set(number, new Map())
          const candidates = byNumber.get(number)
          if (!candidates.has(name)) candidates.set(name, {})
          candidates.get(name)[section] = `${base}/${section}/${name}`
        }
      }
      for (const [number, candidates] of byNumber) {
        const peers = deliveries.filter(row => Number(row.episode) === number)
        if (!peers.some(selected)) continue
        const claims = new Map()
        let failure
        for (const row of peers) {
          if (row.workIds.length !== 1) continue
          let candidate
          try { candidate = match(root, row, candidates, videoOf(row.workIds[0])) }
          catch (error) { failure = error; break }
          if (!candidate) { row.reason ||= '白板工程归属不明确'; continue }
          if (!claims.has(candidate)) claims.set(candidate, [])
          claims.get(candidate).push(row)
        }
        if (failure) {
          for (const row of peers) row.reason = `白板工程核对失败 ${failure.message}`
          continue
        }
        for (const [paths, owners] of claims) {
          if (owners.length !== 1 || rows.some(r => r.relativePath === paths.episodes || r.relativePath === paths.build)) {
            for (const row of owners) row.reason = '白板工程归属冲突'
            continue
          }
          const [row] = owners
          row.relativePath = paths.episodes ?? paths.build
          if (paths.episodes && paths.build) extra.set(row, paths.build)
        }
      }
    } catch (error) {
      for (const row of deliveries) row.reason ||= `白板工程核对失败 ${error.message}`
    }
  }
  return extra
}
