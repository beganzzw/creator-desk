import { userInfo } from 'node:os'
import { digest } from './tasks.mjs'

// A batch marker cannot collide with a Windows filename (colon is forbidden).
// Persist the verified prefix and the exact in-flight window BEFORE granting
// permission. Older records with a single pending filename remain readable.
export const batchSize = 128
function pendingCount(row,files) {
  if (!row.pending) return 0
  if (row.pending === files[row.removed]?.name) return 1
  const count = Number(/^:batch:(\d+)$/.exec(row.pending)?.[1])
  if (!Number.isInteger(count) || count<1 || count>batchSize || count+row.removed>files.length) throw Error('删除进度记录异常')
  return count
}

export function matchesTail(old, manifest) {
  const missing = old.files.length - manifest.files.length
  return missing>=0 && missing<=old.unverifiedCount && old.directoryId===manifest.directoryId &&
    digest(old.files.slice(missing))===digest(manifest.files)
}

export function createAudit(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS storage_jobs(id TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS storage_manifests(job TEXT, project TEXT, signature TEXT NOT NULL,
      payload TEXT NOT NULL, removed INTEGER NOT NULL DEFAULT 0, pending TEXT, PRIMARY KEY(job,project));
    CREATE TABLE IF NOT EXISTS storage_progress(job TEXT, project TEXT, removed INTEGER NOT NULL, pending TEXT,
      PRIMARY KEY(job,project));
    CREATE INDEX IF NOT EXISTS storage_by_project ON storage_manifests(project)`)
  const save = db.prepare('INSERT INTO storage_jobs VALUES(?,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload')
  const insert = db.prepare('INSERT INTO storage_manifests(job,project,signature,payload) VALUES(?,?,?,?)')
  // A full project can have a multi-megabyte immutable manifest. Journal the
  // committed prefix separately so each acknowledgment only touches one tiny row.
  const mark = db.prepare(`INSERT INTO storage_progress(removed,pending,job,project) VALUES(?,?,?,?)
    ON CONFLICT(job,project) DO UPDATE SET removed=excluded.removed,pending=excluded.pending`)
  const progress = db.prepare('SELECT removed,pending FROM storage_progress WHERE job=? AND project=?')
  const current = row => row && Object.assign(row,progress.get(row.job,row.project))
  const last = db.prepare(`SELECT m.* FROM storage_manifests m LEFT JOIN storage_progress p USING(job,project)
    WHERE m.project=? AND coalesce(json_extract(m.payload,'$.category'),'')=?
    AND (coalesce(p.removed,m.removed)>0 OR p.pending IS NOT NULL OR (p.job IS NULL AND m.pending IS NOT NULL))
    ORDER BY m.rowid DESC LIMIT 1`)
  const lookup = db.prepare('SELECT * FROM storage_manifests WHERE job=? AND project=?')
  const history = db.prepare('SELECT payload FROM storage_jobs ORDER BY rowid DESC')
  const read = db.prepare('SELECT payload FROM storage_jobs WHERE id=?')
  const persist = job => save.run(job.id,JSON.stringify(job))
  function restore(job) {
    for (const item of job.items) {
      const log = current(lookup.get(job.id,item.projectId))
      if (log) {
        const {files} = JSON.parse(log.payload)
        item.removed = log.removed
        item.removedBytes = files.slice(0,log.removed).reduce((n,f) => n + f.bytes,0)
        item.unverifiedCount = pendingCount(log,files)
        item.pendingFile = item.unverifiedCount ? files[log.removed].name : null
        delete item.phase; delete item.filesPerSecond; delete item.etaSeconds
        item.remaining = files.length - log.removed
      }
      if (item.status === 'running') {
        item.status = log?.removed || log?.pending ? 'partial' : 'failed'
        item.reason = '服务中断，需重新预检剩余文件'
      } else if (item.status === 'pending') {
        item.status = 'skipped'; item.reason = '服务中断，未开始'
      }
    }
    Object.assign(job,{status:'failed',error:'清理中断',current:'',finishedAt:new Date().toISOString()})
    persist(job)
  }
  for (const row of db.prepare("SELECT payload FROM storage_jobs WHERE json_extract(payload,'$.status')='running'").all()) restore(JSON.parse(row.payload))
  return {
    persist,
    begin(job) { job.operator = userInfo().username; job.rebuild = job.items.some(i=>!['webpack','deep','project'].includes(i.cacheKind)) ? 'python -B prepare_flow_edit.py' : ''; persist(job) },
    history(projectId) { return history.all().map(row => JSON.parse(row.payload)).filter(j => !projectId || j.items.some(i=>i.projectId===projectId)) },
    get(id) { const row = read.get(id); return row && JSON.parse(row.payload) },
    manifest(id,project) {
      const row = current(lookup.get(id,project))
      if (!row) return null
      const {files} = JSON.parse(row.payload)
      const end = row.removed + pendingCount(row,files)
      return files.map(({name,bytes},i) => ({name,bytes,status:i < row.removed ? 'removed' : i < end ? 'unverified' : 'retained'}))
    },
    recent(project,category='') {
      const row = current(last.get(project,category))
      if (!row) return null
      const {files,directoryId} = JSON.parse(row.payload)
      if (row.removed === files.length || (!row.removed && !row.pending)) return null
      return {signature:row.signature, pending:row.pending,unverifiedCount:pendingCount(row,files),files:files.slice(row.removed),directoryId}
    },
    start(job,item,signature,manifest) {
      item.manifestHash = digest(manifest)
      item.remaining = manifest.files.length
      persist(job)
      insert.run(job.id,item.projectId,signature,JSON.stringify(manifest))
      if (item.cacheKind==='project') {
        let end=0
        function checkpoint(count) {
          mark.run(item.removed,count ? `:batch:${count}` : null,job.id,item.projectId)
          end=item.removed+count
        }
        return {
          before(file) {
            if (manifest.files[item.removed]?.name!==file.name) throw Error('删除次序与清单不一致')
            if (item.removed===end) checkpoint(Math.min(batchSize,item.remaining))
          },
          after(file) {
            if (item.removed>=end || manifest.files[item.removed]?.name!==file.name) throw Error('删除回执与清单不一致')
            item.removed++; item.remaining--; item.removedBytes+=file.bytes
          },
          // If the worker exits between unlink and acknowledgment, keep just that
          // file uncertain until readback. A hard crash retains the full window.
          flush(uncertain=false) { checkpoint(uncertain && item.remaining ? 1 : 0) },
        }
      }
      return {
        before(file) { mark.run(item.removed,file.name,job.id,item.projectId) },
        after(file) {
          mark.run(item.removed + 1,null,job.id,item.projectId)
          item.removed++; item.remaining--; item.removedBytes += file.bytes
        },
      }
    },
  }
}
