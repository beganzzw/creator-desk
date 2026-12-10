// Run with ego-browser nodejs -e "await import(moduleUrl)".
const studio = 'https://studio.youtube.com'
const unavailable = { reason: 'unavailable' }

function inspectStudio({ studio, listPath }) {
  const route = location.pathname.replace(/\/$/, '')
  if (/^\/sorry(?:\/|$)/.test(route)) return { reason: 'unavailable' }
  if (location.origin === 'https://accounts.google.com') return { reason: 'login' }
  if (location.origin !== studio) return null
  if (/^\/(?:signin|login)(?:\/|$)/i.test(route)) return { reason: 'login' }
  if (!listPath) {
    const channelId = route.match(/^\/channel\/(UC[\w-]{22})$/)?.[1]
    return channelId ? { channelId } : null
  }
  if (route !== listPath) return null

  const shown = selector => [...document.querySelectorAll(selector)].filter(element =>
    element.getClientRects().length && getComputedStyle(element).visibility === 'visible')
  if (shown('ytcp-video-section-content').length !== 1) return null
  const names = new Set(shown('ytcp-navigation-drawer :is(#channel-title, #channel-name, #entity-name)')
    .map(element => element.innerText?.trim())
    .filter(name => name && !/^(?:Your channel|Channel content|我的频道|频道内容)$/i.test(name)))
  if (names.size !== 1) return null
  const [account] = names
  return account.length <= 100 && !/[\r\n]/.test(account) ? { account } : null
}

async function bounded(promise, ms) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(reject, ms, new Error('YouTube account read timed out'))
    })])
  } finally { clearTimeout(timer) }
}

async function openStudio(page, listPath) {
  await bounded(page.goto(studio + (listPath ?? '/'), { timeout: 15_000 }), 16_000)
  const deadline = Date.now() + 8000
  let remaining
  while ((remaining = deadline - Date.now()) > 0) {
    const result = await bounded(page.evaluate(inspectStudio, { studio, listPath }), remaining)
    if (result) return result
    const pause = Math.min(225, deadline - Date.now())
    if (pause > 0) await new Promise(resolve => setTimeout(resolve, pause))
  }
  return unavailable
}

async function run() {
  try {
    const opening = taskSpace(`YouTube bot account ${Date.now()}`)
    let space
    try {
      space = await bounded(opening, 3000)
      const page = space.page('p1')
      const root = await openStudio(page)
      if (root.reason) return root
      const { channelId } = root
      const list = await openStudio(page, `/channel/${channelId}/videos/upload`)
      return list.reason ? list : { channelId, account: list.account }
    } finally {
      if (space) await bounded(space.finish({ keep: [] }), 2500)
      else void opening.then(lateSpace => lateSpace.finish({ keep: [] })).catch(() => {})
    }
  } catch { return unavailable }
}

console.log('YOUTUBE_BOT_ACCOUNT_JSON=' + JSON.stringify(await run()))
