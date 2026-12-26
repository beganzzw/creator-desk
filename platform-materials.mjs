import { materialLabels } from './material-files.mjs'

export const materialKinds = Object.keys(materialLabels)
export const emptyMaterialPaths = Object.freeze({ video: '', cover: '', copy: '' })

// A media-only edit leaves the optional platform copy file untouched.
export function normalizedMaterialPaths(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      !Object.hasOwn(input, 'video') || !Object.hasOwn(input, 'cover') ||
      Object.keys(input).some(key => !Object.hasOwn(materialLabels, key) || typeof input[key] !== 'string')) return null
  return Object.fromEntries(Object.entries(input).map(([key, path]) => [key, path.trim().replaceAll('\\', '/')]))
}

// The old groups are only meaningful during this one-time database conversion.
// Use the fixed set of video destinations supported at the time, never future ones.
const legacyTargets = new Map([
  ['overseas', ['youtube']],
  ['domestic', ['douyin', 'xhs', 'channels', 'wechat', 'bilibili', 'kuaishou', 'zhihu']],
])

export function migratePlatformMaterials(db) {
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS work_platform_materials (
      work_id TEXT NOT NULL, platform TEXT NOT NULL, paths TEXT NOT NULL,
      PRIMARY KEY (work_id, platform)
    )`)
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_editions'").get()) {
      const insert = db.prepare('INSERT INTO work_platform_materials (work_id, platform, paths) VALUES (?, ?, ?)')
      for (const row of db.prepare('SELECT work_id, edition, paths FROM work_editions').all()) {
        const targets = legacyTargets.get(row.edition)
        const raw = JSON.parse(row.paths)
        if (!targets || !raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('旧素材记录格式异常，已停止迁移。')
        const paths = normalizedMaterialPaths({ ...emptyMaterialPaths, ...raw })
        if (!paths) throw new Error('旧素材路径格式异常，已停止迁移。')
        if (!Object.values(paths).some(Boolean)) continue
        for (const id of targets) insert.run(row.work_id, id, JSON.stringify(paths))
      }
      db.exec('DROP TABLE work_editions')
    }
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
