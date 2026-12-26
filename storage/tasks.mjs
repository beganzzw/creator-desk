import { createHash } from 'node:crypto'
import { resolve, sep } from 'node:path'

export const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex')
export const cacheFolder = 'assets/flow-generated/timeline-frames'
export const folderFor = project => project.cacheKind === 'deep' ? 'work/production/master-work' : project.cacheKind === 'webpack' ? 'work/production/renderer/node_modules/.cache/webpack/remotion-production-4.0.508' : cacheFolder
const tables = {
  agent_tasks: ['queued','running','awaiting_login','awaiting_user'],
  bot_handoffs: ['manual','queued','running'],
  agent_collaboration: ['waiting','scheduled','queued','running','awaiting_review'],
  work_reviews: ['running'], plans: [], work_platform_materials: [], publish_titles: [], publish_copies: [],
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
      // Any work can point a new override at a file in the locked tree.
      const crossWork = table === 'work_platform_materials' && op !== 'DELETE'
      const scope = crossWork ? '' : `WHERE id=${ref}.work_id ${op === 'UPDATE' ? 'OR id=OLD.work_id' : ''}`
      db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS storage_${table}_${op} BEFORE ${op} ON main.${table}
        WHEN EXISTS(SELECT 1 FROM cleaning_works ${scope})
        BEGIN SELECT RAISE(ABORT,'storage_locked'); END`)
    }
    checks.push({ table, active, read: db.prepare(`SELECT * FROM ${table} ORDER BY rowid`) })
  }
  // A filesystem-only purge must never detach durable records or a manually created work.
  const history=[]
  for (const [table,column] of Object.entries({works:'id',traffic_bindings:'work',traffic_snapshots:'work',traffic_attempts:'work',
    creative_drafts:'work_id',creative_sessions:'work_id',creative_journal:'work_id',creative_experience:'work_id',publication_sync_history:'work_id',work_comments:'work_id',work_image_comments:'work_id',sticker_sync_sources:'work_id',sticker_reminders:'work_id'})) {
    if (!exists.get(table)) continue
    history.push(db.prepare(`SELECT 1 FROM ${table} WHERE ${column}=? LIMIT 1`))
    for (const op of ['INSERT','UPDATE']) db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS purge_${table}_${op} BEFORE ${op} ON main.${table}
      WHEN EXISTS(SELECT 1 FROM purging_works WHERE id=NEW.${column}) BEGIN SELECT RAISE(ABORT,'storage_locked'); END`)
  }
  db.exec('CREATE TEMP TABLE IF NOT EXISTS purging_works (id TEXT PRIMARY KEY)')
  const reservePurge=db.prepare('INSERT INTO purging_works VALUES (?)')
  const releasePurge=db.prepare('DELETE FROM purging_works')
  const reserve = db.prepare('INSERT INTO cleaning_works VALUES (?)')
  const release = db.prepare('DELETE FROM cleaning_works')
  const clean = s => s.replaceAll('\\','/').replace(/\/+/g,'/').toLowerCase()
  return {
    reserve(ids,purge=false) { try { for (const id of ids) { reserve.run(id); if (purge) reservePurge.run(id) } } catch (e) { release.run(); releasePurge.run(); throw e } },
    release() { release.run(); releasePurge.run() },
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
      const purge=project.category==='purge'
      const shared=new Set()
      if (purge) {
        const [id]=ids, target=catalog.data.works.find(w=>w.id===id)
        if (!target || ids.size!==1 || project.removal.workId!==id || target.title!==project.title) return {reason:'作品与目录归属不一致'}
        if (Object.values(target.channels ?? {}).some(c=>!['prepared','skipped','pending'].includes(c.status) ||
          c.local || c.publishedAt || c.scheduledAt || c.platformWorkId || c.receiptEvidence || c.url || c.evidence || c.reportedWorkId || c.publicationSync))
          return {reason:'存在发布计划、平台记录或未确认状态，保留作品与回执'}
        if (history.some(q=>q.get(id)) || catalog.data.snapshots?.some(r=>r.workId===id)) return {reason:'存在作品登记、历史回执或数据记录，禁止彻底删除'}
        const own=JSON.stringify(target)
        for (const [key,file] of catalog.assets) {
          if (!dirs.some(dir=>clean(resolve(root,file)).startsWith(dir))) continue
          const href='/asset/'+key
          if (!own.includes(JSON.stringify(href))) return {reason:'目录含未确认归属的工作台素材'}
          shared.add(href)
        }
        if (!shared.size) return {reason:'未确认作品素材归属'}
        const others=[catalog.data.works.filter(w=>w.id!==id),catalog.references,catalog.data.references,catalog.data.snapshots]
        const external=JSON.stringify(others)
        if (references(others) || [...shared].some(href=>external.includes(href))) return {reason:'其他作品或数据记录正在引用此目录的素材'}
      } else if ([...catalog.assets.values()].some(path => typeof path === 'string' && dirs.some(dir=>clean(resolve(root,path)).startsWith(dir))) || references(catalog.data.works)) {
        return { reason:removing?'制作目录被工作台素材引用':'制作缓存被工作台素材引用' }
      }
      for (const { table, active, read } of checks) {
        for (const row of read.all()) {
          const related = ids.has(row.work_id)
          const running = (active.length > 0 && !['done','cancelled','failed','stopped'].includes(row.status)) || (table === 'agent_tasks' && executing().includes(row.id))
          if (related && running) return { reason:`关联任务尚未结束 · ${row.id || row.request_id}`,
            ...(table==='bot_handoffs' && row.status==='queued' && row.bot_id==='local-quality' && {qualityId:row.id}) }
          if (purge && related) return {reason:`存在关联任务、计划或平台素材记录，禁止彻底删除（${table}）`}
          if (purge && (references(row) || [...shared].some(href=>JSON.stringify(row).includes(href)))) return {reason:'其他任务或记录正在引用此目录的素材'}
          if ((running || table === 'work_platform_materials' || table === 'plans') && references(row)) return { reason:removing?'制作目录被任务或平台素材引用':'缓存被任务或平台素材引用' }
          if (related && removing && !purge && catalog.coverlessDeliveries?.[row.work_id] &&
              !catalog.data.works.find(w=>w.id===row.work_id)?.cover &&
              ['agent_tasks','bot_handoffs','plans'].includes(table))
            return {reason:'无独立封面的历史交付新增任务或计划记录，请先复核封面登记'}
          if (related) states.push([table,row])
        }
      }
      const works = catalog.data.works.filter(w => ids.has(w.id))
      if (!ids.size || works.length !== ids.size) return { reason:'关联作品不完整' }
      return { digest:digest([states,purge ? works : works.map(w => [w.id,w.channels,w.platformMaterials])]) }
    },
  }
}
