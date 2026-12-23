import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { botProfile, defaultBotProfile, piBotProfile, qualityBotProfile, qualityReport, repairBotProfile, repairReport } from './bot-contracts.mjs'

const digest = value => createHash('sha256').update(value).digest('hex')
const secret = () => randomBytes(32).toString('base64url')
const leaseMs = 15 * 60_000
const conflict = error => ({ errorStatus: 409, error })
const missing = error => ({ errorStatus: 404, error })

export function createBotHandoffs(db, transaction, now = Date.now) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS handoff_bots (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bot_handoffs (
      id TEXT PRIMARY KEY,
      request_id TEXT UNIQUE,
      work_id TEXT NOT NULL,
      bot_id TEXT REFERENCES handoff_bots(id),
      bot_name TEXT NOT NULL,
      platform TEXT NOT NULL,
      instructions TEXT NOT NULL,
      packet TEXT NOT NULL,
      status TEXT NOT NULL,
      result TEXT NOT NULL DEFAULT '',
      lease_hash TEXT,
      lease_until INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bot_profiles (
      bot_id TEXT PRIMARY KEY,
      payload TEXT NOT NULL,
      revision INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS handoff_reports (
      handoff_id TEXT PRIMARY KEY REFERENCES bot_handoffs(id),
      report_json TEXT NOT NULL,
      review_json TEXT
    );
    CREATE INDEX IF NOT EXISTS bot_handoffs_work ON bot_handoffs(work_id, created_at);
    CREATE INDEX IF NOT EXISTS bot_handoffs_inbox ON bot_handoffs(bot_id, status, lease_until);
  `)
  db.prepare('INSERT OR IGNORE INTO handoff_bots VALUES (?, ?, ?, 1, ?)')
    .run('local-quality', '素材质检 Bot', digest(secret()), new Date(now()).toISOString())
  db.prepare('INSERT OR IGNORE INTO handoff_bots VALUES (?, ?, ?, 1, ?)')
    .run('local-repair', '修复 Bot', digest(secret()), new Date(now()).toISOString())
  db.prepare("UPDATE bot_handoffs SET status = 'queued', lease_hash = NULL, lease_until = NULL WHERE bot_id IN ('local-quality', 'local-repair') AND status = 'running'").run()
  const readProfile = db.prepare('SELECT payload, revision FROM bot_profiles WHERE bot_id = ?')
  const writeProfile = db.prepare('INSERT INTO bot_profiles VALUES (?, ?, ?) ON CONFLICT(bot_id) DO UPDATE SET payload=excluded.payload, revision=excluded.revision')
  const readReport = db.prepare('SELECT report_json, review_json FROM handoff_reports WHERE handoff_id = ?')
  const writeReport = db.prepare('INSERT INTO handoff_reports (handoff_id, report_json) VALUES (?, ?)')
  const writeReview = db.prepare('UPDATE handoff_reports SET review_json = ? WHERE handoff_id = ?')
  const listBots = db.prepare('SELECT id, name, enabled, created_at AS createdAt FROM handoff_bots ORDER BY enabled DESC, name, rowid')
  const getBot = db.prepare('SELECT id, name, enabled FROM handoff_bots WHERE id = ?')
  const authorize = db.prepare('SELECT id FROM handoff_bots WHERE token_hash = ? AND enabled = 1')
  const insertBot = db.prepare('INSERT INTO handoff_bots (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)')
  const revokeBot = db.prepare('UPDATE handoff_bots SET enabled = 0 WHERE id = ? AND enabled = 1')
  const listForWork = db.prepare('SELECT * FROM bot_handoffs WHERE work_id = ? ORDER BY created_at DESC, rowid DESC')
  const listAll = db.prepare('SELECT * FROM bot_handoffs ORDER BY updated_at DESC, created_at DESC, rowid DESC')
  const readSummary = db.prepare(`SELECT
    COUNT(CASE WHEN h.status IN ('manual', 'queued', 'running') THEN 1 END) AS activeCount,
    COUNT(CASE WHEN h.status = 'done' AND r.review_json IS NULL AND json_extract(r.report_json, '$.type') = 'media-quality' THEN 1 END) AS awaitingReviewCount
    FROM bot_handoffs h LEFT JOIN handoff_reports r ON r.handoff_id = h.id`)
  const get = db.prepare('SELECT * FROM bot_handoffs WHERE id = ?')
  const byRequest = db.prepare('SELECT * FROM bot_handoffs WHERE request_id = ?')
  const repairOfQuality = db.prepare("SELECT id FROM bot_handoffs WHERE bot_id = 'local-repair' AND json_extract(packet, '$.sourceHandoffId') = ?")
  const insert = db.prepare(`INSERT INTO bot_handoffs (id, request_id, work_id, bot_id, bot_name, platform, instructions, packet, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
  const inbox = db.prepare(`SELECT id FROM bot_handoffs WHERE bot_id = ? AND
    (status = 'queued' OR (status = 'running' AND lease_until <= ?)) ORDER BY created_at, rowid LIMIT 1`)
  const claimJob = db.prepare(`UPDATE bot_handoffs SET status = 'running', lease_hash = ?, lease_until = ?, updated_at = ? WHERE id = ?`)
  const renewJob = db.prepare('UPDATE bot_handoffs SET lease_until = ?, updated_at = ? WHERE id = ?')
  const finishJob = db.prepare('UPDATE bot_handoffs SET status = ?, result = ?, lease_until = NULL, updated_at = ? WHERE id = ?')

  const timestamp = (time = now()) => new Date(time).toISOString()
  function fingerprint(path) {
    const stat = path && statSync(path, { throwIfNoEntry: false })
    return stat?.isFile() ? { size: stat.size, mtimeMs: stat.mtimeMs } : null
  }
  const botProfileOf = id => id === 'local-repair' ? repairBotProfile : id === 'local-quality' ? qualityBotProfile : defaultBotProfile
  const builtIn = id => id === 'local-quality' || id === 'local-repair'
  function profile(id) {
    const stored = readProfile.get(id)
    return { profile: stored ? JSON.parse(stored.payload) : id === 'pi-local' ? piBotProfile : botProfileOf(id),
      profileRevision: stored?.revision ?? 0 }
  }
  const bots = () => listBots.all().map(row => ({ ...row, enabled: Boolean(row.enabled), ...profile(row.id),
    ...(builtIn(row.id) && { builtIn: true }) }))
  function hydrate(row) {
    const packet = JSON.parse(row.packet)
    const saved = readReport.get(row.id)
    return {
      id: row.id, workId: row.work_id, botId: row.bot_id, botName: row.bot_name, platform: row.platform,
      instructions: row.instructions, packet,
      status: row.status === 'running' && row.lease_until <= now() ? 'queued' : row.status,
      result: row.result, createdAt: row.created_at, updatedAt: row.updated_at,
      ...(saved && { report: JSON.parse(saved.report_json), review: saved.review_json && JSON.parse(saved.review_json) }),
      copyText: [
        `# ${packet.work.title}`, `交接编号 ${row.id} · 接手方 ${row.bot_name}`,
        `## 任务\n${row.instructions}`,
        '## 作品和素材\n```json\n' + JSON.stringify(packet, null, 2) + '\n```',
        '完成后回报实际结果。公开发布、登录和登记发布回执由工作台现有流程处理。',
      ].join('\n\n'),
    }
  }
  function reportType(row) {
    const resultType = JSON.parse(row.packet).botProfile?.resultType
    return resultType === 'media-repair' ? 'media-repair' : resultType === 'media-quality' ? 'media-quality' : null
  }
  function checkedReport(row, report) {
    const packet = JSON.parse(row.packet)
    return reportType(row) === 'media-repair' ? repairReport(report, packet.assets) : qualityReport(report, packet.assets)
  }
  function terminal(row, status, result, report) {
    const packet = JSON.parse(row.packet)
    const kind = reportType(row)
    if (status === 'done' && kind && !report) {
      return { errorStatus: 400, error: kind === 'media-repair' ? '此任务须交付结构化修复报告。' : '此任务须交付结构化质检报告。' }
    }
    if (report != null) {
      if (status !== 'done') return { errorStatus: 400, error: kind === 'media-repair' ? '只能在修复完成时交回报告。' : '只能在质检完成时交回报告。' }
      const checked = checkedReport(row, report)
      if (checked.error) return checked
      writeReport.run(row.id, JSON.stringify(checked.value))
    }
    finishJob.run(status, result, timestamp(), row.id)
    return { handoff: hydrate(get.get(row.id)) }
  }
  function replayOf(previous, { workId, botId, platform, sourceHandoffId, key }) {
    if (previous.work_id !== workId || previous.bot_id !== botId || previous.platform !== platform) return false
    const packet = JSON.parse(previous.packet)
    return packet[key] === sourceHandoffId
  }
  function nextProfile(id) {
    const current = profile(id)
    return { ...current.profile, revision: current.profileRevision }
  }

  // Only untouched local queue entries. A lease timeout can display as queued in
  // hydrate(), so use the raw row and re-evaluate inside the cancellation transaction.
  const linked = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='agent_collaboration'")
  function duplicateQuality(id) {
    const row = get.get(id)
    if (!row || row.bot_id !== 'local-quality' || row.status !== 'queued' || row.result ||
        row.lease_hash != null || row.lease_until != null || row.updated_at !== row.created_at ||
        !(now() - Date.parse(row.created_at) >= 7 * 86400000) || readReport.get(id)) return null
    try {
      if (linked.get() && db.prepare('SELECT 1 FROM agent_collaboration WHERE job_id=? OR recheck_id=?').get(id,id)) return null
      const packet = JSON.parse(row.packet)
      if (packet.work.id !== row.work_id || packet.platform?.id !== row.platform || !row.platform ||
          reportType(row) !== 'media-quality' || !packet.assets.some(a => a.role === 'video')) return null
      const prior = listForWork.all(row.work_id).find(r => r.id !== id && r.bot_id === row.bot_id && r.platform === row.platform)
      if (!prior || prior.status !== 'done' || prior.packet !== row.packet || prior.instructions !== row.instructions ||
          !(Date.parse(prior.updated_at) <= Date.parse(row.created_at))) return null
      const saved = readReport.get(prior.id)
      const review = JSON.parse(saved.review_json), report = JSON.parse(saved.report_json)
      if (review?.decision !== 'accepted' || !(Date.parse(review.at) >= Date.parse(prior.updated_at) && Date.parse(review.at) <= now()) ||
          report.type !== 'media-quality' || checkedReport(prior, report).error ||
          report.checks.some(c => c.status === 'failed') || report.issues.some(i => i.severity === 'error')) return null
      for (const asset of packet.assets) {
        const current = fingerprint(asset.path)
        if (!current?.size || current.size !== asset.fingerprint?.size || current.mtimeMs !== asset.fingerprint.mtimeMs) return null
      }
      return { id, workId: row.work_id, acceptedId: prior.id, acceptedAt: review.at,
        key: digest(JSON.stringify([row, prior, saved])) }
    } catch { return null }
  }

  return {
    duplicateQuality,
    cancelDuplicateQuality(id, key) {
      return transaction(() => {
        const match = duplicateQuality(id)
        if (!match || match.key !== key) return conflict('质检任务、验收或素材已变化，请重新扫描。')
        return terminal(get.get(id), 'cancelled', `取消重复排队质检；相同交接已验收：${match.acceptedId}（${match.acceptedAt}）。`)
      })
    },
    bots, profile,
    get(id) { const row = get.get(id); return row && hydrate(row) },
    configure(id, expectedRevision, input) {
      return transaction(() => {
        if (id !== 'pi-local' && !getBot.get(id)) return missing('找不到这个 Bot。')
        const current = profile(id)
        if (expectedRevision !== current.profileRevision) return conflict('职责配置已更新，请刷新后再保存。')
        const checked = botProfile(input)
        if (checked.error) return checked
        if (id === 'pi-local' && checked.value.resultType !== 'text') return { errorStatus: 400, error: '发布 Bot 交付发布页面和交接记录。' }
        if (id === 'local-quality' && checked.value.resultType !== 'media-quality') return { errorStatus: 400, error: '素材质检 Bot 须交付质检报告。' }
        if (id === 'local-repair' && checked.value.resultType !== 'media-repair') return { errorStatus: 400, error: '修复 Bot 须交付修复报告。' }
        writeProfile.run(id, JSON.stringify(checked.value), current.profileRevision + 1)
        return { bots: bots() }
      })
    },
    register(name) {
      const token = secret()
      const id = `bot-${randomUUID()}`
      insertBot.run(id, name, digest(token), timestamp())
      const list = bots()
      return { bots: list, bot: list.find(item => item.id === id), token }
    },
    revoke(id) {
      if (builtIn(id) || id === 'pi-local') return conflict('内置 Bot 不能撤销。')
      if (!getBot.get(id)) return missing('找不到这个 Bot。')
      revokeBot.run(id)
      return { bots: bots() }
    },
    list(workId) { return listForWork.all(workId).map(hydrate) },
    listAll() { return listAll.all().map(hydrate) },
    summary() { return { ...readSummary.get() } },
    create({ workId, botId = null, botName = '临时 Bot', platform = '', instructions, packet, requestId = null }) {
      return transaction(() => {
        const previous = requestId && byRequest.get(requestId)
        if (previous) {
          if (previous.work_id !== workId || previous.bot_id !== botId || previous.platform !== platform ||
              previous.instructions !== instructions || (!botId && previous.bot_name !== botName)) return conflict('本次交接请求已用于其他任务。')
          return { handoff: hydrate(previous) }
        }
        const bot = botId && getBot.get(botId)
        if (botId && !bot?.enabled) return conflict('所选 Bot 已停用，请重新选择。')
        const id = `handoff-${randomUUID()}`
        const at = timestamp()
        const snapshot = botId ? { ...packet, botProfile: { ...profile(botId).profile, revision: profile(botId).profileRevision } } : packet
        insert.run(id, requestId, workId, botId, bot?.name || botName, platform, instructions,
          JSON.stringify(snapshot), botId ? 'queued' : 'manual', at, at)
        return { handoff: hydrate(get.get(id)) }
      })
    },
    // Return IDs only after leases are revoked, so callers can safely abort their local workers.
    cancelLocal(botId, reason = '用户停止 Bot，本次任务已取消。') {
      if (!builtIn(botId)) return []
      return transaction(() => {
        const ids = db.prepare("SELECT id FROM bot_handoffs WHERE bot_id = ? AND status = 'running' ORDER BY rowid").all(botId).map(row => row.id)
        db.prepare(`UPDATE bot_handoffs SET status = 'cancelled', result = ?, lease_hash = NULL,
          lease_until = NULL, updated_at = ? WHERE bot_id = ? AND status = 'running'`).run(reason, timestamp(), botId)
        return ids
      })
    },
    update(id, status, result) {
      return transaction(() => {
        const row = get.get(id)
        if (!row) return missing('找不到这条交接。')
        if (row.status === status && row.result === result) return { handoff: hydrate(row) }
        if (['done', 'failed', 'cancelled'].includes(row.status)) return conflict('交接已经结束。')
        if (row.bot_id && status !== 'cancelled') return conflict('这条交接由接单的 Bot 回填。')
        return terminal(row, status, result)
      })
    },
    review(id, decision, note, stale) {
      return transaction(() => {
        const row = get.get(id)
        const stored = readReport.get(id)
        if (!row || row.status !== 'done' || !stored) return conflict('请先取得本次任务的质检报告。')
        if (JSON.parse(stored.report_json).type === 'media-repair') return conflict('修复结果无需验收，请用修复结果重新质检。')
        if (stale) return conflict('素材已更新，请重新检查最新版本后再验收。')
        const previous = stored.review_json && JSON.parse(stored.review_json)
        if (previous) return previous.decision === decision && previous.note === note ? { handoff: hydrate(row) } : conflict('此报告已验收，请对新版本重新检查。')
        const report = JSON.parse(stored.report_json)
        if (decision === 'accepted' && (report.checks.some(item => item.status === 'failed') || report.issues.some(item => item.severity === 'error'))) {
          return conflict('仍有未通过的质检项，请修正素材后重新检查。')
        }
        if (!note && (decision === 'rejected' || report.checks.some(item => item.status === 'unverified') || report.issues.length)) {
          return { errorStatus: 400, error: '请填写验收意见，说明需人工核对项目的结果或退回原因。' }
        }
        writeReview.run(JSON.stringify({ decision, note, at: timestamp() }), id)
        return { handoff: hydrate(row) }
      })
    },
    startQuality(id) {
      return transaction(() => {
        const row = get.get(id)
        if (!row || row.bot_id !== 'local-quality') return missing('找不到本机素材质检任务。')
        if (row.status !== 'queued') return conflict('这条质检已开始或结束，请刷新记录。')
        const runToken = secret()
        claimJob.run(digest(runToken), now() + 10 * 60_000, timestamp(), id)
        return { handoff: hydrate(get.get(id)), runToken }
      })
    },
    finishQuality(id, runToken, report, error) {
      return transaction(() => {
        const row = get.get(id)
        if (!row || row.status !== 'running' || row.bot_id !== 'local-quality' || row.lease_hash !== digest(runToken)) return conflict('本次质检已取消或结束。')
        return terminal(row, error ? 'failed' : 'done', error || report.summary, report)
      })
    },
    createRepair(qualityHandoffId, requestId = null) {
      return transaction(() => {
        const source = get.get(qualityHandoffId)
        if (!source || source.bot_id !== 'local-quality') return missing('找不到这条素材质检任务。')
        const stored = readReport.get(source.id)
        const report = stored && JSON.parse(stored.report_json)
        if (source.status !== 'done' || !report) return conflict('请先完成素材质检并交回报告。')
        if (!report.issues?.length && !report.checks?.some(item => item.status === 'failed')) {
          return conflict('本次质检没有需要修复的问题，请直接人工验收。')
        }
        const previous = requestId && byRequest.get(requestId)
        if (previous) {
          return replayOf(previous, { workId: source.work_id, botId: 'local-repair', platform: source.platform,
            sourceHandoffId: source.id, key: 'sourceHandoffId' })
            ? { handoff: hydrate(previous) } : conflict('本次修复请求已用于其他任务。')
        }
        if (repairOfQuality.get(source.id)) return conflict('这条质检已有修复任务，请刷新记录。')
        const id = `handoff-${randomUUID()}`
        const at = timestamp()
        const packet = {
          ...JSON.parse(source.packet), sourceHandoffId: source.id, sourceReport: report,
          botProfile: nextProfile('local-repair'),
        }
        insert.run(id, requestId, source.work_id, 'local-repair', getBot.get('local-repair').name, source.platform,
          '根据质检报告修复封面比例和过低音量，输出新素材并保留原素材；其余问题标记为需人工处理。',
          JSON.stringify(packet), 'queued', at, at)
        return { handoff: hydrate(get.get(id)) }
      })
    },
    startRepair(id) {
      return transaction(() => {
        const row = get.get(id)
        if (!row || row.bot_id !== 'local-repair') return missing('找不到本机素材修复任务。')
        if (row.status !== 'queued') return conflict('这条修复已开始或结束，请刷新记录。')
        const runToken = secret()
        claimJob.run(digest(runToken), now() + 10 * 60_000, timestamp(), id)
        return { handoff: hydrate(get.get(id)), runToken }
      })
    },
    finishRepair(id, runToken, report, error) {
      return transaction(() => {
        const row = get.get(id)
        if (!row || row.status !== 'running' || row.bot_id !== 'local-repair' || row.lease_hash !== digest(runToken)) return conflict('本次修复已取消或结束。')
        return terminal(row, error ? 'failed' : 'done', error || report?.summary, report)
      })
    },
    createQualityFromRepair(repairHandoffId, requestId = null) {
      return transaction(() => {
        const source = get.get(repairHandoffId)
        if (!source || source.bot_id !== 'local-repair') return missing('找不到这条素材修复任务。')
        const stored = readReport.get(source.id)
        const repair = stored && JSON.parse(stored.report_json)
        if (source.status !== 'done' || repair?.type !== 'media-repair') return conflict('请先完成修复任务并交回修复报告。')
        const previous = requestId && byRequest.get(requestId)
        if (previous) {
          return replayOf(previous, { workId: source.work_id, botId: 'local-quality', platform: source.platform,
            sourceHandoffId: source.id, key: 'sourceHandoffId' })
            ? { handoff: hydrate(previous) } : conflict('本次质检请求已用于其他任务。')
        }
        const outputs = new Map()
        for (const item of repair.items) if (item.status === 'fixed' && item.output) outputs.set(item.assetIndex, item.output)
        if (!outputs.size) return conflict('本次修复没有产出新素材，请直接人工处理。')
        const packet = JSON.parse(source.packet)
        const assets = []
        for (const [index, asset] of packet.assets.entries()) {
          const output = outputs.get(index)
          if (!output) { assets.push(asset); continue }
          const current = fingerprint(output.path)
          if (!current) return conflict('修复后的素材不可读取，请重新发起修复。')
          assets.push({ ...asset, path: output.path, fingerprint: current })
        }
        const id = `handoff-${randomUUID()}`
        const at = timestamp()
        insert.run(id, requestId, source.work_id, 'local-quality', getBot.get('local-quality').name, source.platform,
          '检查修复后的成片和封面，确认质检问题已解决，其余项目交回人工核对。',
          JSON.stringify({ ...packet, assets, sourceHandoffId: source.id, sourceRepairReport: repair,
            botProfile: nextProfile('local-quality') }), 'queued', at, at)
        return { handoff: hydrate(get.get(id)) }
      })
    },
    worker(action, token, body) {
      return transaction(() => {
        const bot = typeof token === 'string' && /^[\w-]{43}$/.test(token) && authorize.get(digest(token))
        if (!bot) return { errorStatus: 401, error: 'Bot 令牌无效或已停用。' }
        const time = now()
        if (action === 'claim') {
          const job = inbox.get(bot.id, time)
          if (!job) return { handoff: null }
          const leaseToken = secret()
          claimJob.run(digest(leaseToken), time + leaseMs, timestamp(time), job.id)
          return { handoff: hydrate(get.get(job.id)), leaseToken, expiresAt: timestamp(time + leaseMs) }
        }
        const row = get.get(body.id)
        if (!row || row.bot_id !== bot.id || row.lease_hash !== digest(body.leaseToken)) return conflict('这次接单已失效。')
        if (action === 'finish' && row.status === body.status && row.result === body.result) {
          const saved = readReport.get(row.id)
          if ((saved?.report_json ?? null) !== (body.report ? JSON.stringify(checkedReport(row, body.report).value) : null)) return conflict('此任务已回填不同的质检结果。')
          return { handoff: hydrate(row) }
        }
        if (row.status !== 'running' || row.lease_until <= time) return conflict('这次接单已结束或过期。')
        if (action === 'renew') {
          renewJob.run(time + leaseMs, timestamp(time), row.id)
          return { expiresAt: timestamp(time + leaseMs) }
        }
        return terminal(row, body.status, body.result, body.report)
      })
    },
  }
}
