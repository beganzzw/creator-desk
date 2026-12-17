const home = 'https://channels.weixin.qq.com/platform'
const list = home + '/post/list'
const messages = {
  unavailable: '只读核对不可用，无法确定上传状态。',
  login: '视频号助手要求登录，未核实作品或草稿。',
  mismatch: '视频号身份与任务不符，已停止核对。',
  unknown: '未取得完整匹配证据，不能排除已有上传或本地草稿。',
  published: '标题、正文和话题完全匹配，作品标为已发布。',
  pending: '标题、正文和话题完全匹配，作品处于审核或定时发布状态。',
  draft: '草稿列表中有标题、正文和话题完全匹配的记录。'
}

export function originalStatus(rows, input) {
  if (!Number.isSafeInteger(input.spaceId) || input.spaceId <= 0 || !Array.isArray(rows)) return 'unknown'
  const matches = rows.filter(r => r?.id === input.spaceId)
  if (!matches.length) return 'missing'
  const [row] = matches
  if (matches.length !== 1 || row.profileId !== input.profileId) return 'unknown'
  if (['user', 'agentDelegatedToUser'].includes(row.ownership)) return 'delegated'
  return row.ownership === 'agent' ? 'available' : 'unknown'
}

export function validInput(i) {
  const text = s => typeof s === 'string' && !!s.trim()
  return !!i && [i.taskId, i.account, i.title, i.body].every(text) &&
    /^(?:Default|Profile \d+|[\w-]{1,128})$/.test(i.profileId ?? '') && text(i.profileId) &&
    (i.nativeId == null || (text(i.nativeId) && /^[\w-]{1,128}$/.test(i.nativeId))) &&
    (typeof i.topics === 'string' || (Array.isArray(i.topics) && i.topics.every(text)))
}

export function resultFor(profileId, outcome = 'unavailable', original = 'unknown', identity, draftEntry = false) {
  // post/list cannot certify browser-local drafts or an in-progress editor upload.
  // It also need not expose all review/scheduled items. Never infer clear here.
  const detail = messages[outcome] + (outcome === 'unknown' ? (draftEntry
    ? '作品管理可见草稿入口，未核实本地草稿。' : '未核实作品管理中的草稿入口。') : '')
  return { outcome, detail, original, coverage: { works: false, drafts: false },
    ...(identity && { identity }), profileId }
}

function readHome(expected) {
  if (location.origin !== 'https://channels.weixin.qq.com') return null
  if (document.querySelector('.login-view .login-qrcode-wrap') || /\/login\/?$/.test(location.pathname)) return 'login'
  if (location.origin + location.pathname.replace(/\/$/, '') !== expected) return null
  const heads = [...document.querySelectorAll('.finder-info-container h2.finder-nickname')].filter(e => e.checkVisibility({ visibilityProperty: true }))
  if (heads.length !== 1) return null
  const name = heads[0].innerText.trim()
  const nativeId = heads[0].closest('.finder-info-container').querySelector('.finder-uniq-id-wrap')?.innerText.match(/^\s*视频号\s*ID\s*[:：]\s*([\w-]{1,128})\s*$/u)?.[1]
  return nativeId && name ? { nativeId, name } : null
}

// Runs inside the page. Return only aggregate signals, never other posts or URLs.
export function inspectList({ title, body, topics, section }) {
  if (location.origin !== 'https://channels.weixin.qq.com') return null
  if (document.querySelector('.login-view .login-qrcode-wrap') || /\/login\/?$/.test(location.pathname)) return 'login'
  if (location.pathname !== '/platform/post/list') return null
  const all = (root, selector) => [...root.querySelectorAll(selector)]
  const norm = s => (s || '').replace(/\r\n?/g, '\n').trim()
  const text = e => norm(e?.innerText ?? e?.textContent)
  const roots = all(document, 'wujie-app').map(e => e.shadowRoot).filter(r => r?.querySelector('.weui-desktop-tab__nav_current'))
  const frames = all(document, 'iframe').map(f => f.contentDocument).filter(d => d?.location.origin === location.origin && d.location.pathname === '/micro/content/post/list')
  if (roots.length > 1 || frames.length > 1) return null
  const root = roots[0] || frames[0] || document
  const active = all(root, '.weui-desktop-tab__nav_current')
  const label = e => text(e).replace(/\s*[（(]\d+[)）]$/, '')
  if (active.length !== 1 || label(active[0]) !== section) return null
  const tabs = all(root, '.weui-desktop-tab__nav').map(text).filter(t => /^(?:已发布|审核中|定时发布|草稿|草稿箱|本地草稿)(?:\s*[（(]\d+[)）])?$/.test(t))
  const hits = []
  const tags = norm(Array.isArray(topics) ? topics.join(' ') : topics).replace(/\s+/gu, ' ')
  for (const row of all(root, '.post-list-body .post-feed-item, .draft-list-body .draft-item')) {
    const one = selector => {
      const fields = all(row, selector)
      return fields.length === 1 ? text(fields[0]) : ''
    }
    const short = one('.post-short-title, .short-title, .shortTitle')
    const caption = one('.center-info .post-title, .post-description, .draft-description')
    const separate = one('.post-topics, .draft-topics')
    if (!norm(title) || !norm(body) || short !== norm(title)) continue
    if (separate || !tags) {
      if (caption !== norm(body) || separate.replace(/\s+/gu, ' ') !== tags) continue
    } else if (!caption.startsWith(norm(body)) || !/^\s/u.test(caption.slice(norm(body).length)) ||
      norm(caption.slice(norm(body).length)).replace(/\s+/gu, ' ') !== tags) continue
    const statuses = all(row, '.post-status, .status-label, .feed-status, .draft-status')
    if (statuses.length > 1 || all(row, '.post-topics, .draft-topics').length > 1) continue
    const status = statuses.length ? text(statuses[0]) : section
    if (status === '已发布') hits.push('published')
    else if (['审核中','待审核','定时发布','待发布（定时）','已定时'].includes(status)) hits.push('pending')
    else if (['草稿','草稿箱','本地草稿'].includes(status)) hits.push('draft')
    else hits.push('unknown')
  }
  return { tabs, hits, ready: !!root.querySelector('.post-feed-item, .draft-item, .empty, .empty-tip') || /[（(]0[)）]$/.test(text(active[0])) }
}

