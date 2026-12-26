import React from 'react'
import { Action, SelectControl } from './FormControls'
import { SegmentedControl } from './ViewParts'
import { Logo, useDesk } from './shared'
import { useAudienceDay } from './AudienceCards'
import { fanReport, fanSummary } from './fan-report.mjs'

const useIsoLayoutEffect = typeof window !== 'undefined' ? React.useLayoutEffect : React.useEffect

const periods = [['today', '今日'], ['yesterday', '昨日'], ['7d', '近 7 天'], ['30d', '近 30 天'], ['custom', '自定义']]
const chartModes = [['changes', '日变化'], ['total', '粉丝总量']]
const changes = [['net', '净增'], ['gained', '新增'], ['lost', '取关']]
const metrics = [['total', '粉丝总数'], ...changes]
const numbers = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 })
const clock = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'short' })
const accountKey = row => JSON.stringify([row.platform, row.account])
const range = (start, end) => start === end ? end : `${start} 至 ${end}`
const count = (row, key) => row[key === 'total' ? 'count' : `${key}Count`]

function valueText(row, key) {
  const n = row[key]
  return n == null ? '—' : `${key === 'net' && row.approximate ? '约 ' : ''}${key === 'net' && n > 0 ? '+' : ''}${numbers.format(n)}`
}

function MetricValue({ row, keyName }) {
  const n = row[keyName]
  if (n == null) return <span className="fa-miss">—</span>
  const approx = keyName === 'net' && row.approximate
  const signed = keyName === 'net' && n > 0 ? `+${numbers.format(n)}` : numbers.format(n)
  return <>{approx && <em className="fa-approx">约</em>}{signed}</>
}

function metricTone(row, key) {
  const n = row[key]
  if (n == null) return 'miss'
  if (key === 'net') return n > 0 ? 'gain' : n < 0 ? 'loss' : 'flat'
  if (key === 'gained') return n > 0 ? 'gain' : 'flat'
  if (key === 'lost') return n > 0 ? 'loss' : 'flat'
  return undefined
}

function capturedAt(text, parseTime) {
  if (!text) return '采集时间缺失'
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text
  const stamp = parseTime(text)
  return Number.isFinite(stamp) ? clock.format(stamp) : text
}

function Source({ source }) {
  const href = typeof source === 'string' ? source : source?.href
  const link = /^(https?:\/\/|\/asset\/)/i.test(href ?? '')
  const label = source?.title || (link ? '查看来源' : href)
  return link ? <a className="strip-link" href={href} target="_blank" rel="noreferrer">{label} ↗</a> : <span className="fa-source-text">{label || '来源缺失'}</span>
}

function niceBounds(minVal, maxVal, { forceZero = true, maxTicks = 5 } = {}) {
  let lo = forceZero ? Math.min(0, minVal) : minVal
  let hi = forceZero ? Math.max(0, maxVal) : maxVal
  if (lo === hi) {
    if (lo === 0) return { min: 0, max: 1, ticks: [1, 0] }
    const pad = Math.max(1, Math.ceil(Math.abs(hi) * 0.15))
    lo = Math.max(0, lo - pad)
    hi = hi + pad
  } else if (!forceZero) {
    const pad = Math.max(1, Math.ceil((hi - lo) * 0.14))
    lo = Math.max(0, lo - pad)
    hi = hi + pad
  }
  const span = Math.max(1, hi - lo)
  const mag = 10 ** Math.floor(Math.log10(span))
  const candidates = [0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10]
    .map(m => Math.round(m * mag))
    .filter((v, i, arr) => v >= 1 && arr.indexOf(v) === i)
    .sort((a, b) => a - b)
  let step = candidates.at(-1)
  for (const s of candidates) {
    const top = Math.ceil(hi / s) * s
    const bot = Math.floor(lo / s) * s
    if (Math.round((top - bot) / s) + 1 <= maxTicks) { step = s; break }
  }
  const max = Math.ceil(hi / step) * step
  const min = Math.floor(lo / step) * step
  const ticks = []
  for (let v = max; v >= min; v -= step) ticks.push(v)
  return { min, max, ticks }
}

// Fritsch-Carlson monotone cubic spline: smooth curves with zero overshoot.
function monotonePath(pts) {
  const n = pts.length
  if (n < 2) return ''
  if (n === 2) return `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} L${pts[1].x.toFixed(1)} ${pts[1].y.toFixed(1)}`
  const dx = [], dy = [], d = []
  for (let i = 0; i < n - 1; i++) {
    dx.push(pts[i + 1].x - pts[i].x)
    dy.push(pts[i + 1].y - pts[i].y)
    d.push(dy[i] / (dx[i] || 1))
  }
  const m = new Array(n)
  m[0] = d[0]
  m[n - 1] = d[n - 2]
  for (let i = 1; i < n - 1; i++) {
    m[i] = d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i])
  }
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue }
    const a = m[i] / d[i], b = m[i + 1] / d[i]
    const h = Math.hypot(a, b)
    if (h > 3) { const t = 3 / h; m[i] *= t; m[i + 1] *= t }
  }
  let path = `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`
  for (let i = 0; i < n - 1; i++) {
    const c1x = pts[i].x + dx[i] / 3, c1y = pts[i].y + m[i] * dx[i] / 3
    const c2x = pts[i + 1].x - dx[i] / 3, c2y = pts[i + 1].y - m[i + 1] * dx[i] / 3
    path += ` C${c1x.toFixed(1)} ${c1y.toFixed(1)} ${c2x.toFixed(1)} ${c2y.toFixed(1)} ${pts[i + 1].x.toFixed(1)} ${pts[i + 1].y.toFixed(1)}`
  }
  return path
}

