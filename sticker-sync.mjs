import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { pathToFileURL } from 'node:url'
import { app } from './runtime-paths.mjs'
import { verifiedManageUrl } from './scripts/sticker-albums.mjs'

const sixHours = 6 * 60 * 60_000
const pending = new Set(['uploaded', 'queued', 'review', 'approved'])
const rank = new Map(['pending', 'prepared', 'planned', 'uploaded', 'queued', 'review', 'approved', 'listed'].map((s, i) => [s, i]))
const runFile = promisify(execFile)
const labels = { queued: '待审核', review: '审核中', approved: '审核通过', listed: '已上架' }
const text = (s, max = 200) => typeof s === 'string' && s.trim().length <= max ? s.trim() : ''

// Date precision comes from the platform. A date-only value stays date-only.
function releaseDate(value) {
  const date = text(value).replace('T', ' ')
  if (!/^\d{4}-\d\d-\d\d(?: \d\d:\d\d)?$/.test(date)) return ''
  const full = date.length === 10 ? date + ' 00:00' : date
  const time = Date.parse(full.replace(' ', 'T') + ':00Z')
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 16).replace('T', ' ') === full ? date : ''
}

function datesAgree(a, b) {
  return !a || !b || a === b || ((a.length === 10 || b.length === 10) && a.slice(0, 10) === b.slice(0, 10))
}

async function readPlatform({ account, interactive, login }) {
  const script = pathToFileURL(join(app, 'scripts', 'sticker-platform.mjs'))
  script.searchParams.set('mode', interactive ? 'sync' : 'probe')
  script.searchParams.set('account', account)
  if (login) {
    script.searchParams.set('taskSpaceId', login.taskSpaceId)
    script.searchParams.set('pageLabel', login.pageLabel)
  }
  const executable = process.platform === 'win32' ? 'ego-browser.exe' : 'ego-browser'
  const url = script.href.replaceAll("'", '%27').replaceAll('$', '%24')
  const { stdout, stderr } = await runFile(executable, ['nodejs', '-e', `await import('${url}')`], {
    windowsHide: true, timeout: 120_000, maxBuffer: 2 * 1024 * 1024, encoding: 'utf8',
  })
  const prefix = 'STICKER_PLATFORM_JSON='
  // Windows ego-browser forwards the script console to stderr.
  const lines = [stdout, stderr].flatMap(stream => stream.split(/\r?\n/)).filter(line => line.startsWith(prefix))
  if (lines.length !== 1) throw Error('微信表情平台没有返回唯一的核对结果。')
  return JSON.parse(lines[0].slice(prefix.length))
}

function initialState() {
  return { status: 'idle', mode: null, lastCheckedAt: null, message: '', changes: [], login: null, version: '0', nextAt: 0, report: null }
}

// Older versions kept at most 50 changes, newest first. A later zero-change
// check leaves that list intact. Its newest timestamp still identifies a batch.
function legacyReminderChanges(state) {
  const history = state.changes
  if (!Array.isArray(history) || !history.length) return []
  const count = state.run?.changed ?? (state.status === 'done' ? state.report?.changed : 0)
  const batch = Number.isSafeInteger(count) && count > 0 ? history.slice(0, count) :
    history.filter(change => change?.checkedAt === history[0]?.checkedAt)
  const seen = new Set()
  return batch.filter(change => {
    if (!change || typeof change.workId !== 'string' || !change.workId.trim() || seen.has(change.workId) ||
        typeof change.title !== 'string' || !change.title.trim() || typeof change.checkedAt !== 'string' ||
        !Number.isFinite(Date.parse(change.checkedAt)) || !rank.has(change.from) || typeof change.to !== 'string' ||
        !Object.hasOwn(labels, change.to) || rank.get(change.from) >= rank.get(change.to)) return false
    seen.add(change.workId)
    return true
  }).reverse()
}

