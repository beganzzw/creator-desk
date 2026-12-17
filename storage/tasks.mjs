import { createHash } from 'node:crypto'
import { resolve, sep } from 'node:path'

export const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
export const cacheFolder = 'assets/flow-generated/timeline-frames'
export const folderFor = project => project.cacheKind === 'deep' ? 'work/production/master-work' : project.cacheKind === 'webpack' ? 'work/production/renderer/node_modules/.cache/webpack/remotion-production-4.0.508' : cacheFolder
const tables = {
  agent_tasks: ['queued','running','awaiting_login','awaiting_user'],
  bot_handoffs: ['manual','queued','running'],
  agent_collaboration: ['waiting','scheduled','queued','running','awaiting_review'],
  work_reviews: ['running'], plans: [], work_editions: [],
}

// Connection-local locks cover writes from HTTP, the internal runner and handoff workers.
export function taskGuards(db, root, executing) {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
  db.exec('CREATE TEMP TABLE IF NOT EXISTS cleaning_works (id TEXT PRIMARY KEY)')
  const checks = []
  for (const [table,active] of Object.entries(tables)) {
    if (!exists.get(table)) continue
    for (const op of ['INSERT','UPDATE','DELETE']) {
      const ref = op === 'DELETE' ? 'OLD' : 'NEW'
      db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS storage_${table}_${op} BEFORE ${op} ON main.${table}
        WHEN EXISTS(SELECT 1 FROM cleaning_works WHERE id=${ref}.work_id ${op === 'UPDATE' ? 'OR id=OLD.work_id' : ''})
        BEGIN SELECT RAISE(ABORT,'storage_locked'); END`)
    }
    checks.push({ table, active, read: db.prepare(`SELECT * FROM ${table} ORDER BY rowid`) })
  }
  const reserve = db.prepare('INSERT INTO cleaning_works VALUES (?)')
  const release = db.prepare('DELETE FROM cleaning_works')
  const clean = s => s.replaceAll('\\','/').replace(/\/+/g,'/').toLowerCase()
  return {
    reserve(ids) { try { for (const id of ids) reserve.run(id) } catch (e) { release.run(); throw e } },
    release() { release.run() },
    snapshot(project, catalog) {
      const ids = new Set(project.workIds)
      const removing = project.cacheKind==='project'
      const paths = removing ? project.removal.roots : [project.relativePath+'/'+folderFor(project)]
      const dirs = paths.map(p=>clean(resolve(root,p)+sep))
      const references = value => {
        const text=clean(JSON.stringify(value))
        return paths.some(p=>text.includes(clean(p+'/')) || text.includes(clean(p)+'"'))
      }
      const states = []
      if ([...catalog.assets.values()].some(path => typeof path === 'string' && dirs.some(dir=>clean(resolve(root,path)).startsWith(dir))) || references(catalog.data.works)) {
        return { reason:removing?'制作目录被工作台素材引用':'制作缓存被工作台素材引用' }
      }
      for (const { table, active, read } of checks) {
        for (const row of read.all()) {
          const related = ids.has(row.work_id)
          const running = (active.length > 0 && !['done','cancelled','failed','stopped'].includes(row.status)) || (table === 'agent_tasks' && executing().includes(row.id))
          if (related && running) return { reason:`关联任务尚未结束 · ${row.id || row.request_id}` }
          if ((running || table === 'work_editions' || table === 'plans') && references(row)) return { reason:removing?'制作目录被任务或版本资源引用':'缓存被任务或版本资源引用' }
          if (related) states.push([table,row])
        }
      }
      const works = catalog.data.works.filter(w => ids.has(w.id))
      if (!ids.size || works.length !== ids.size) return { reason:'关联作品不完整' }
      return { digest:digest([states,works.map(w => [w.id,w.channels,w.editions])]) }
    },
  }
}
