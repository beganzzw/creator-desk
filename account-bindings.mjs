import { randomUUID } from 'node:crypto'

export const accountBindingPlatforms = ['douyin', 'bilibili', 'xhs', 'youtube', 'channels', 'wechat', 'kuaishou', 'zhihu']
const nativeTypes = { douyin: 'douyin.uid', bilibili: 'bilibili.mid', xhs: 'xhs.user', youtube: 'youtube.channel', channels: 'channels.finder', wechat: 'wechat.original', kuaishou: 'kuaishou.user', zhihu: 'zhihu.user' }
const valueText = (value, max = 128) => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/u.test(value)
const failure = (error, errorStatus = 409) => ({ error, errorStatus })

export function validAccountIdentity(platform, identity) {
  if (!Object.hasOwn(nativeTypes, platform) || !identity || identity.nativeType !== nativeTypes[platform] || !valueText(identity.nativeId, 128)) return false
  const patterns = { douyin: /^[1-9]\d{0,19}$/, bilibili: /^[1-9]\d{0,19}$/, xhs: /^[a-f\d]{24}$/i, youtube: /^UC[\w-]{22}$/, wechat: /^gh_[\w-]{1,100}$/ }
  return !patterns[platform] || patterns[platform].test(identity.nativeId)
}

export function validAccountBinding(binding, platform) {
  return binding?.version === 1 && binding.platform === platform && valueText(binding.id) && valueText(binding.account) &&
    valueText(binding.profileId) && valueText(binding.profileName) && valueText(binding.displayName) &&
    Number.isSafeInteger(binding.revision) && binding.revision > 0 && valueText(binding.verifiedAt) && validAccountIdentity(platform, binding)
}

export function receiptIdentityProblem(binding, platform, identity) {
  if (!validAccountBinding(binding, platform)) return '任务的账号环境记录不完整，不能自动执行。'
  if (!identity || typeof identity !== 'object' || Array.isArray(identity) || Object.keys(identity).some(key => !['nativeType', 'nativeId', 'profileId'].includes(key)) ||
      identity.nativeType !== binding.nativeType || identity.nativeId !== binding.nativeId || identity.profileId !== binding.profileId) {
    return '回执账号身份或登录环境与本任务不一致。'
  }
  return ''
}

export const browserSessionMessages = {
  login_required: '请在交还的登录环境中完成平台登录，再重新核对。',
  account_mismatch: '登录环境中的实际账号与任务绑定账号不一致，请切回原账号后重试。',
  account_unverified: '暂时无法读取平台账号身份，请核对平台页面后重试。',
  profile_unavailable: '原登录环境已不可用，请在 Ego Lite 恢复该环境后重试。',
  profile_mismatch: '原页面所属登录环境与任务不一致，已停止操作。',
  profile_unverified: '无法确认页面所属登录环境，已停止操作。',
  space_unavailable: '原浏览器空间已不存在，不能新建上传流程。',
  page_unavailable: '原页签已不存在，不能新建上传流程。',
  unsupported_platform: '该平台暂时无法核实原生账号身份。',
  browser_timeout: '读取登录环境超时，请核对浏览器后重试。',
  browser_unavailable: '无法连接 Ego Lite，请打开浏览器后重试。',
  reader_unavailable: '无法启动 Ego Lite，请检查本机浏览器安装。',
  profiles_unavailable: '无法读取 Ego Lite 登录环境，请打开浏览器后重试。',
  task_space_unavailable: '原浏览器空间已不存在，不能新建上传流程。',
  task_space_profile_mismatch: '原页面所属登录环境与任务不一致，已停止操作。',
  task_space_profile_unverified: '无法确认原页面所属登录环境，已停止操作。',
  resume_page_missing: '原页签已不存在，不能新建上传流程。',
  task_space_required: '任务已有浏览器空间，请先核对原页面位置。',
  browser_control_required: '浏览器控制权已交给你，请核对原页面后继续。',
  login_handoff_failed: '登录页交还未完成，请先核对原浏览器空间。',
  browser_error: '读取平台页面失败，请检查 Ego Lite 浏览器后重试。',
  cleanup_failed: '核对空间未能正常结束，请核对浏览器后重试。',
  unverified_result: '未取得有效的账号核验结果，请核对浏览器后重试。',
}
export function browserSessionProblem(info) {
  return browserSessionMessages[info?.reason || info?.error] || '无法核实本次任务的登录环境和账号，请核对浏览器后重试。'
}