async function observe(page, fn, args) {
  for (let n = 0; n < 20; n++) {
    const value = await page.evaluate(fn, args)
    if (value && value.ready !== false) return value
    if (n === 19) return value
    await new Promise(resolve => setTimeout(resolve, 400))
  }
}

export async function probePage(page, input) {
  const result = (outcome, identity, draftEntry) => resultFor(input.profileId, outcome, 'unknown', identity, draftEntry)
  const identify = async () => {
    await page.goto(home)
    return observe(page, readHome, home)
  }
  const first = await identify()
  if (!first || first === 'login') return result(first || 'unavailable')
  if (first.name !== input.account || (input.nativeId && first.nativeId !== input.nativeId)) return result('mismatch')
  const identity = { nativeType: 'channels.finder', nativeId: first.nativeId, name: first.name }
  await page.goto(list)
  const { title, body, topics } = input
  const scan = section => observe(page, inspectList, { title, body, topics, section })
  const initial = await scan('视频')
  if (initial === 'login') return result('login')
  const hits = new Set(initial?.hits)
  const draftEntry = initial?.tabs.some(t => t.includes('草稿')) || false
  for (const tab of new Set(initial?.tabs)) {
    const current = new URL(await page.url())
    if (current.origin + current.pathname !== list) break
    // Only list navigation tabs, never a post, draft editor, or publish button.
    const selector = `.weui-desktop-tab__nav:text-is("${tab.replace(/\s+/gu, ' ')}")`
    const eligible = await page.evaluate(name => {
      const roots = [document, ...[...document.querySelectorAll('wujie-app')].map(e => e.shadowRoot).filter(Boolean)]
      if (location.origin !== 'https://channels.weixin.qq.com' || location.pathname !== '/platform/post/list') return false
      const matches = roots.flatMap(r => [...r.querySelectorAll('.weui-desktop-tab__nav')]).filter(e =>
        e.innerText.trim() === name && e.checkVisibility())
      if (matches.length !== 1 || matches[0].closest('form,button,.post-feed-item,.draft-item')) return false
      return !!matches[0].parentElement?.querySelector(':scope > .weui-desktop-tab__nav_current')
    }, tab)
    if (!eligible) continue
    await page.click(selector, { label: '查看内容列表分类' })
    const view = await scan(tab.replace(/\s*[（(]\d+[)）]$/, ''))
    if (view === 'login') return result('login')
    for (const hit of view?.hits || []) hits.add(hit)
  }
  const last = await identify()
  if (!last || last === 'login') return result(last || 'unavailable')
  if (first.nativeId !== last.nativeId || first.name !== last.name) return result('mismatch')
  return result(hits.size === 1 ? [...hits][0] : 'unknown', identity, draftEntry)
}

export async function runRecovery(input, runtime = globalThis) {
  if (!validInput(input)) return resultFor('')
  const { profileId } = input
  let original = 'unknown', space, answer
  const failed = () => resultFor(profileId, 'unavailable', original)
  try {
    const before = await runtime.listTaskSpaces()
    original = originalStatus(before, input)
    if (!(await runtime.profiles()).some(p => p.id === profileId)) return failed()
    const created = await runtime.taskSpace(`Channels recovery ${crypto.randomUUID()}`, { profileId })
    if (!Number.isSafeInteger(created.spaceId) || String(created.spaceId) === String(input.spaceId) || before.some(s => s.id === created.spaceId)) return failed()
    space = created
    const verify = async () => {
      const rows = (await runtime.listTaskSpaces()).filter(r => r.id === space.spaceId)
      if (rows.length !== 1 || rows[0].profileId !== profileId || rows[0].ownership !== 'agent') throw Error()
    }
    await verify()
    answer = await probePage(space.page('p1'), input)
    await verify()
    answer.original = original
  } catch { answer = failed() }
  finally {
    if (space) {
      try { await space.finish({ keep: [] }) } catch { answer = failed() }
    }
  }
  return answer
}

const encoded = new URL(import.meta.url).searchParams.get('job')
if (encoded) {
  const job = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
  console.log('CHANNELS_RECOVERY=' + JSON.stringify(await runRecovery(job)))
}
