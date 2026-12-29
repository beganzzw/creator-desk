const numerals = '零一二三四五六七八九'

export function episodeNumber(work) {
  const value = String(work.episode ?? '').normalize('NFKC').trim()
  const match = value.match(/^(?:第\s*)?(\d+|[零一二三四五六七八九十]+)\s*[期集]?$/) ??
    work.title?.match(/^第\s*(\d+|[零一二三四五六七八九十]+)\s*[期集]/)
  if (!match) return -1
  const token = match[1]
  if (/^\d+$/.test(token)) return Number(token)
  if (token.length === 1 && token !== '十') return numerals.indexOf(token)
  const tens = token.match(/^([一二三四五六七八九]?)十([一二三四五六七八九]?)$/)
  return tens ? (numerals.indexOf(tens[1]) || 1) * 10 + numerals.indexOf(tens[2]) : -1
}

// Keep the most recently active series first. Stable ties retain activity order and all editions.
export function archiveOrder(works, byActivity) {
  const series = new Map()
  for (const work of [...works].sort(byActivity)) {
    if (!series.has(work.series)) series.set(work.series, [])
    series.get(work.series).push(work)
  }
  return [...series.values()].flatMap(group => group.sort((a, b) => episodeNumber(b) - episodeNumber(a)))
}
