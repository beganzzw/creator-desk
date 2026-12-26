import React, { useEffect, useState } from 'react'
import { Action, FormError, SelectControl } from './FormControls'
import { DraftListSkeleton, InlineSkeleton } from './LoadingSkeleton'
import { PageHead } from './ViewParts'
import { ModelPreferences } from './WorkSessions'
import { AdvancedBots, useDesk } from './shared'

const endpoint = '/api/creative-drafts'
const kinds = { copy: '文案', review: '复盘', script: '脚本', material: '素材', plan: '计划' }
const groupKey = item => `${item.kind}:${item.platform}`

function attachments(item, name) {
  return [
    ...(item.materials || []).flatMap(({ platform, materialKey, assets }) => [
      `${name(platform)} 素材：${materialKey}`,
      ...assets.map(({ role, label }) => `  ${role}：${label}`),
    ]),
    ...(item.plans || []).map(({ platform, action, scheduledAt }) =>
      `${name(platform)}：${action === 'skip' ? '计划跳过' : '计划发布'}${scheduledAt ? ` ${scheduledAt}` : ''}`),
  ]
}

// Keep comparison linear even for long scripts. Show the entire replacement block.
function Changes({ before, after, name }) {
  const lines = item => [`标题：${item.title}`, ...item.content.split('\n'), ...attachments(item, name)]
  const old = lines(before)
  const next = lines(after)
  let start = 0, end = 0
  while (start < old.length && old[start] === next[start]) start++
  while (end < Math.min(old.length, next.length) - start && old.at(-1 - end) === next.at(-1 - end)) end++
  return <details className="draft-changes">
    <summary>变更 · V{before.version} → V{after.version}</summary>
    {start === old.length && start === next.length && <div>内容相同</div>}
    {start < old.length - end && <div className="draft-before">变更前<pre>{old.slice(start, old.length - end).join('\n')}</pre></div>}
    {start < next.length - end && <div className="draft-after">变更后<pre>{next.slice(start, next.length - end).join('\n')}</pre></div>}
  </details>
}

export default function CreativeDrafts({ workId, request, initialId = '' }) {
  const { platform } = useDesk()
  const name = id => id ? platform(id)?.name || id : '通用'
  const [items, setItems] = useState([])
  const [selected, setSelected] = useState(initialId)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [reload, setReload] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    request(`${endpoint}?workId=${encodeURIComponent(workId)}`, undefined, controller.signal)
      .then(({ items }) => {
        if (!controller.signal.aborted) setItems(items.filter(item => item.workId === workId))
      })
      .catch(err => { if (!controller.signal.aborted) setError(err.message) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [workId, request, reload])

  function refresh(message = '') {
    setItems([])
    setError(message)
    setLoading(true)
    setReload(value => value + 1)
  }

  async function decide(event) {
    if (!event.isTrusted || saving || loading) return
    setSaving(true)
    setError('')
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Desk-Decision': '1' },
        body: JSON.stringify({ action: draft.adopted ? 'undo' : 'adopt', workId, id: draft.id, revision: draft.revision }),
      })
      const result = await response.json()
      if (response.status === 409) return refresh(result.error || '草稿版本冲突')
      if (!response.ok || result.error) throw new Error(result.error || '无法更新采用状态')
      setItems(result.items.filter(item => item.workId === workId))
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const draft = items.find(item => item.id === selected) || items[0]
  const groups = [...new Map(items.map(item => [groupKey(item), `${kinds[item.kind]} · ${name(item.platform)}`]))]
  const versions = draft ? items.filter(item => groupKey(item) === groupKey(draft)) : []
  const adopted = versions.find(item => item.adopted || item.id === draft.adoptedId)
  const base = adopted && adopted !== draft ? adopted : versions.find(item => item.version < draft.version)
  const files = draft && attachments(draft, name)
  function choose(id) {
    setSelected(id)
    setError('')
  }

  return <section className="creative-drafts" aria-label="AI 草稿" aria-busy={loading || saving}>
    <div className="work-review-collection">
      {draft && <>
        <SelectControl menuClassName="draft-menu" label="草稿类型与平台" choices={groups} value={groupKey(draft)} disabled={saving}
          onValueChange={key => choose(items.find(item => groupKey(item) === key).id)} />
        <SelectControl menuClassName="draft-menu" label="草稿版本" value={draft.id} onValueChange={choose} disabled={saving}
          choices={versions.map(item => [item.id, `V${item.version}${item.adopted ? ' · 已采用' : ''}`])} />
      </>}
      <Action className="btn btn-soft btn-sm" disabled={loading || saving} onClick={() => refresh()}>刷新草稿</Action>
    </div>
    <FormError message={error} />
    {loading ? <InlineSkeleton label="正在读取草稿…" rows={4} /> : !draft ? !error && <p className="section-empty">暂无 AI 草稿</p> : <>
      <div className="work-review-collection">
        <span role="status">创作交接：{adopted ? `已采用 V${adopted.version}` : '未采用'}</span>
        <Action className="btn btn-soft btn-sm" disabled={saving} onClick={decide}>
          {saving ? '保存中…' : `${draft.adopted ? '撤销采用' : '采用'} V${draft.version}`}
        </Action>
      </div>
      <article key={draft.id}>
        <h3>{draft.title}</h3>
        <small>{draft.author} · <time dateTime={draft.createdAt}>{new Date(draft.createdAt).toLocaleString('zh-CN')}</time></small>
        {base && <Changes before={base} after={draft} name={name} />}
        <pre aria-label="原文">{draft.content}</pre>
        {!!files.length && <pre className="draft-attachments">{files.join('\n')}</pre>}
      </article>
    </>}
  </section>
}