export function createStickerSync({ db, catalog, stickerPlans, hasTask, probe = readPlatform, now = Date.now }) {
  db.exec(`CREATE TABLE IF NOT EXISTS sticker_sync_state (id INTEGER PRIMARY KEY CHECK(id = 1), payload TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sticker_sync_sources (work_id TEXT PRIMARY KEY, payload TEXT NOT NULL)`)
  const getState = db.prepare('SELECT payload FROM sticker_sync_state WHERE id = 1')
  const putState = db.prepare('INSERT INTO sticker_sync_state VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET payload = excluded.payload')
  const sources = db.prepare('SELECT payload FROM sticker_sync_sources')
  const putSource = db.prepare('INSERT INTO sticker_sync_sources VALUES (?, ?) ON CONFLICT(work_id) DO UPDATE SET payload = excluded.payload')
  const records = () => sources.all().map(row => JSON.parse(row.payload))
  const read = () => JSON.parse(getState.get()?.payload || 'null') ?? initialState()
  // Table creation and backfill commit together, including an empty migration.
  const insertReminder = atomic(() => {
    const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'sticker_reminders'").get()
    db.exec(`CREATE TABLE IF NOT EXISTS sticker_reminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT, work_id TEXT NOT NULL, title TEXT NOT NULL,
      from_status TEXT NOT NULL, to_status TEXT NOT NULL, checked_at TEXT NOT NULL,
      unread INTEGER NOT NULL DEFAULT 1 CHECK(unread IN (0, 1)));
      CREATE INDEX IF NOT EXISTS sticker_reminders_unread ON sticker_reminders(id) WHERE unread = 1`)
    const insert = db.prepare(`INSERT INTO sticker_reminders (work_id, title, from_status, to_status, checked_at)
      VALUES (?, ?, ?, ?, ?)`)
    if (!exists) {
      for (const change of legacyReminderChanges(read())) insert.run(change.workId, change.title, change.from, change.to, change.checkedAt)
    }
    return insert
  })
  const unreadCount = db.prepare('SELECT count(*) AS count FROM sticker_reminders WHERE unread = 1')
  const unreadItems = db.prepare(`SELECT id, work_id AS workId, title, from_status AS "from", to_status AS "to", checked_at AS checkedAt
    FROM sticker_reminders WHERE unread = 1 ORDER BY id DESC LIMIT 50`)
  const markRead = db.prepare(`UPDATE sticker_reminders SET unread = 0 WHERE unread = 1 AND id IN (SELECT value FROM json_each(?))`)
  let timer
  let stopped = false
  let inFlight = false

  function save(state) {
    state.version = randomUUID()
    putState.run(JSON.stringify(state))
  }

  function publicState({ status, mode, lastCheckedAt, message, changes, login, version, report }) {
    const reminders = { unreadCount: unreadCount.get().count, items: unreadItems.all().map(row => ({ ...row })) }
    return { status, mode, lastCheckedAt, message, changes, login, version, report, reminders }
  }

  function acknowledge(ids) {
    if (!Array.isArray(ids) || !ids.every(id => Number.isSafeInteger(id) && id > 0)) return { error: '请提交已展示提醒的正整数 ID 数组。' }
    return atomic(() => {
      const state = read()
      if (markRead.run(JSON.stringify(ids)).changes) save(state)
      return publicState(state)
    })
  }

  function atomic(fn, readOnly = false) {
    db.exec(readOnly ? 'BEGIN' : 'BEGIN IMMEDIATE')
    try {
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }

  function applySources(works, plans) {
    const locals = new Map(plans.filter(p => p.platform === 'stickers').map(p => [p.workId, p]))
    for (const record of records()) {
      const work = works.get(record.workId)
      if (!work || work.title !== record.title || !Object.hasOwn(labels, record.status)) continue
      const channel = work.channels.stickers ?? {}
      const local = locals.get(work.id)
      const originalPlan = local?.status === record.planStatus && (local?.stickerRevision || '') === (record.planRevision || '')
      if ((local?.account && local.account !== record.account) || (channel.account && channel.account !== record.account) ||
          rank.get(channel.status) > rank.get(record.status) || rank.get(local?.status) > rank.get(record.status) ||
          (channel.status && channel.status !== record.baseStatus && channel.status !== record.status) ||
          (local && local.status !== record.status && !originalPlan) || !datesAgree(channel.publishedAt, record.publishedAt) ||
          !datesAgree(local?.publishedAt, record.publishedAt)) continue
      const note = channel.note?.replace(/^(?:已上传[^·]*|待审核|审核中|审核通过(?:\s*·\s*待上架)?|已上架)\s*(?=·)/, labels[record.status] + ' ')
      work.channels.stickers = { ...channel, status: record.status, account: record.account,
        publishedAt: record.publishedAt || channel.publishedAt || '', ...(note ? { note } : {}),
        stickerSync: { ...record, manageUrl: verifiedManageUrl(record.manageUrl) }, receiptEvidence: `微信表情开放平台「我的表情」 · ${record.account} · ${record.title} · ${labels[record.status]}` }
    }
  }

  // Include every local candidate when detecting duplicate titles, even when a task or status excludes it from this run.
  function inventory() {
    const bindings = new Map(records().map(record => [record.workId, record]))
    const plans = new Map(stickerPlans().map(p => [p.workId, p]))
    return catalog().data.works.filter(w => w.channels.stickers).map(work => {
      const channel = work.channels.stickers
      const binding = bindings.get(work.id)
      const plan = plans.get(work.id)
      const account = channel.account || binding?.account || ''
      const conflict = (binding && (binding.title !== work.title || binding.account !== account)) ||
        (channel.configuredAccount && account !== channel.configuredAccount)
      return { workId: work.id, title: work.title, account, binding, channel, plan,
        busy: Boolean(hasTask(work.id)), conflict,
        fingerprint: createHash('sha256').update(JSON.stringify([work.title, work.series, channel, plan])).digest('hex') }
    })
  }

  function groupsFor(mode) {
    const groups = new Map()
    let skipped = 0, unbound = 0
    for (const item of inventory()) {
      if (mode === 'automatic' && !pending.has(item.channel.status)) continue
      if (!item.account) { unbound++; continue }
      if (item.busy || item.conflict || item.channel.status === 'skipped') { skipped++; continue }
      if (!groups.has(item.account)) groups.set(item.account, { account: item.account, items: [] })
      groups.get(item.account).items.push({ workId: item.workId, fingerprint: item.fingerprint })
    }
    return { groups: [...groups.values()], skipped, unbound }
  }

  function applyGroup(group, reply, checkedAt, state) {
    const account = text(reply.account, 100)
    if (!group.account || account !== group.account || reply.complete !== true || !Array.isArray(reply.albums)) return 0
    const all = inventory()
    const byId = new Map(all.map(item => [item.workId, item]))
    let checked = 0
    for (const original of group.items) {
      const item = byId.get(original.workId)
      if (!item || item.busy || item.conflict || item.account !== group.account || original.fingerprint !== item.fingerprint) continue
      const { binding, channel, plan } = item
      const matches = reply.albums.filter(row => row?.name === item.title)
      const duplicateLocal = all.some(other => other !== item && other.title === item.title && (!other.account || other.account === account))
      if (matches.length !== 1 || duplicateLocal) {
        if (state.run.unmatchedTitles.length < 20 && !state.run.unmatchedTitles.includes(item.title)) state.run.unmatchedTitles.push(item.title)
        continue
      }
      const album = matches[0]
      const status = album.status
      if ((album.account && album.account !== account) || typeof status !== 'string' || !Object.hasOwn(labels, status) || !rank.has(channel.status) ||
          rank.get(status) < rank.get(channel.status) || (binding && rank.get(status) < rank.get(binding.status))) continue
      // A previously registered submission may progress. Superseding edits take precedence until the platform agrees.
      if (plan && status !== channel.status && (!pending.has(channel.status) || (binding && !channel.stickerSync))) continue
      const publishedAt = status === 'listed' ? releaseDate(album.publishedAt) : ''
      if ((album.publishedAt && !publishedAt) || !datesAgree(channel.publishedAt, publishedAt) || !datesAgree(binding?.publishedAt, publishedAt)) continue
      const record = { workId: item.workId, title: item.title, account, status, checkedAt, lastUpdated: text(album.lastUpdated) || null,
        manageUrl: verifiedManageUrl(album.manageUrl) || verifiedManageUrl(binding?.manageUrl),
        boundAt: binding?.boundAt || checkedAt, accountSource: binding?.accountSource || (channel.configuredAccount ? 'workspace' : 'local_plan'),
        match: 'account_exact_unique_title', planStatus: plan?.status || null, planRevision: plan?.stickerRevision || '',
        baseStatus: channel.stickerSync?.baseStatus || channel.sourceStatus || channel.status,
        publishedAt: [publishedAt, channel.publishedAt, binding?.publishedAt].filter(Boolean).sort((a, b) => b.length - a.length)[0] || '' }
      putSource.run(item.workId, JSON.stringify(record))
      if (status !== channel.status && status !== binding?.status) {
        insertReminder.run(item.workId, item.title, channel.status, status, checkedAt)
        state.run.changed++
        state.changes.unshift({ workId: item.workId, title: item.title, from: channel.status, to: status, checkedAt })
      }
      checked++
    }
    state.changes = state.changes.slice(0, 50)
    return checked
  }

  function finish(state, status, message) {
    state.status = status
    state.message = message
    state.login = null
    delete state.run
    save(state)
  }

  async function execute(id) {
    inFlight = true
    try {
      for (;;) {
        const current = read()
        if (current.run?.id !== id || current.status !== 'running') return
        const group = current.run.groups[0]
        const interactive = current.mode === 'manual'
        let reply
        try { reply = await probe({ account: group.account, interactive, login: current.login }) }
        catch { reply = { status: 'error' } }
        const again = atomic(() => {
          const state = read()
          if (state.run?.id !== id || state.status !== 'running') return false
          const currentGroup = state.run.groups[0]
          if (reply?.status === 'login_required' && !interactive && state.mode === 'manual') return true
          if (reply?.status === 'awaiting_login') {
            if (state.mode === 'manual' && Number.isSafeInteger(reply.taskSpaceId) && reply.taskSpaceId > 0 && /^p\d+$/.test(reply.pageLabel) &&
                (!state.login || (state.login.taskSpaceId === reply.taskSpaceId && state.login.pageLabel === reply.pageLabel))) {
              state.status = 'awaiting_login'
              state.login = { account: group.account, taskSpaceId: reply.taskSpaceId, pageLabel: reply.pageLabel }
              state.message = '请在保留的微信表情平台页面完成登录，再继续核对。'
              save(state)
              return false
            }
            state.run.errors++
            state.run.skipped += currentGroup.items.length
          } else if (reply?.status === 'ok' && reply.account === group.account && Array.isArray(reply.albums)) {
            const checkedAt = new Date(now()).toISOString()
            const checked = applyGroup(currentGroup, reply, checkedAt, state)
            state.run.checked += checked
            state.run.skipped += currentGroup.items.length - checked
            if (reply.complete !== true) state.run.partial++
            if (checked > 0) state.lastCheckedAt = checkedAt
          } else if (reply?.status === 'login_required') {
            // All groups use this browser profile. One explicit manual start can open a login page.
            state.run.loginRequired = true
            state.run.skipped += state.run.groups.reduce((n, g) => n + g.items.length, 0)
            state.run.groups.length = 1
          } else {
            state.run.errors++
            state.run.skipped += currentGroup.items.length
          }
          state.login = null
          state.run.groups.shift()
          if (state.run.groups.length) {
            state.run.leaseUntil = now() + 5 * 60_000
            save(state)
            return true
          }
          const { checked, skipped, changed, partial, unbound, errors, loginRequired, unmatchedTitles } = state.run
          state.report = { checked, changed, skipped, partial, unbound, errors, loginRequired, unmatchedTitles }
          const message = `已核对 ${checked} 张专辑，状态变化 ${changed} 张，${skipped} 张保留原记录。` +
            (unbound ? `另有 ${unbound} 张缺少已确认的平台账号。` : '') + (partial ? '平台列表不完整，请稍后重试。' : '') +
            (errors ? `有 ${errors} 组账号未能核实。` : '') + (loginRequired ? '请手动开始同步并登录微信表情平台。' : '') +
            (unmatchedTitles.length ? `请核对未找到或重名的专辑：${unmatchedTitles.slice(0, 4).join('、')}。` : '')
          finish(state, errors || partial || loginRequired ? 'failed' : 'done', message)
          return false
        })
        if (!again) return
      }
    } catch {
      atomic(() => {
        const state = read()
        if (state.run?.id === id) finish(state, 'failed', '未能读取微信表情平台，请检查浏览器后重试。')
      })
    } finally {
      inFlight = false
    }
  }

  function request(action = 'start', mode = 'manual') {
    let id
    const result = atomic(() => {
      const state = read()
      if (state.status === 'running' && state.run.leaseUntil > now()) {
        // An explicit full check can reuse the outstanding account list, including its non-pending rows.
        if (mode === 'manual' && action === 'start' && state.mode === 'automatic') {
          const full = groupsFor('manual')
          const seen = new Set(state.run.workIds)
          for (const group of full.groups) {
            const additions = group.items.filter(item => !seen.has(item.workId))
            if (!additions.length) continue
            const existing = state.run.groups.find(existing => existing.account === group.account)
            if (existing) existing.items.push(...additions)
            else state.run.groups.push({ account: group.account, items: additions })
          }
          state.mode = 'manual'
          state.run.unbound = full.unbound
          save(state)
        }
        return publicState(state)
      }
      if (state.status === 'running') finish(state, 'failed', '上次核对已中断，可重新核对。')
      if (stopped || (mode === 'automatic' && (state.nextAt > now() || state.status === 'awaiting_login'))) return publicState(state)
      if (action === 'resume' && state.status !== 'awaiting_login') return { ...publicState(state), error: '当前没有等待登录的专辑核对。' }
      if (action !== 'resume' && state.status === 'awaiting_login') return publicState(state)
      if (action !== 'resume') {
        const { groups, skipped, unbound } = groupsFor(mode)
        const counts = { checked: 0, changed: 0, skipped, unbound, partial: 0, errors: 0, loginRequired: false, unmatchedTitles: [] }
        state.nextAt = now() + sixHours
        if (!groups.length) {
          if (mode === 'manual') {
            state.mode = mode
            state.report = counts
            finish(state, 'done', unbound ? `${unbound} 张专辑缺少已确认的平台账号，请登记艺术家名称后重试。` : '当前没有可核对的微信表情专辑。')
          } else putState.run(JSON.stringify(state))
          return publicState(state)
        }
        state.mode = mode
        state.run = { groups, workIds: groups.flatMap(g => g.items.map(item => item.workId)), ...counts }
      }
      id = randomUUID()
      state.run.id = id
      state.run.leaseUntil = now() + 5 * 60_000
      state.status = 'running'
      state.message = '正在核对微信表情专辑。'
      save(state)
      return publicState(state)
    })
    if (id) void execute(id)
    return result
  }

  return {
    applySources, acknowledge, state: () => atomic(() => publicState(read()), true), request,
    active() {
      const state = read()
      return inFlight || (state.status === 'running' && state.run.leaseUntil > now())
    },
    start() {
      function tick() {
        if (stopped) return
        try { request('start', 'automatic') } catch (error) { console.error('微信表情专辑定时核对失败', error.message) }
        const state = read()
        const delay = state.status === 'running' ? state.run.leaseUntil - now() : state.nextAt - now()
        timer = setTimeout(tick, Math.min(sixHours, Math.max(60_000, delay))).unref()
      }
      timer = setTimeout(tick, 1000).unref()
    },
    stop() { stopped = true; clearTimeout(timer) },
  }
}
