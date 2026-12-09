// Run inside ego-browser nodejs. Hand off an agent-owned publishing space to the user safely.
// Only touches spaces created by the agent that are still under agent ownership.
const params = new URL(import.meta.url).searchParams
const rawSpace = params.get('space') || ''
const spaceId = /^\d+$/.test(rawSpace) ? Number(rawSpace) : 0
const pageLabel = /^p\d+$/.test(params.get('page') || '') ? params.get('page') : ''

if (!spaceId) {
  console.log('HANDOFF_TASK_SPACE_JSON=' + JSON.stringify({ handedOff: [], skipped: [] }))
  process.exit(0)
}

const spaces = await listTaskSpaces()
const handedOff = []
const skipped = []

for (const entry of spaces) {
  if (entry.id !== spaceId) continue
  if (entry.createdBy !== 'agent') {
    skipped.push({ id: entry.id, reason: 'not_agent_space' })
    continue
  }
  if (entry.ownership !== 'agent') {
    skipped.push({ id: entry.id, reason: `ownership_${entry.ownership}` })
    continue
  }
  try {
    const task = await taskSpace(entry.id)
    let activated = null
    if (pageLabel) {
      const target = (await task.pages()).find(page => page.label === pageLabel)
      if (target) {
        try {
          await target.cdp('Page.bringToFront')
          activated = pageLabel
        } catch { /* Handing off the space still succeeds even if bringToFront is unsupported. */ }
      }
    }
    await task.handOff()
    handedOff.push({ id: entry.id, activated })
  } catch (error) {
    skipped.push({ id: entry.id, reason: String(error?.message || error) })
  }
}

console.log('HANDOFF_TASK_SPACE_JSON=' + JSON.stringify({ handedOff, skipped }))