// Browser observations are obtained outside SQLite transactions. Only verified, bounded
// identity data enters this store; an API client cannot supply an attestation.
export function createAccountBindings(db, now) {
  db.exec(`CREATE TABLE IF NOT EXISTS desk_account_bindings (
    id TEXT PRIMARY KEY, platform TEXT NOT NULL, account TEXT NOT NULL,
    profile_id TEXT NOT NULL, native_id TEXT NOT NULL, payload TEXT NOT NULL CHECK(json_valid(payload)),
    UNIQUE(platform, account), UNIQUE(platform, profile_id), UNIQUE(platform, native_id)
  );
  CREATE TABLE IF NOT EXISTS desk_account_identities (
    platform TEXT NOT NULL, account TEXT NOT NULL, native_type TEXT NOT NULL, native_id TEXT NOT NULL,
    PRIMARY KEY(platform, account, native_type, native_id)
  );
  INSERT OR IGNORE INTO desk_account_identities
    SELECT platform, account, json_extract(payload,'$.nativeType'), native_id FROM desk_account_bindings
    WHERE json_type(payload,'$.nativeType')='text'`)
  const all = db.prepare('SELECT payload FROM desk_account_bindings ORDER BY platform, account')
  const read = db.prepare('SELECT payload FROM desk_account_bindings WHERE id = ?')
  const byAccount = db.prepare('SELECT payload FROM desk_account_bindings WHERE platform = ? AND account = ?')
  const upsert = db.prepare(`INSERT INTO desk_account_bindings VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET account=excluded.account,profile_id=excluded.profile_id,native_id=excluded.native_id,payload=excluded.payload`)
  const remove = db.prepare('DELETE FROM desk_account_bindings WHERE id = ?')
  const remember = db.prepare('INSERT OR IGNORE INTO desk_account_identities VALUES (?, ?, ?, ?)')
  const identities = db.prepare('SELECT platform,account,native_type AS nativeType,native_id AS nativeId FROM desk_account_identities')
  const parse = row => row ? JSON.parse(row.payload) : null
  const list = () => all.all().map(parse)
  const get = id => parse(read.get(id))
  const forAccount = (platform, account) => parse(byAccount.get(platform, account))
  return {
    list, get, forAccount,
    forIdentity(platform, identity) {
      if (!validAccountIdentity(platform, identity)) return null
      return list().find(binding => binding.platform === platform && binding.nativeType === identity.nativeType && binding.nativeId === identity.nativeId) ?? null
    },
    knownIdentity(platform, account) {
      const known = identities.all().filter(row => row.platform === platform && row.account === account)
      return known.length === 1 ? known[0] : null
    },
    save({ platform, account, profile, identity, expectedRevision }) {
      if (!accountBindingPlatforms.includes(platform) || !valueText(account) || !valueText(profile?.id) || !valueText(profile?.name) ||
          !valueText(identity?.name) || !validAccountIdentity(platform, identity)) return failure('没有取得可验证的账号身份。', 400)
      const previous = forAccount(platform, account)
      if (expectedRevision !== (previous?.revision ?? null)) return failure('账号环境已在其他位置更改，请刷新后重试。')
      if (previous && (previous.nativeType !== identity.nativeType || previous.nativeId !== identity.nativeId)) {
        return failure('该名称已绑定另一个真实账号，请核对账号名称。')
      }
      const conflict = list().find(binding => binding.platform === platform && binding.id !== previous?.id &&
        (binding.profileId === profile.id || binding.nativeId === identity.nativeId))
      if (conflict) return failure(conflict.profileId === profile.id ? `此登录环境已绑定「${conflict.account}」，同平台的不同账号须使用独立环境。` : `此真实账号已绑定「${conflict.account}」，请先核对名称归属。`)
      const binding = { version: 1, id: previous?.id || `account-${randomUUID()}`, platform, account,
        profileId: profile.id, profileName: profile.name, nativeType: identity.nativeType, nativeId: identity.nativeId,
        displayName: identity.name, verifiedAt: now(), revision: (previous?.revision || 0) + 1 }
      upsert.run(binding.id, platform, account, binding.profileId, binding.nativeId, JSON.stringify(binding))
      remember.run(platform, account, binding.nativeType, binding.nativeId)
      return { binding }
    },
    unbind(platform, account, expectedRevision) {
      const previous = forAccount(platform, account)
      if (!previous) return failure('这个账号尚未绑定登录环境。', 404)
      if (previous.revision !== expectedRevision) return failure('账号环境已在其他位置更改，请刷新后重试。')
      remove.run(previous.id)
      return { removed: previous.id }
    },
    mergeProblem(platform, accounts) {
      const bindings = list().filter(binding => binding.platform === platform && accounts.includes(binding.account))
      const known = new Set(identities.all().filter(row => row.platform === platform && accounts.includes(row.account)).map(row => JSON.stringify([row.nativeType, row.nativeId])))
      return bindings.length > 1 || known.size > 1 ? '所选名称已核实为不同真实账号或各有登录环境，不能合并。' : ''
    },
    rename(platform, accounts, canonical) {
      for (const identity of identities.all().filter(row => row.platform === platform && accounts.includes(row.account))) remember.run(platform, canonical, identity.nativeType, identity.nativeId)
      const binding = list().find(row => row.platform === platform && accounts.includes(row.account))
      if (!binding || binding.account === canonical) return
      const updated = { ...binding, account: canonical, revision: binding.revision + 1 }
      upsert.run(binding.id, platform, canonical, binding.profileId, binding.nativeId, JSON.stringify(updated))
    },
    select(platform, selection, channel, resolve) {
      const available = list().filter(row => row.platform === platform)
      if (!selection) {
        if (available.length) return failure('请选择已绑定登录环境的目标账号。')
        return { binding: null }
      }
      const binding = get(selection.id)
      if (!binding || binding.platform !== platform || selection.revision !== binding.revision || !validAccountBinding(binding, platform)) {
        return failure('目标账号或登录环境已更改，请重新选择。')
      }
      const configured = [channel?.account, channel?.configuredAccount].filter(Boolean).map(value => resolve(platform, value))
      const known = channel?.accountIdentity
      if (known ? (!validAccountIdentity(platform, known) || known.nativeType !== binding.nativeType || known.nativeId !== binding.nativeId)
        : configured.some(account => account !== binding.account)) return failure('所选目标账号与作品登记的账号不一致，请先核对作品计划。')
      return { binding: { ...binding } }
    },
  }
}
