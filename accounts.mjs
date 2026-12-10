// Platform account labels are stored as they were read or typed. A handle in
// parentheses identifies the same account, so compare and display one name.
const handleSuffix = /\s*\(@[A-Za-z0-9._-]+\)\s*$/

export function aliasMap(rows) {
  const map = new Map()
  for (const row of rows ?? []) {
    if (!row?.platform || typeof row.account !== 'string' || typeof row.canonical !== 'string') continue
    const canonical = canonicalAccount(row.platform, row.canonical) || row.canonical.trim()
    if (!canonical) continue
    for (const value of [row.account, canonicalAccount(row.platform, row.account)]) {
      if (value?.trim()) map.set(JSON.stringify([row.platform, value.trim()]), canonical)
    }
  }
  return map
}

export function canonicalAccount(platform, account, aliases) {
  const value = typeof account === 'string' ? account.trim() : ''
  if (!value) return ''
  let canonical = value
  // Only YouTube publishes an @handle beside the channel name.
  if (platform === 'youtube') canonical = canonical.replace(handleSuffix, '').trim()
  if (aliases?.get) canonical = aliases.get(JSON.stringify([platform, canonical])) || aliases.get(JSON.stringify([platform, value])) || canonical
  return canonical
}

export function accountKey(platform, account, aliases) {
  return JSON.stringify([platform, canonicalAccount(platform, account, aliases)])
}
