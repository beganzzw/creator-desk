import { basePlatform } from './content-key.mjs'
import { beijingDay } from './follower-store.mjs'

const day = 86400000
const midnight = ms => Date.parse(beijingDay(ms) + 'T00:00:00+08:00')
const wall = ms => Number.isFinite(ms) ? new Date(ms + 8 * 3600000).toISOString().slice(0,19).replace('T',' ') : null
const key = (...fields) => JSON.stringify(fields)

export function intervals(age) {
  if (age == null) return [null,14]
  if (age <= 7) return [1,1]
  if (age <= 14) return [3,3]
  if (age <= 30) return [7,7]
  return [14,7]
}

// Compare exact, identically attributed counters only. A changed native work is a new baseline.
function sameCounter(before, after) {
  return !!before?.platformWorkId && ['platformWorkId','account','platform','workId','window','contentType'].every(k => before[k] === after[k]) &&
    before.accountIdentity?.nativeId === after.accountIdentity?.nativeId && before.source?.title === after.source?.title
}

export function surged(before, after, history = []) {
  if (!sameCounter(before, after)) return false
  return ['播放次数','观看次数','观看数','阅读人数','阅读次数','累计下载','累计发送'].some(name => {
    const a = before.metrics?.[name], b = after.metrics?.[name]
    const exact = s => Number.isSafeInteger(s.metrics?.[name]) && s.metrics[name] >= 0 &&
      s.units?.[name] === after.units?.[name] && !s.approximateMetrics?.includes(name)
    const jumped = base => b - base >= Math.max(100, base * 0.5)
    if (!after.units?.[name] || !exact(before) || !exact(after) || !jumped(a)) return false
    // Only consult older readings for a possible playback surge. A recovery
    // must clear the threshold relative to every valid pre-reset reading.
    if (['播放次数','观看次数','观看数'].includes(name)) {
      for (const older of history) {
        if (sameCounter(older, after) && exact(older) && !jumped(older.metrics[name])) return false
      }
    }
    return true
  })
}

export function createCadence(db, instant, followerPlatforms) {
  db.exec(`CREATE TABLE IF NOT EXISTS traffic_wakes(platform TEXT,account TEXT,kind TEXT,at INTEGER NOT NULL,
    PRIMARY KEY(platform,account,kind))`)
  const wake = db.prepare(`INSERT INTO traffic_wakes VALUES(?,?,?,?) ON CONFLICT(platform,account,kind) DO UPDATE SET at=max(at,excluded.at)`)
  const previous = db.prepare('SELECT payload FROM traffic_snapshots WHERE work=? AND platform=? AND account=? AND captured<? ORDER BY captured DESC')
  const priorFans = db.prepare('SELECT total,source,approximate,captured_at FROM traffic_follower_days WHERE platform=? AND account=? AND live=1 ORDER BY date DESC LIMIT 1')
  const history = db.prepare('SELECT * FROM traffic_attempts')
  const fanAttempts = db.prepare('SELECT * FROM traffic_follower_attempts')
  const wakes = db.prepare('SELECT * FROM traffic_wakes')
  const paused = db.prepare('SELECT * FROM traffic_login_blocks')
  function recordWork(snapshot, publishedAt, now) {
    const {workId,platform,account} = snapshot
    const captured = instant(snapshot.capturedAt)
    if (!(captured <= now && captured - instant(publishedAt) >= 7*day)) return
    function* readings() {
      for (const row of previous.iterate(workId, platform, account, captured)) yield JSON.parse(row.payload)
    }
    const history = readings()
    let boost
    try {
      boost = surged(history.next().value, snapshot, history)
    } finally {
      history.return()
    }
    if (boost) wake.run(basePlatform(platform),account,'traffic',captured)
  }
  function recordFans(platform, account, f, now) {
    const old = priorFans.get(platform,account)
    const at = Date.parse(f.capturedAt)
    if (old && at <= now && at > Date.parse(old.captured_at) && !old.approximate && !f.approximate && old.source === f.source &&
        Math.abs(f.total-old.total) >= Math.max(5,old.total * 0.1)) return () => wake.run(platform,account,'fans',at)
  }
  function compute({items, accounts, now, canonical}) {
    const today = midnight(now)
    const groups = new Map()
    function group(platform,account) {
      platform = basePlatform(platform)
      const id = key(platform,account)
      if (!groups.has(id)) groups.set(id,{ platform,account,works:[],lastFans:0,traffic:0,fans:0,needsLogin:false })
      return groups.get(id)
    }
    for (const i of items) if (!i.conflict && i.candidate && !(instant(i.publishedAt)>now)) group(i.platform,i.candidate).works.push(i)
    for (const a of accounts) if (followerPlatforms.has(basePlatform(a.platform)) && a.account) group(a.platform,canonical(a.platform,a.account))
    const find = row => groups.get(key(basePlatform(row.platform),canonical(row.platform,row.account)))
    for (const row of paused.all()) { const g=find(row); if (g) g.needsLogin=true }
    for (const row of wakes.all()) { const g=find(row); if (g) g[row.kind]=Math.max(g[row.kind],row.at) }
    for (const row of fanAttempts.all()) { const g=find(row); if (g) g.lastFans=Math.max(g.lastFans,instant(row.day)) }
    const last = new Map()
    for (const a of history.all()) {
      const id = key(a.platform,canonical(a.platform,a.account),a.work,a.release)
      if (a.attempt<=now) last.set(id,Math.max(last.get(id)||0,a.attempt))
    }
    return [...groups.values()].map(g=>{
      const {platform,account,works,needsLogin} = g
      const latest = works.map(i=>instant(i.publishedAt)).filter(Number.isFinite).reduce((a,b)=>Math.max(a,b),0)
      const age = latest ? (today-midnight(latest))/day : works.length ? Infinity : null
      const boosted = Boolean(works.length && g.traffic && today <= midnight(g.traffic)+3*day)
      const [workDays,fanDays] = intervals(boosted ? 0 : age)
      const followerDays = followerPlatforms.has(platform) ? fanDays : null
      const due = []
      let next = Infinity
      for (const i of works) {
        const attempt = last.get(key(i.platform,account,i.workId,i.publishedAt || ''))
        const when = !attempt || attempt < instant(i.publishedAt) || (g.fans && midnight(g.fans)>midnight(attempt)) ? today : midnight(attempt)+day*workDays
        next = Math.min(next,when)
        if (when<=today && !needsLogin) due.push(i)
      }
      const fanAt = followerDays && (g.lastFans ? g.lastFans+followerDays*day : today)
      return { due, collectFollowers:Boolean(!needsLogin && fanAt && fanAt<=today), view:{platform,account,workDays,followerDays,
        lastPublishedAt:latest ? wall(latest) : null,needsLogin,boosted,
        nextWorkAt:needsLogin ? null : wall(Math.max(today,next)),nextFollowerAt:needsLogin || !fanAt ? null : wall(Math.max(today,fanAt))} }
    })
  }
  return { compute, recordWork, recordFans }
}
