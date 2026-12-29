import { DatabaseSync } from 'node:sqlite'

const flagOrder = ['violation', 'limited', 'removed', 'private', 'deleted']
const event = ({ at, flags, evidence }) => ({ at, flags: JSON.parse(flags), evidence })

/** @param {DatabaseSync} db */
export function createMonitorStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS work_monitor (
    key TEXT PRIMARY KEY, flags TEXT NOT NULL DEFAULT '[]', checkedAt TEXT NOT NULL,
    observedAt TEXT NOT NULL DEFAULT '', error TEXT NOT NULL DEFAULT '', evidence TEXT NOT NULL DEFAULT '') ;
    CREATE TABLE IF NOT EXISTS work_monitor_history (
      id INTEGER PRIMARY KEY, key TEXT NOT NULL, at TEXT NOT NULL, flags TEXT NOT NULL,
      evidence TEXT NOT NULL, notify INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS work_monitor_events ON work_monitor_history(key, id DESC)`)
  const current = db.prepare('SELECT flags, checkedAt, observedAt, error, evidence FROM work_monitor WHERE key=?')
  const events = 'SELECT at, flags, evidence FROM work_monitor_history WHERE key=?'
  const history = db.prepare(`${events} ORDER BY id DESC`)
  const recent = db.prepare(`${events} AND notify=1 ORDER BY id DESC LIMIT 10`)
  const check = db.prepare(`INSERT INTO work_monitor(key, checkedAt, error) VALUES(?,?,?)
    ON CONFLICT(key) DO UPDATE SET checkedAt=excluded.checkedAt, error=excluded.error`)
  const observe = db.prepare('UPDATE work_monitor SET flags=?, observedAt=?, evidence=? WHERE key=?')
  const append = db.prepare('INSERT INTO work_monitor_history(key, at, flags, evidence, notify) VALUES(?,?,?,?,?)')

  return {
    get(key) {
      const row = current.get(key)
      if (!row) return { flags: [], checkedAt: '', observedAt: '', error: '', evidence: '', history: [] }
      return { ...row, flags: JSON.parse(row.flags), history: history.all(key).map(event) }
    },
    record(key, { flags, evidence, clear }, at) {
      if (!Array.isArray(flags) || flags.some(flag => !flagOrder.includes(flag))) throw Error('作品监测标记无效')
      const next = JSON.stringify(flagOrder.filter(flag => flags.includes(flag)))
      db.exec('SAVEPOINT record_monitor')
      try {
        check.run(key, at, '')
        const previous = current.get(key)
        // 普通已发布只能证明检查成功，不能证明既有异常已恢复。
        if (flags.length || clear === true || previous.flags === '[]') {
          observe.run(next, at, evidence, key)
          if (!previous.observedAt || previous.flags !== next) {
            append.run(key, at, next, evidence, previous.observedAt || flags.length ? 1 : 0)
          }
        }
        db.exec('RELEASE record_monitor')
      } catch (error) {
        db.exec('ROLLBACK TO record_monitor; RELEASE record_monitor')
        throw error
      }
    },
    fail(key, error, at) { check.run(key, at, String(error?.message ?? error)) },
    notices(key) { return recent.all(key).map(event) },
  }
}
