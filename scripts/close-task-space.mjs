// Run inside ego-browser nodejs. Close finished agent-created publishing or receipt spaces safely.
// Ego Lite's finish({ keep: [] }) protects user-created and unmanaged tabs automatically.
const params = new URL(import.meta.url).searchParams
const rawSpace = params.get('space') || ''
const spaceId = /^\d+$/.test(rawSpace) ? Number(rawSpace) : 0
const receiptTask = /^task-[\da-f]+$/i.test(params.get('receiptTask') || '') ? params.get('receiptTask') : ''

const preparationTask = /^task-[\da-f]+$/i.test(params.get('preparationTask') || '') ? params.get('preparationTask') : ''
const profileId = params.get('profile') || ''
const preparationAttempt = /^[\da-f-]{36}$/i.test(params.get('preparationAttempt') || '') ? params.get('preparationAttempt') : ''
if (!spaceId && !receiptTask && !(preparationTask && preparationAttempt && profileId)) {
  console.log('CLOSE_TASK_SPACE_JSON=' + JSON.stringify({ closed: [], skipped: [] }))
  process.exit(0)
}

const isReceiptSpace = (name) => Boolean(receiptTask && typeof name === 'string' && name.includes(receiptTask) && /(?:receipt|回执)/i.test(name))
const isPreparationSpace = name => Boolean(preparationTask && preparationAttempt && profileId && typeof name === 'string' &&
  (name.startsWith(`风筝发布 ${preparationTask} `) || name.startsWith(`风筝账号核验 ${preparationTask} `) ||
   name.startsWith(`洞察发布 ${preparationTask} `) || name.startsWith(`洞察账号核验 ${preparationTask} `)) && name.split(' ').includes(preparationAttempt))

const spaces = await listTaskSpaces()
const closed = []
const skipped = []

for (const entry of spaces) {
  const matchOriginal = spaceId > 0 && entry.id === spaceId
  const matchReceipt = isReceiptSpace(entry.name)
  const matchPreparation = isPreparationSpace(entry.name)
  if (!matchOriginal && !matchReceipt && !matchPreparation) continue
  if (profileId && entry.profileId !== profileId) { skipped.push({ id: entry.id, reason: 'profile_mismatch' }); continue }
  if (entry.createdBy !== 'agent') {
    skipped.push({ id: entry.id, reason: 'not_agent_space' })
    continue
  }
  try {
    const task = entry.ownership === 'agentDelegatedToUser'
      ? await takeOverTaskSpace(entry.id)
      : entry.ownership === 'user'
        ? await claimTaskSpace(entry.id)
        : await taskSpace(entry.id)
    const outcome = await task.finish({ keep: [] })
    closed.push({ id: entry.id, closedSpace: Boolean(outcome?.closedSpace), preservedUnmanagedCount: outcome?.preservedUnmanagedCount ?? 0 })
  } catch (error) {
    skipped.push({ id: entry.id, reason: String(error?.message || error) })
  }
}

console.log('CLOSE_TASK_SPACE_JSON=' + JSON.stringify({ closed, skipped }))