function roundedBarPath(x, y, w, h, roundTop, roundBottom) {
  if (!(h > 0 && w > 0)) return ''
  const r = Math.min(4.5, w / 2, h)
  const rt = roundTop ? r : 0, rb = roundBottom ? r : 0
  const x2 = x + w, y2 = y + h
  return `M${(x + rt).toFixed(1)} ${y.toFixed(1)} H${(x2 - rt).toFixed(1)}` +
    (rt ? ` Q${x2.toFixed(1)} ${y.toFixed(1)} ${x2.toFixed(1)} ${(y + rt).toFixed(1)}` : '') +
    ` V${(y2 - rb).toFixed(1)}` +
    (rb ? ` Q${x2.toFixed(1)} ${y2.toFixed(1)} ${(x2 - rb).toFixed(1)} ${y2.toFixed(1)}` : '') +
    ` H${(x + rb).toFixed(1)}` +
    (rb ? ` Q${x.toFixed(1)} ${y2.toFixed(1)} ${x.toFixed(1)} ${(y2 - rb).toFixed(1)}` : '') +
    ` V${(y + rt).toFixed(1)}` +
    (rt ? ` Q${x.toFixed(1)} ${y.toFixed(1)} ${(x + rt).toFixed(1)} ${y.toFixed(1)}` : '') + ' Z'
}

function Summary({ summary, start, end, rows, parseTime }) {
  const size = rows.length
  const latest = rows.map(row => row.capturedAt).filter(Boolean).sort((a, b) => parseTime(b) - parseTime(a))[0]
  const dates = rows.filter(row => row.total != null && row.date).map(row => row.date).sort()
  return <section className="panel fa-kpi-panel">
    <div className="ph">
      <h3>{range(start, end)}</h3>
      <span className="note">{size} 个账号 · {latest ? `最近采集 ${capturedAt(latest, parseTime)} 北京时间` : '采集时间缺失'}</span>
    </div>
    <dl className="fa-summary">{metrics.map(([key, label], i) => {
      const covered = count(summary, key)
      const partial = covered < size
      return <div key={key} className="fa-kpi">
        <div className="fa-kpi-head">
          <dt>{label}</dt>
          <small className={`fa-cov-tag${partial ? ' is-partial' : ''}`}>
            <span className="sr-only">覆盖 </span>{covered}/{size}{i === 0 ? ' 账号' : ''}
          </small>
        </div>
        <dd data-tone={metricTone(summary, key)} data-negative={key === 'net' && summary.net < 0}>
          <MetricValue row={summary} keyName={key} />
        </dd>
        {key === 'total' && dates.length > 0 && (dates[0] !== end || dates.at(-1) !== end) &&
          <small className="fa-snap-range">快照 {range(dates[0], dates.at(-1))}</small>}
      </div>
    })}</dl>
  </section>
}

function dailyRows(rows) {
  const dates = new Map()
  for (const row of rows) {
    for (const point of row.trend) {
      if (!dates.has(point.date)) dates.set(point.date, [])
      dates.get(point.date).push({ ...point, platform: row.platform, account: row.account, approximate: point.approximate ?? row.approximate })
    }
  }
  return [...dates.keys()].sort().map(date => {
    const points = dates.get(date)
    const coveredKey = points.filter(p => p.total != null).map(accountKey).sort().join('|')
    const byPlatform = new Map()
    for (const p of points) {
      if (p.total == null) continue
      byPlatform.set(p.platform, (byPlatform.get(p.platform) ?? 0) + p.total)
    }
    return { date, points, coveredKey, platforms: [...byPlatform.entries()].sort((a, b) => b[1] - a[1]), summary: fanSummary(points) }
  })
}

