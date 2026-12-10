import React from 'react'

const kindLabels = { 'cover-ratio': '封面比例', 'audio-loudness': '音频响度', manual: '人工处理项' }
const statusLabels = { fixed: '已修复', manual: '需人工处理', failed: '失败' }
const statusOrder = ['fixed', 'manual', 'failed']
const text = value => typeof value === 'string' ? value : ''

export function isRepairReport(report) {
  return report?.type === 'media-repair' && report.version === 1
}

function fileName(path) {
  const clean = text(path).replace(/[?#].*$/, '')
  return clean.split(/[\\/]/).filter(Boolean).pop() ?? ''
}

function RepairItem({ item, assetLabel }) {
  const status = Object.hasOwn(statusLabels, item.status) ? item.status : 'failed'
  const kind = Object.hasOwn(kindLabels, item.kind) ? kindLabels[item.kind] : text(item.kind) || '未分类'
  const detail = text(item.detail)
  const reason = status === 'manual' ? '人工处理原因：' : status === 'failed' ? '失败原因：' : ''
  const output = item.output && typeof item.output === 'object' ? item.output : null
  const outputPath = text(output?.path)
  return <li className={`handoff-repair-item ${status}`}>
    <div className="handoff-repair-item-head">
      <span className={`handoff-repair-status ${status}`}>{statusLabels[status]}</span>
      <strong>{assetLabel(item.assetIndex)}</strong>
      <span className="work-sub">{kind}</span>
    </div>
    {detail && <p className="handoff-repair-detail">{reason}{detail}</p>}
    {status === 'fixed' && output && <div className="handoff-repair-output">
      <span className="handoff-repair-output-name">{fileName(outputPath) || '未命名输出'}</span>
      {outputPath && <span className="handoff-repair-output-path">{outputPath}</span>}
      {typeof item.verified === 'boolean' && <span className={`handoff-repair-status ${item.verified ? 'fixed' : 'unverified'}`}>{item.verified ? '已验证' : '未验证'}</span>}
    </div>}
  </li>
}

export default function RepairReport({ handoff }) {
  const report = handoff.report
  if (!isRepairReport(report)) return null

  // assetIndex always refers to the original packet assets; repaired files are new paths, not packet entries.
  const assets = Array.isArray(handoff.packet?.assets) ? handoff.packet.assets : []
  const items = (Array.isArray(report.items) ? report.items : []).filter(item => item && typeof item === 'object')
  const status = value => Object.hasOwn(statusLabels, value) ? value : 'failed'
  const counts = { fixed: 0, manual: 0, failed: 0 }
  for (const item of items) counts[status(item.status)] += 1
  const assetLabel = index => {
    if (!Number.isInteger(index) || index < 0) return '未指定素材'
    if (index >= assets.length) return `素材 ${index + 1}`
    const title = text(assets[index]?.title) || text(assets[index]?.name)
    return `素材 ${index + 1} · ${title || '未命名素材'}`
  }

  return <section className="handoff-repair" aria-label="素材修复报告">
    <div className="handoff-repair-head">
      <h4>素材修复报告</h4>
      <div className="handoff-repair-counts" aria-label="修复结果统计">
        {statusOrder.map(key => <span key={key} className={`handoff-repair-status ${counts[key] ? key : ''}`}>{statusLabels[key]} {counts[key]}</span>)}
      </div>
    </div>
    {text(report.summary) && <p className="handoff-repair-summary">{report.summary}</p>}
    {items.length === 0 ? <p className="work-sub">未返回处理项</p> : <ul className="handoff-repair-items">
      {items.map((item, index) => <RepairItem key={index} item={item} assetLabel={assetLabel} />)}
    </ul>}
  </section>
}
