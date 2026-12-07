export const deskOrigin = 'http://127.0.0.1:8789'
export const slot = windowId => `publish:${windowId}`

export async function deskRequest(origin, path, body) {
  let response
  try {
    response = await fetch(`${origin}${path}`, body ? {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    } : {})
  } catch {
    throw new Error('无法连接本地工作台，请确认它已启动。')
  }
  const result = await response.json()
  if (!response.ok) throw new Error(result.error ?? '工作台暂时无法处理这条发布任务。')
  return result
}

export function fetchDraft(origin, workId, platform) {
  const query = new URLSearchParams({ workId, platform })
  return deskRequest(origin, `/api/publish?${query}`)
}