function Trends({ days, active, pick, size, name }) {
  const uid = React.useId().replace(/:/g, '')
  const wrapRef = React.useRef(null)
  const [width, setWidth] = React.useState(640)
  const [mode, setMode] = React.useState('changes')
  const [visible, setVisible] = React.useState({ gained: true, lost: true, net: true })
  const [hovered, setHovered] = React.useState('')

  useIsoLayoutEffect(() => {
    const node = wrapRef.current
    if (!node) return
    const update = () => {
      const next = Math.round(node.clientWidth)
      if (next > 0) setWidth(prev => Math.abs(prev - next) >= 2 ? next : prev)
    }
    update()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(update)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  function toggleSeries(key) {
    setVisible(prev => {
      const next = { ...prev, [key]: !prev[key] }
      if (!next.gained && !next.lost && !next.net) return { gained: true, lost: true, net: true }
      return next
    })
  }

  const compact = width < 440
  const height = compact ? 202 : 226
  const pad = { top: 14, right: 12, bottom: 30, left: compact ? 30 : 36 }
  const plotW = Math.max(120, width - pad.left - pad.right)
  const plotH = height - pad.top - pad.bottom
  const stepX = plotW / days.length
  const xAt = i => pad.left + (i + 0.5) * stepX
  const barW = Math.max(4, Math.min(mode === 'total' ? 26 : 22, stepX * (mode === 'total' ? 0.5 : 0.44)))

  const activeIdx = Math.max(0, days.findIndex(d => d.date === active.date))
  const hoverIdx = hovered ? days.findIndex(d => d.date === hovered) : -1
  const previewIdx = hoverIdx >= 0 ? hoverIdx : activeIdx
  const preview = days[previewIdx] ?? active
  const isPreview = hoverIdx >= 0 && hoverIdx !== activeIdx

  const tickCount = Math.min(days.length, compact ? 4 : days.length <= 10 ? days.length : 6)
  const xTickIndices = [...new Set(Array.from({ length: tickCount }, (_, i) =>
    Math.round(i * (days.length - 1) / Math.max(1, tickCount - 1))))]

  // Mode 1: Diverging flow bars (gained up, lost down) + monotone net line
  const maxUp = Math.max(0, ...days.map(d => Math.max(
    visible.gained ? (d.summary.gained ?? 0) : 0,
    visible.net && (d.summary.net ?? 0) > 0 ? d.summary.net : 0,
  )))
  const maxDown = Math.max(0, ...days.map(d => Math.max(
    visible.lost ? (d.summary.lost ?? 0) : 0,
    visible.net && (d.summary.net ?? 0) < 0 ? -d.summary.net : 0,
  )))
  const flowBounds = niceBounds(-maxDown, maxUp, { forceZero: true, maxTicks: 5 })

  // Mode 2: Total followers — area line when coverage set is uniform, platform stacked bars otherwise
  const nonEmptySets = new Set(days.filter(d => d.summary.total != null).map(d => d.coveredKey))
  const uniformTotals = nonEmptySets.size <= 1
  const totalVals = days.map(d => d.summary.total).filter(v => v != null)
  const totalBounds = totalVals.length
    ? niceBounds(uniformTotals ? Math.min(...totalVals) : 0, Math.max(...totalVals), { forceZero: !uniformTotals, maxTicks: 5 })
    : { min: 0, max: 1, ticks: [1, 0] }

  const bounds = mode === 'changes' ? flowBounds : totalBounds
  const ySpan = Math.max(1, bounds.max - bounds.min)
  const yAt = v => pad.top + ((bounds.max - v) / ySpan) * plotH
  const yZero = yAt(0)

  const netRuns = []
  if (mode === 'changes' && visible.net) {
    for (let i = 0; i < days.length; i++) {
      const n = days[i].summary.net
      if (n == null) continue
      const pt = { i, x: xAt(i), y: yAt(n), value: n, date: days[i].date }
      if (!netRuns.length || netRuns.at(-1).at(-1).i !== i - 1) netRuns.push([pt])
      else netRuns.at(-1).push(pt)
    }
  }

  const totalRuns = []
  if (mode === 'total' && uniformTotals) {
    for (let i = 0; i < days.length; i++) {
      const v = days[i].summary.total
      if (v == null) continue
      const pt = { i, x: xAt(i), y: yAt(v), value: v, date: days[i].date }
      if (!totalRuns.length || totalRuns.at(-1).at(-1).i !== i - 1) totalRuns.push([pt])
      else totalRuns.at(-1).push(pt)
    }
  }

  function indexFromEvent(event) {
    const svg = event.currentTarget
    const rect = svg.getBoundingClientRect()
    if (!rect.width) return activeIdx
    const x = ((event.clientX - rect.left) / rect.width) * width
    const idx = Math.floor((x - pad.left) / stepX)
    return Math.max(0, Math.min(days.length - 1, idx))
  }

  function handleKeyDown(event) {
    const nextIdx = {
      ArrowLeft: activeIdx - 1,
      ArrowRight: activeIdx + 1,
      Home: 0,
      End: days.length - 1,
    }[event.key]
    if (nextIdx == null) return
    event.preventDefault()
    const clamped = Math.max(0, Math.min(days.length - 1, nextIdx))
    setHovered('')
    pick(days[clamped].date)
  }

  const formatTick = v => {
    if (mode === 'changes' && v > 0) return `+${numbers.format(v)}`
    return numbers.format(v)
  }

  const ariaSummary = mode === 'changes'
    ? `${preview.date} 净增 ${valueText(preview.summary, 'net')} 新增 ${valueText(preview.summary, 'gained')} 取关 ${valueText(preview.summary, 'lost')}`
    : `${preview.date} 粉丝总数 ${valueText(preview.summary, 'total')} 覆盖 ${count(preview.summary, 'total')}/${size}`

  return <section className="panel fa-trends">
    <div className="ph fa-trends-head">
      <div className="fa-trends-title">
        <h3>每日趋势</h3>
        {mode === 'changes'
          ? <div className="fa-legend" role="group" aria-label="趋势指标开关">
              {[['gained', '新增'], ['lost', '取关'], ['net', '净增']].map(([key, label]) => (
                <Action key={key} className={`fa-leg-btn fa-leg-${key}${visible[key] ? ' on' : ''}`}
                  aria-pressed={visible[key]} onClick={() => toggleSeries(key)}>
                  <i className={key === 'net' ? 'fa-leg-line' : 'fa-leg-swatch'} aria-hidden="true" />
                  <span>{label}</span>
                </Action>
              ))}
            </div>
          : <span className="fa-total-note">{uniformTotals ? '口径一致' : '按实采平台堆叠'}</span>}
      </div>
      <SegmentedControl className="seg-sm fa-mode-switch" label="趋势视图" options={chartModes} value={mode} onChange={setMode} />
    </div>

    <div className="fa-chart-wrap" ref={wrapRef}>
      <svg className="fa-svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`}
        role="slider" tabIndex={0} aria-label={mode === 'changes' ? '每日粉丝变化趋势' : '每日粉丝总量趋势'}
        aria-valuemin={1} aria-valuemax={days.length} aria-valuenow={activeIdx + 1} aria-valuetext={ariaSummary}
        onKeyDown={handleKeyDown}
        onPointerMove={e => { if (e.pointerType !== 'touch') setHovered(days[indexFromEvent(e)].date) }}
        onPointerLeave={() => setHovered('')}
        onClick={e => { setHovered(''); pick(days[indexFromEvent(e)].date) }}>
        <defs>
          <linearGradient id={`fa-gain-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#16a34a" stopOpacity="0.92" />
            <stop offset="100%" stopColor="#22c55e" stopOpacity="0.58" />
          </linearGradient>
          <linearGradient id={`fa-loss-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#f43f5e" stopOpacity="0.58" />
            <stop offset="100%" stopColor="#e11d48" stopOpacity="0.92" />
          </linearGradient>
          <linearGradient id={`fa-area-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="#0071e3" stopOpacity="0.18" />
            <stop offset="100%" stopColor="#0071e3" stopOpacity="0.01" />
          </linearGradient>
          {mode === 'total' && !uniformTotals && days.map((day, i) => {
            const tot = day.summary.total
            if (!(tot > 0)) return null
            const h = Math.max(2, yAt(bounds.min) - yAt(tot))
            return <clipPath key={day.date} id={`fa-clip-${uid}-${i}`}>
              <path d={roundedBarPath(xAt(i) - barW / 2, yAt(tot), barW, h, true, false)} />
            </clipPath>
          })}
        </defs>

        {/* Horizontal gridlines & Y ticks */}
        {bounds.ticks.map(v => {
          const y = yAt(v)
          const isZero = mode === 'changes' && v === 0
          return <g key={v}>
            <line x1={pad.left} y1={y} x2={width - pad.right} y2={y}
              className={isZero ? 'fa-grid-zero' : 'fa-grid-line'} />
            <text x={pad.left - 8} y={y + 3.5} textAnchor="end" className="fa-tick-y">{formatTick(v)}</text>
          </g>
        })}

        {/* Active & hover crosshair (single hairline, never boxy blocks) */}
        <line x1={xAt(activeIdx)} y1={pad.top} x2={xAt(activeIdx)} y2={pad.top + plotH} className="fa-guide-active" />
        {isPreview && <line x1={xAt(previewIdx)} y1={pad.top} x2={xAt(previewIdx)} y2={pad.top + plotH} className="fa-guide-hover" />}

        {/* Mode 1: Diverging bars + net line */}
        {mode === 'changes' && <>
          {days.map((day, i) => {
            const cx = xAt(i), x = cx - barW / 2
            const g = visible.gained ? day.summary.gained : null
            const l = visible.lost ? day.summary.lost : null
            const n = visible.net ? day.summary.net : null
            const dim = isPreview && i !== previewIdx
            const missingAll = g == null && l == null && n == null
            return <g key={day.date} className={dim ? 'fa-col-dim' : undefined}>
              {g != null && g > 0 && <path d={roundedBarPath(x, yAt(g), barW, Math.max(2, yZero - yAt(g)), true, false)}
                fill={`url(#fa-gain-${uid})`} />}
              {l != null && l > 0 && <path d={roundedBarPath(x, yZero, barW, Math.max(2, yAt(-l) - yZero), false, true)}
                fill={`url(#fa-loss-${uid})`} />}
              {missingAll && <circle cx={cx} cy={yZero} r="1.8" className="fa-dot-miss" />}
            </g>
          })}
          {netRuns.map((run, idx) => run.length >= 2 && (
            <path key={idx} d={monotonePath(run)} className="fa-net-line" />
          ))}
          {netRuns.flat().map(pt => {
            const focus = pt.i === previewIdx || pt.i === activeIdx
            const isolated = !netRuns.some(r => r.length >= 2 && r.includes(pt))
            if (!focus && !isolated && pt.value === 0 && days.length > 14) return null
            return <circle key={pt.date} cx={pt.x} cy={pt.y} r={focus ? 4.2 : 2.8}
              className={`fa-net-dot${pt.value < 0 ? ' is-loss' : ''}${focus ? ' is-focus' : ''}`} />
          })}
        </>}

        {/* Mode 2a: Uniform-coverage smooth area line */}
        {mode === 'total' && uniformTotals && <>
          {totalRuns.map((run, idx) => {
            if (run.length < 2) return null
            const stroke = monotonePath(run)
            const base = yAt(bounds.min)
            const area = `${stroke} L${run.at(-1).x.toFixed(1)} ${base.toFixed(1)} L${run[0].x.toFixed(1)} ${base.toFixed(1)} Z`
            return <g key={idx}>
              <path d={area} fill={`url(#fa-area-${uid})`} />
              <path d={stroke} className="fa-total-line" />
            </g>
          })}
          {days.map((day, i) => {
            const v = day.summary.total
            if (v == null) return <circle key={day.date} cx={xAt(i)} cy={yAt(bounds.min)} r="1.8" className="fa-dot-miss" />
            const focus = i === previewIdx || i === activeIdx
            const isolated = !totalRuns.some(r => r.length >= 2 && r.some(p => p.i === i))
            if (!focus && !isolated && days.length > 14) return null
            return <circle key={day.date} cx={xAt(i)} cy={yAt(v)} r={focus ? 4.4 : 2.8}
              className={`fa-total-dot${focus ? ' is-focus' : ''}`} />
          })}
        </>}

        {/* Mode 2b: Mixed-coverage honest platform-stacked bars */}
        {mode === 'total' && !uniformTotals && days.map((day, i) => {
          const cx = xAt(i), x = cx - barW / 2, base = yAt(bounds.min)
          const tot = day.summary.total
          const dim = isPreview && i !== previewIdx
          if (tot == null) return <circle key={day.date} cx={cx} cy={base} r="1.8" className="fa-dot-miss" />
          if (tot === 0) return <line key={day.date} x1={x} y1={base - 1} x2={x + barW} y2={base - 1} className="fa-zero-cap" />
          let acc = 0
          return <g key={day.date} clipPath={`url(#fa-clip-${uid}-${i})`} className={dim ? 'fa-col-dim' : undefined}>
            {day.platforms.map(([plat, val]) => {
              if (!(val > 0)) return null
              const yBottom = yAt(acc)
              acc += val
              const yTop = yAt(acc)
              return <rect key={plat} x={x} y={yTop} width={barW} height={Math.max(1, yBottom - yTop)}
                style={{ fill: `var(--p-${plat}, #737795)` }} opacity={day.summary.count < size ? 0.72 : 0.9} />
            })}
          </g>
        })}

        {/* X axis ticks */}
        {xTickIndices.map(i => (
          <text key={days[i].date} x={xAt(i)} y={height - 9} textAnchor="middle"
            className={`fa-tick-x${i === previewIdx ? ' is-active' : ''}`}>
            {days[i].date.slice(5)}
          </text>
        ))}

        {/* Selected day subtle anchor bar below X axis */}
        <rect x={xAt(activeIdx) - 8} y={height - 3} width="16" height="2.2" rx="1.1" className="fa-axis-pin" />
      </svg>
    </div>

    <div className={`fa-selected${isPreview ? ' is-preview' : ''}`} aria-live="polite">
      <time>{preview.date}</time>
      {mode === 'changes'
        ? changes.map(([key, label]) => <span key={key} className="fa-sel-item" data-tone={metricTone(preview.summary, key)}>
            <span className="fa-sel-label">{label}</span>
            <b><MetricValue row={preview.summary} keyName={key} /></b>
            <small>{count(preview.summary, key)}/{size}</small>
          </span>)
        : <>
            <span className="fa-sel-item">
              <span className="fa-sel-label">粉丝总数</span>
              <b><MetricValue row={preview.summary} keyName="total" /></b>
              <small>{count(preview.summary, 'total')}/{size}</small>
            </span>
            <span className="fa-sel-item" data-tone={metricTone(preview.summary, 'net')}>
              <span className="fa-sel-label">净增</span>
              <b><MetricValue row={preview.summary} keyName="net" /></b>
            </span>
            {size > 1 && preview.platforms.slice(0, 3).map(([plat, val]) => (
              <span key={plat} className="fa-sel-plat">
                <i style={{ background: `var(--p-${plat}, #737795)` }} aria-hidden="true" />
                {name(plat)} <b>{numbers.format(val)}</b>
              </span>
            ))}
          </>}
    </div>
  </section>
}

function Platforms({ rows, summary, name, selectedPlatform, onTogglePlatform }) {
  const [hoveredId, setHoveredId] = React.useState('')
  const groups = new Map()
  for (const row of rows) {
    if (!groups.has(row.platform)) groups.set(row.platform, [])
    groups.get(row.platform).push(row)
  }
  const raw = [...groups].map(([id, group]) => ({ id, size: group.length, ...fanSummary(group) }))
  const hasFlows = raw.some(r => (r.gained ?? 0) > 0 || (r.lost ?? 0) > 0)
  const platforms = raw.sort((a, b) => {
    const actA = (a.gained ?? 0) + (a.lost ?? 0) + (a.net != null ? Math.abs(a.net) : 0)
    const actB = (b.gained ?? 0) + (b.lost ?? 0) + (b.net != null ? Math.abs(b.net) : 0)
    return actB - actA
      || (b.gained ?? -1) - (a.gained ?? -1)
      || (b.total ?? -1) - (a.total ?? -1)
      || a.id.localeCompare(b.id)
  })

  // Composition bar: positive follower stock per platform
  const stockSegments = [...raw].filter(r => (r.total ?? 0) > 0).sort((a, b) => b.total - a.total)
  const stockTotal = stockSegments.reduce((sum, r) => sum + r.total, 0)
  const maxMag = Math.max(1, ...platforms.map(r => hasFlows
    ? Math.max(r.gained ?? 0, r.lost ?? 0)
    : Math.abs(r.net ?? 0)))

  const inspected = hoveredId ? raw.find(r => r.id === hoveredId) : null
  const headerNote = inspected && inspected.total != null && stockTotal > 0
    ? `${name(inspected.id)} · ${numbers.format(inspected.total)} 粉 (${numbers.format(100 * inspected.total / stockTotal)}%)`
    : stockTotal > 0
      ? `总粉 ${numbers.format(stockTotal)} · 新增覆盖 ${summary.gainedCount}/${rows.length}`
      : `新增覆盖 ${summary.gainedCount}/${rows.length} 个账号`

  return <section className="panel fa-platforms" onMouseLeave={() => setHoveredId('')}>
    <div className="ph">
      <h3>平台分布与涨跌</h3>
      <span className="note" aria-live="polite">{headerNote}</span>
    </div>

    {stockTotal > 0 && <div className="fa-comp" role="group" aria-label="各平台粉丝构成">
      {stockSegments.map(seg => {
        const pct = 100 * seg.total / stockTotal
        const active = selectedPlatform === seg.id
        const dimmed = (selectedPlatform && !active) || (hoveredId && hoveredId !== seg.id)
        return <Action key={seg.id} className={`fa-comp-seg${active ? ' is-selected' : ''}${dimmed ? ' is-dim' : ''}`}
          style={{ flexGrow: seg.total, background: `var(--p-${seg.id}, #737795)` }}
          aria-pressed={active}
          aria-label={`${name(seg.id)} ${numbers.format(seg.total)} 粉，占 ${numbers.format(pct)}%`}
          onMouseEnter={() => setHoveredId(seg.id)}
          onFocus={() => setHoveredId(seg.id)}
          onBlur={() => setHoveredId(prev => prev === seg.id ? '' : prev)}
          onClick={() => onTogglePlatform(active ? '' : seg.id)} />
      })}
    </div>}

    <div className="fa-rank fa-rank-head" aria-hidden="true">
      <span>平台</span>
      <span>{hasFlows ? '新增 / 取关' : '净变化'}</span>
      <span>新增</span>
      <span>取关</span>
      <span>净增</span>
    </div>
    <div className="fa-rank-list">
      {platforms.map(row => {
        const active = selectedPlatform === row.id
        const highlighted = hoveredId === row.id
        const share = summary.gained > 0 && row.gained != null && row.gained > 0 ? 100 * row.gained / summary.gained : null
        const rightVal = hasFlows ? (row.gained ?? 0) : ((row.net ?? 0) > 0 ? row.net : 0)
        const leftVal = hasFlows ? (row.lost ?? 0) : ((row.net ?? 0) < 0 ? -row.net : 0)
        const rightPct = rightVal > 0 ? Math.max(8, 100 * rightVal / maxMag) : 0
        const leftPct = leftVal > 0 ? Math.max(8, 100 * leftVal / maxMag) : 0

        return <Action key={row.id} className={`fa-rank fa-rank-row${active ? ' is-selected' : ''}${highlighted ? ' is-hovered' : ''}`}
          aria-pressed={active}
          onMouseEnter={() => setHoveredId(row.id)}
          onClick={() => onTogglePlatform(active ? '' : row.id)}
          aria-label={`按 ${name(row.id)} 筛选 · 粉丝 ${valueText(row, 'total')} · 新增 ${valueText(row, 'gained')} · 取关 ${valueText(row, 'lost')} · 净增 ${valueText(row, 'net')}`}>
          <span className="fa-rank-name">
            <Logo id={row.id} small />
            <span>{name(row.id)}</span>
            {row.total != null && <small className="fa-rank-stock">{numbers.format(row.total)}</small>}
          </span>
          <span className="fa-diverge" aria-hidden="true">
            <span className="fa-div-neg">{leftPct > 0 && <i style={{ width: `${leftPct}%` }} />}</span>
            <span className="fa-div-axis" />
            <span className="fa-div-pos">{rightPct > 0 && <i style={{ width: `${rightPct}%` }} />}</span>
          </span>
          {['gained', 'lost', 'net'].map(key => {
            const covered = count(row, key)
            const showPartial = row.size > 1 && covered > 0 && covered < row.size
            return <span key={key} className="fa-rank-num" data-tone={metricTone(row, key)}>
              <b><MetricValue row={row} keyName={key} /></b>
              {key === 'gained' && share != null && <small>{numbers.format(share)}%</small>}
              {showPartial && <small aria-label={`覆盖 ${covered}/${row.size}`}>{covered}/{row.size}</small>}
            </span>
          })}
        </Action>
      })}
    </div>
  </section>
}

function Details({ days, active, pick, rows, name, parseTime, selectedAccount, onToggleAccount }) {
  const points = new Map(active.points.map(point => [accountKey(point), point]))
  const dayIndex = days.findIndex(day => day.date === active.date)
  const hasData = point => point.total != null || point.net != null || point.gained != null || point.lost != null
  const ordered = [...rows].sort((a, b) => {
    const pa = points.get(accountKey(a)) ?? {}, pb = points.get(accountKey(b)) ?? {}
    return (pb.total ?? -1) - (pa.total ?? -1)
      || (hasData(pb) ? 1 : 0) - (hasData(pa) ? 1 : 0)
      || ((pb.gained ?? 0) + (pb.lost ?? 0) + Math.abs(pb.net ?? 0)) - ((pa.gained ?? 0) + (pa.lost ?? 0) + Math.abs(pa.net ?? 0))
      || a.platform.localeCompare(b.platform) || a.account.localeCompare(b.account, 'zh-CN')
  })
  return <section className="panel fa-details">
    <div className="ph">
      <h3>日期明细</h3>
      <div className="fa-date-stepper">
        <Action className="fa-step-btn" aria-label="前一天" disabled={dayIndex <= 0}
          onClick={() => dayIndex > 0 && pick(days[dayIndex - 1].date)}>‹</Action>
        <input type="date" className="fa-date-input" aria-label="明细日期" min={days[0].date} max={days.at(-1).date}
          value={active.date} onChange={e => e.target.value && pick(e.target.value)} />
        <Action className="fa-step-btn" aria-label="后一天" disabled={dayIndex < 0 || dayIndex >= days.length - 1}
          onClick={() => dayIndex >= 0 && dayIndex < days.length - 1 && pick(days[dayIndex + 1].date)}>›</Action>
      </div>
      <span className="note">粉丝总数覆盖 {active.summary.count}/{rows.length} 个账号 · 北京时间</span>
    </div>
    <div className="fa-detail-head" aria-hidden="true">
      <span>账号</span>
      <div className="fa-detail-cols">{metrics.map(([key, label]) => <span key={key}>{label}</span>)}</div>
      <span>采集与来源</span>
    </div>
    {ordered.map(row => {
      const keyId = accountKey(row)
      const point = points.get(keyId) ?? {}
      const activeAccount = selectedAccount === keyId
      const interactive = rows.length > 1 || activeAccount
      return <div className={`fa-detail${activeAccount ? ' is-selected' : ''}`} key={keyId}>
        <div className="fa-detail-who">
          {interactive
            ? <Action className="fa-account-btn" aria-pressed={activeAccount}
                onClick={() => onToggleAccount(activeAccount ? '' : keyId, row.platform)}>
                <Logo id={row.platform} small /><span>{name(row.platform)} · {row.account}</span>
              </Action>
            : <span className="fa-account-static"><Logo id={row.platform} small /><span>{name(row.platform)} · {row.account}</span></span>}
        </div>
        <dl>{metrics.map(([key, label]) => <div key={key}>
          <dt>{label}</dt>
          <dd data-tone={metricTone(point, key)}><MetricValue row={point} keyName={key} /></dd>
        </div>)}</dl>
        <div className="fa-detail-meta">
          <time>{capturedAt(point.capturedAt, parseTime)}</time>
          <Source source={point.source} />
        </div>
      </div>
    })}
  </section>
}

export default function FanAnalytics({ initialPlatform, initialAccount, initialPeriod, initialDate }) {
  const { catalog, platform, platformShortNames, parseTime } = useDesk()
  const name = id => platformShortNames[id] ?? platform(id)?.name ?? id
  const today = useAudienceDay()
  const validPeriod = value => ['today', 'yesterday', '7d', '30d'].includes(value) ? value : null
  const [period, setPeriod] = React.useState(() => validPeriod(initialPeriod) ?? '7d')
  const [custom, setCustom] = React.useState(null)
  const [selectedPlatform, setPlatform] = React.useState(() => initialPlatform ?? '')
  const [selectedAccount, setAccount] = React.useState(() =>
    initialPlatform && initialAccount ? accountKey({ platform: initialPlatform, account: initialAccount }) : '')
  const [picked, pick] = React.useState(() => initialDate ?? '')

  React.useEffect(() => {
    const nextPeriod = validPeriod(initialPeriod)
    if (nextPeriod) setPeriod(nextPeriod)
    if (initialPlatform !== undefined) setPlatform(initialPlatform ?? '')
    if (initialPlatform && initialAccount) setAccount(accountKey({ platform: initialPlatform, account: initialAccount }))
    else if (initialAccount !== undefined) setAccount('')
    if (initialDate !== undefined) pick(initialDate ?? '')
  }, [initialPlatform, initialAccount, initialPeriod, initialDate])

  const error = period !== 'custom' ? ''
    : !custom?.start || !custom?.end ? '日期不完整'
    : custom.start.length !== 10 || custom.end.length !== 10 ? '日期格式无效'
    : custom.start > custom.end ? '开始日期晚于结束日期'
    : custom.end > today ? '结束日期晚于今日'
    : Date.parse(custom.end) - Date.parse(custom.start) > 365 * 86400000 ? '单次最多查询 366 天' : ''
  const query = period !== 'custom' ? period : error ? '7d' : custom
  const report = React.useMemo(() => fanReport(catalog, today, query), [catalog, today, query])
  const platforms = [...new Set(report.rows.map(row => row.platform))]
  const id = platforms.includes(selectedPlatform) ? selectedPlatform : ''
  const accounts = report.rows.filter(row => !id || row.platform === id)
  const account = accounts.some(row => accountKey(row) === selectedAccount) ? selectedAccount : ''
  const rows = React.useMemo(() => report.rows.filter(row => (!id || row.platform === id) && (!account || accountKey(row) === account)), [report, id, account])
  const summary = id || account ? fanSummary(rows) : report.summary
  const days = React.useMemo(() => dailyRows(rows), [rows])
  const active = days.find(day => day.date === picked) ?? days.find(day => day.date === report.end) ?? days.at(-1)

  function choosePeriod(key) {
    if (key === 'custom' && !custom) setCustom({ start: report.start, end: report.end })
    setPeriod(key)
    pick('')
  }

  return <div className="fan-analysis">
    <div className="fa-controls">
      <SegmentedControl label="粉丝分析周期" options={periods} value={period} onChange={choosePeriod} />
      {period === 'custom' && custom && <div className="fa-custom-range">
        {['start', 'end'].map((key, i) => <React.Fragment key={key}>
          {i === 1 && <span className="fa-range-sep" aria-hidden="true">至</span>}
          <label>
            <span className="sr-only">{key === 'start' ? '开始' : '结束'}</span>
            <input type="date" className="fa-date-input" aria-label={key === 'start' ? '开始日期' : '结束日期'}
              max={today} value={custom[key]} onChange={e => { setCustom({ ...custom, [key]: e.target.value }); pick('') }} />
          </label>
        </React.Fragment>)}
      </div>}
      <div className="fa-filters">
        <SelectControl label="粉丝平台" value={id} choices={[['', '全部平台'], ...platforms.map(p => [p, name(p)])]}
          onValueChange={p => { setPlatform(p); setAccount('') }} />
        <SelectControl label="粉丝账号" value={account} choices={[['', '全部账号'], ...accounts.map(row => [accountKey(row), id ? row.account : `${name(row.platform)} · ${row.account}`])]}
          onValueChange={setAccount} />
        {(id || account) && <Action className="fa-clear-filter" aria-label="重置平台与账号筛选"
          onClick={() => { setPlatform(''); setAccount('') }}>重置</Action>}
      </div>
    </div>
    {error ? <div role="alert" className="form-error">{error}</div> : !rows.length ? <div className="panel">暂无配置账号</div> : <>
      <Summary rows={rows} summary={summary} start={report.start} end={report.end} parseTime={parseTime} />
      <div className="fa-charts">
        {active && <Trends days={days} active={active} pick={pick} size={rows.length} name={name} />}
        <Platforms rows={report.rows} summary={report.summary} name={name} selectedPlatform={id}
          onTogglePlatform={next => { setPlatform(next); setAccount('') }} />
      </div>
      {active && <Details days={days} active={active} pick={pick} rows={rows} name={name} parseTime={parseTime}
        selectedAccount={account} onToggleAccount={(nextAccount, plat) => {
          if (nextAccount) { setPlatform(plat); setAccount(nextAccount) }
          else setAccount('')
        }} />}
    </>}
  </div>
}