export function DraftBoard({ catalog, request, toggleAdvanced, dialogOpen, runningSessions }) {
  const advanced = React.useContext(AdvancedBots)
  const { platform } = useDesk()
  const [rows, setRows] = useState(null)
  const [error, setError] = useState('')
  const [reload, bump] = useState(0)
  const [scope, setScope] = useState('all')
  const [kind, setKind] = useState('all')
  const reloadList = React.useCallback(() => bump(n => n + 1), [])
  useEffect(() => {
    if (dialogOpen) return
    const controller = new AbortController()
    request(`${endpoint}?summary=1`, undefined, controller.signal).then(({ items }) => {
      if (!controller.signal.aborted) { setRows(items); setError('') }
    }).catch(err => { if (!controller.signal.aborted) setError(err.message) })
    window.addEventListener('focus', reloadList)
    return () => { controller.abort(); window.removeEventListener('focus', reloadList) }
  }, [request, reload, dialogOpen, catalog, reloadList])
  const works = new Map(catalog.works.map(w => [w.id, w]))
  const visible = rows?.filter(r => works.has(r.workId) && (kind === 'all' || r.kind === kind) &&
    (scope === 'all' || (scope === 'chosen' ? r.adoptedId : !r.adoptedId)))
  const running = Object.keys(runningSessions || {}).length
  return <section className="draft-board">
    <PageHead title="创作稿" actions={<>
      <ModelPreferences />
      <a className="btn btn-pill btn-sm" href="#agent">任务与会话{running ? ` · ${running} 执行中` : ''}</a>
      <label className="draft-mode"><input type="checkbox" checked={advanced} onChange={toggleAdvanced} />显示 Bot 操作</label>
    </>} />
    <div className="row-actions">
      <SelectControl label="稿件类型" choices={[[ 'all', '全部类型' ], ...Object.entries(kinds)]} value={kind} onValueChange={setKind} />
      <SelectControl label="采用状态" choices={[[ 'all', '全部状态' ], ['none', '未采用'], ['chosen', '已采用']]} value={scope} onValueChange={setScope} />
      <Action className="btn btn-soft btn-sm" onClick={reloadList}>刷新草稿</Action>
    </div>
    <FormError message={error} />
    {!error && !rows && <DraftListSkeleton />}
    {!error && rows && !visible?.length && <p className="empty-state">{rows.length ? '暂无匹配的草稿' : '暂无 AI 草稿'}</p>}
    {!!visible?.length && <ul className="draft-list">{visible.map(r => {
      const work = works.get(r.workId)
      const open = { 'data-work': r.workId, 'data-tab': 'drafts', 'aria-haspopup': 'dialog' }
      return <li key={r.id}>
        <div><small>{work.series} · {work.title}</small><h3>{r.title}</h3></div>
        <div><b>{kinds[r.kind]}{r.platform && ` · ${platform(r.platform)?.name || r.platform}`}</b>
          <time dateTime={r.createdAt}>{new Date(r.createdAt).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'short'})}</time></div>
        <div className="row-actions">
          {r.adoptedId ? <Action className="btn btn-soft btn-sm" {...open} data-draft-id={r.adoptedId}>已采用 V{r.adoptedVersion}</Action> : <small>未采用</small>}
          {r.adoptedId !== r.id && <Action className="btn btn-pill btn-sm" {...open} data-draft-id={r.id}>最新 V{r.version}</Action>}
        </div>
      </li>
    })}</ul>}
  </section>
}
