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
