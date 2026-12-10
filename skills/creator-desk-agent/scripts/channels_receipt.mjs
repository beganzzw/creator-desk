// Run inside ego-browser nodejs. Read only the account and matching entries in a new tab.
const params = new URL(import.meta.url).searchParams
const id = params.get('task')
const desk = new URL(params.get('desk'))
if (!/^task-[\da-f]+$/.test(id || '') || !['localhost', '127.0.0.1'].includes(desk.hostname)) throw Error('缺少本机任务上下文')
const response = await fetch(new URL(`/api/agent/tasks/${id}`, desk))
if (!response.ok) throw Error('任务已不可用')
const { task } = await response.json()
if (task.platform !== 'channels' || task.status !== 'awaiting_user') throw Error('当前任务无需核对视频号回执')
const signature = (task.details.materials.body || '').replace(/\s+/g, '').slice(0, 36)
const topics = [...new Set(`${task.details.materials.topics || ''} ${task.details.materials.body || ''}`.match(/#[^\s#]+/g) || [])]
if (signature.length < 12 && topics.length < 2) throw Error('缺少可用于核对的作品正文或话题')

// The first awaiting_user entry after the last running phase is the current handoff.
const result = task.result || {}
const log = Array.isArray(result.log) ? result.log : []
const handoff = log[log.findLastIndex(entry => entry.status !== 'awaiting_user') + 1]
const handoffMin = (result.handedOffAt || handoff?.at || task.updatedAt || '').slice(0, 16)
const binding = result.accountBinding
if ((result.accountProtocol != null && result.accountProtocol !== 1) || (result.accountProtocol === 1 && !binding) ||
    (binding && (binding.version !== 1 || binding.platform !== 'channels' || binding.nativeType !== 'channels.finder' ||
      typeof binding.profileId !== 'string' || !binding.profileId.trim() || typeof binding.nativeId !== 'string' || !binding.nativeId.trim()))) throw Error('账号环境记录不完整')
const names = new Set((binding ? [] : [result.message, handoff?.text]).flatMap(text => {
  const name = text?.trim().match(/^微信视频号\s+([^\r\n]+?)\s+的发布页已填好(?=[。.!！\s]|$)/u)?.[1]
  return name ? [name] : []
}))
for (const value of binding ? [] : [task.details.channel.account, task.details.channel.configuredAccount, result.expectedAccount]) {
  if (value?.trim()) names.add(value.trim())
}
if (!binding && names.size !== 1) throw Error('当前作品无法确认唯一目标视频号账号')
let account = [...names][0]

function parseChannelsTime(block) {
  const m = block.match(/(\d{4})年(\d{2})月(\d{2})日\s+(\d{2}):(\d{2})/)
  return m ? `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}` : ''
}

function collectBlocks(lines, predicate) {
  const found = []
  const seen = new Set()
  for (const [index, line] of lines.entries()) {
    if (!line.trimStart().startsWith('text ')) continue
    const parentIndent = line.search(/\S/) - 4
    let end = index + 1
    while (end < lines.length && lines[end].search(/\S/) > parentIndent) end++
    const block = lines.slice(index, end).filter(item => item.trimStart().startsWith('text ')).map(item => item.trim()).join('\n').slice(0, 2600)
    if (!predicate(line, block) || seen.has(block)) continue
    seen.add(block)
    found.push(block)
  }
  return found
}

const homeUrl = 'https://channels.weixin.qq.com/platform'
const listUrl = homeUrl + '/post/list'
if (binding && !(await profiles()).some(profile => profile.id === binding.profileId)) throw Error('原登录环境不可用')
const space = binding ? await taskSpace(`视频号 receipt ${id} ${Date.now()}`, { profileId: binding.profileId }) : await taskSpace(`视频号 receipt ${id} ${Date.now()}`)
async function verifySpace() {
  if (!binding) return
  const matches = (await listTaskSpaces()).filter(entry => entry.id === space.spaceId)
  if (matches.length !== 1 || matches[0].profileId !== binding.profileId) throw Error('回执空间所属登录环境不符')
}
const page = space.page('p1')
async function confirmProfile() {
  await page.goto(homeUrl)
  for (let i = 0; i < 16; i++) {
    const identity = await page.evaluate(({ homeUrl }) => {
      if (location.origin + location.pathname.replace(/\/$/, '') !== homeUrl) return null
      const headings = [...document.querySelectorAll('.finder-info-container h2.finder-nickname')]
        .filter(el => el.checkVisibility({ visibilityProperty: true }))
      if (headings.length !== 1) return null
      const card = headings[0].closest('.finder-info-container')
      const nativeId = card.querySelector('.finder-uniq-id-wrap')?.innerText.match(/^\s*视频号\s*ID\s*[:：]\s*(\S+)/u)?.[1]
      return nativeId ? { nativeId, name: headings[0].innerText.trim() } : null
    }, { account, homeUrl })
    if (identity) {
      if (!identity.name || (binding ? identity.nativeId !== binding.nativeId : identity.name !== account)) throw Error('视频号原生账号身份与任务不符')
      account = identity.name
      return identity.nativeId
    }
    await new Promise(resolve => setTimeout(resolve, 700))
  }
  throw Error('视频号助手首页尚未显示目标账号的身份信息')
}
try {
  await verifySpace()
  const profileId = await confirmProfile()
  await page.goto(listUrl)
  let records = []
  let matchMode = 'body'
  for (let i = 0; i < 16; i++) {
    const lines = (await page.snapshot({ scope: 'full_page' })).split('\n')
    records = signature.length >= 12 ? collectBlocks(lines, line => line.replace(/\s+/g, '').includes(signature)) : []
    matchMode = 'body'
    if (!records.length && topics.length >= 2) {
      records = collectBlocks(lines, (line, block) => {
        if (!line.includes('#')) return false
        const matchedTopics = topics.filter(tag => block.includes(tag))
        if (matchedTopics.length < 2) return false
        const time = parseChannelsTime(block)
        if (!time) return false
        if (!result.manualPublished && handoffMin && time < handoffMin) return false
        return true
      })
      if (records.length) matchMode = 'topic_fallback'
    }
    if (records.length) break
    await new Promise(resolve => setTimeout(resolve, 700))
  }
  if (records.length) {
    const url = new URL(await page.url())
    if (url.origin + url.pathname !== listUrl || (await confirmProfile()) !== profileId) throw Error('作品列表所属的视频号账号尚未确认')
  }
  await verifySpace()
  console.log(JSON.stringify({ source: '微信视频号助手 → 内容管理 → 视频', account, matchMode, matchingRecords: records,
    ...(binding && { accountIdentity: { nativeType: 'channels.finder', nativeId: profileId, profileId: binding.profileId } }) }))
} finally {
  await space.finish({ keep: [] })
}
