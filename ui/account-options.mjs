// Collapse aliases within the selected platform; never import another platform's account.
export function receiptAccountChoices(data, platform, channel = {}) {
  const name = value => typeof value === 'string' && value.trim().length <= 128 ? value.trim() : ''
  const rows = [...(Array.isArray(data?.accounts) ? data.accounts : []), ...(Array.isArray(data?.aliases) ? data.aliases : [])]
    .filter(row => row.platform === platform)
  const canonical = new Map(rows.map(row => [name(row.account), name(row.canonical) || name(row.account)]))
  const values = new Set(rows.map(row => name(row.canonical) || name(row.account)).filter(Boolean))
  const saved = name(channel.account) || name(channel.configuredAccount)
  const selected = canonical.get(saved) || saved
  if (selected) values.add(selected)
  return { choices: [...values].sort((a, b) => a.localeCompare(b, 'zh-CN')), selected }
}

// Recommendations only. The platform still verifies its own account before binding.
export function accountEnvironments(profiles, bindings, platform, account) {
  const occupied = new Set(bindings.filter(b => b.platform === platform && b.account !== account).map(b => b.profileId))
  const available = profiles.filter(p => !p.archived && !occupied.has(p.id))
  const usage = new Map(available.map(p => [p.id, bindings.filter(b => b.profileId === p.id && b.platform !== platform)]))
  const sameName = available.filter(p => usage.get(p.id).some(b => b.account === account))
  const dedicatedNames = new Set([`风筝 ${platform} ${account}`, `洞察 ${platform} ${account}`].map(n => n.slice(0, 60).trim()))
  const dedicated = available.filter(p => dedicatedNames.has(p.name))
  const count = p => usage.get(p.id).length
  const shared = available.filter(count).sort((a,b) => count(b) - count(a) || Number(b.isDefault) - Number(a.isDefault))
  const matches = sameName.length ? sameName : dedicated
  const preferred = matches.length ? (matches.length === 1 ? matches[0] : null) :
    available.find(p => p.preferred) ?? shared[0] ?? available.find(p => p.isDefault) ?? (available.length === 1 ? available[0] : null)
  return { available, usage, recommended: preferred?.id ?? '' }
}
