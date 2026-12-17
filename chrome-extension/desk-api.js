export const deskOrigin = 'http://127.0.0.1:8789'
export const slot = windowId => `publish:${windowId}`

export async function deskRequest(origin, path, body, signal) {
  let response
  try {
    response = await fetch(`${origin}${path}`, body ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal,
    } : { signal })
  } catch {
    throw new Error('无法连接本地工作台，请确认它已启动。')
  }
  let result
  try { result = await response.json() } catch { throw new Error(`工作台未返回 JSON（HTTP ${response.status}）。`) }
  if (!response.ok) throw Object.assign(new Error(result?.error || result?.message || '工作台暂时无法处理这条发布任务。'), { status: response.status, code: result?.code })
  return result
}

// Older extensions kept this specific refusal in session storage. Never retry a cached attempt.
export function watchSkipped(watch) {
  return watch?.watching === false && (watch.status === 'bot_stopped' ||
    watch.message === '无法确认后台核对已登记。发布 Bot已停止，请先启动。')
}

const skipped = { watching: false, status: 'bot_stopped', message: '' }

// Opening the platform and registering its read-only watch have independent outcomes.
export async function registerPublishWatch(origin, { workId, platform }, watchEnabled = true) {
  if (watchEnabled === false) return skipped
  try {
    const result = await deskRequest(origin, '/api/publish-watch', { workId, platform })
    if (typeof result?.watching !== 'boolean' || (result.watching && (!result.taskId || !result.status))) {
      throw new Error('工作台返回的核对任务信息不完整。')
    }
    return { taskId: result.taskId, status: result.status, watching: result.watching,
      message: result.message || (result.watching ? '已安排后台只读核对。' : '未启动后台核对。') }
  } catch (error) {
    if (error.status === 409 && error.code === 'BOT_STOPPED') return skipped
    return { watching: false, message: `无法确认后台核对已登记。${error.message}` }
  }
}

export function fetchDraft(origin, workId, platform, options = {}) {
  const query = new URLSearchParams({ workId, platform })
  if (options.method === 'manual') {
    query.set('method', 'manual')
    if (options.scheduledAt) query.set('scheduledAt', options.scheduledAt)
    if (options.materialKey) query.set('materialKey', options.materialKey)
  }
  return deskRequest(origin, `/api/publish?${query}`)
}
