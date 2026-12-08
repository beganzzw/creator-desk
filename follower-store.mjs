// One observation per Beijing day and account. A same-day measurement takes
// precedence over a later reading of the platform's historical chart.
const count = value => Number.isSafeInteger(value) && value >= 0
const label = (s, max) => typeof s === 'string' && s === s.trim() && s.length > 0 && s.length <= max && !/[\u0000-\u001f\u007f]/u.test(s)
const validDate = s => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0, 10) === s
export const beijingDay = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 10)

export function createFollowerStore(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS traffic_follower_days (
    platform TEXT NOT NULL, account TEXT NOT NULL, date TEXT NOT NULL, total INTEGER NOT NULL,
    captured_at TEXT NOT NULL, source TEXT NOT NULL, approximate INTEGER NOT NULL, live INTEGER NOT NULL,
    PRIMARY KEY(platform, account, date))`)
  const upsert = db.prepare(`INSERT INTO traffic_follower_days VALUES(?,?,?,?,?,?,?,?)
    ON CONFLICT(platform,account,date) DO UPDATE SET total=excluded.total, captured_at=excluded.captured_at,
      source=excluded.source, approximate=excluded.approximate, live=excluded.live
    WHERE excluded.live > live OR (excluded.live = live AND excluded.captured_at > captured_at)`)
  const records = db.prepare(`SELECT platform,account,date,total,captured_at AS capturedAt,source,approximate
    FROM traffic_follower_days ORDER BY date DESC,platform,account`)
  return {
    list() { return records.all().map(({ approximate, ...point }) => approximate ? { ...point, approximate: true } : point) },
    save(points) {
      if (!Array.isArray(points)) throw Error('粉丝快照须为数组。')
      db.exec('SAVEPOINT save_followers')
      let changed = 0
      try {
        for (const p of points) {
          if (!p || !label(p.platform, 64) || !label(p.account, 128) || !label(p.source, 512) || !validDate(p.date) || !count(p.total) ||
              (p.approximate !== undefined && typeof p.approximate !== 'boolean') || typeof p.capturedAt !== 'string' ||
              !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/.test(p.capturedAt) ||
              !validDate(p.capturedAt.slice(0, 10))) throw Error('粉丝快照字段无效，采集时间须含时区。')
          const ms = Date.parse(p.capturedAt)
          if (!Number.isFinite(ms) || p.date > beijingDay(ms)) throw Error('粉丝统计日超出采集日。')
          changed += upsert.run(p.platform, p.account, p.date, p.total, new Date(ms).toISOString(), p.source,
            p.approximate ? 1 : 0, p.date === beijingDay(ms) ? 1 : 0).changes
        }
        db.exec('RELEASE save_followers')
        return changed
      } catch (e) {
        db.exec('ROLLBACK TO save_followers; RELEASE save_followers')
        throw e
      }
    },
  }
}
