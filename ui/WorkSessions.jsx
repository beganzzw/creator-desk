import React, { useEffect, useState } from 'react'
import { Action, FormError, SelectControl } from './FormControls'
import { InlineSkeleton } from './LoadingSkeleton'
import { DialogHeader, Modal } from './DialogParts'

const endpoint = '/api/creative-sessions'
const kinds = {
  idea: '选题策划', script: '剧本创作', copy: '文案优化', video: '视频开发',
  code: '程序开发', analysis: '数据分析', review: '运营复盘', general: '自由对话',
}
const modelLabel = model => model ? `${model.provider} / ${model.modelId}` : '跟随 Pi 默认'
const modelKey = model => model ? JSON.stringify([model.provider, model.modelId]) : ''

async function post(body) {
  const response = await fetch(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Desk-Session': '1' },
    body: JSON.stringify(body),
  })
  const result = await response.json()
  if (!response.ok || result.error) {
    const error = new Error(result.error || '创作会话请求失败')
    error.status = response.status
    throw error
  }
  return result
}

function useSessions(workId) {
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  function refresh(message = '') {
    setLoading(true)
    setError(message)
    setReload(n => n + 1)
  }
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    async function read() {
      try {
        const query = workId === undefined ? '' : `?workId=${encodeURIComponent(workId)}`
        const response = await fetch(endpoint + query, { signal, cache: 'no-store' })
        const result = await response.json()
        if (!response.ok || result.error) throw new Error(result.error || '读取失败')
        if (!signal.aborted) setData(result)
      } catch (err) {
        if (!signal.aborted) setError(err.message)
      } finally {
        if (!signal.aborted) setLoading(false)
      }
    }
    read()
    return () => controller.abort()
  }, [workId, reload])

  async function submit(body) {
    setSaving(true)
    setError('')
    try {
      const result = await post(body)
      refresh()
      return result
    } catch (err) {
      if (err.status === 409 || body.action === 'create') refresh(err.message)
      else setError(err.message)
      throw err
    } finally {
      setSaving(false)
    }
  }
  return { data, loading, saving, busy: loading || saving, error, setError, refresh, submit }
}

function ContextSummary({ context, kind }) {
  if (!context || context.status === 'unconfigured' && !context.adopted.length) return null
  const script = context.adopted.find(row => row.kind === 'script')
  const issue = { missing:'未找到匹配工程', conflict:'工程归属冲突', invalid:'系列配置无效', unlinked:'未关联工程' }[context.status]
  return <div className="session-context">
    {context.skills[kind] && <small>制作规范 · {context.skills[kind]}</small>}
    {context.project && <small>工程 · {context.project}</small>}
    {issue && <small role="status">{issue}</small>}
    {context.delivery && <small>交付 · {context.delivery}</small>}
    {['script','code','video','copy'].includes(kind) && <small>AI 脚本 · {script ? `已采用 V${script.version}` : '未采用'}</small>}
  </div>
}

function ProductionProgress({ progress, busy, refresh }) {
  if (!progress) return null
  return <section className="production-progress" aria-label="主片制作进度">
    <header><h3>主片制作进度</h3><Action className="btn btn-pill btn-sm" disabled={busy} onClick={() => refresh()}>刷新进度</Action></header>
    {progress.steps.length > 0 && <dl className="review-values">{progress.steps.map(({name,value}) =>
      <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>}
    <div className="progress-next" role="status">下一步 · {progress.next}</div>
    {!!progress.pendingCount && <small>待人工复核 {progress.pendingCount} 项 · {progress.pending.join('、')}</small>}
    {!!progress.skipped && <small>报告跳过 {progress.skipped} 项</small>}
  </section>
}

const experienceCategories = { general: '通用', idea: '选题', script: '脚本', video: '画面与声音', copy: '文案' }
const experienceTitle = ({ episode, title, workId }) => [episode && (/^\d+$/.test(episode) ? `第${episode}期` : episode), title || workId].filter(Boolean).join(' · ')
const experienceTime = value => value && !Number.isNaN(Date.parse(value)) ? new Date(value).toLocaleString('zh-CN') : value || '未知'

function MetricSources({ sample }) {
  const groups = new Map()
  for (const metric of sample.metrics) {
    const key = JSON.stringify([metric.source, metric.window])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(metric)
  }
  return [...groups].map(([key, metrics]) => {
    const { source, window: range } = metrics[0]
    return <section className="experience-metrics" key={key}>
      <small>{[source || sample.source || '来源未知', range || '统计窗口未知'].join(' · ')}</small>
      <dl className="review-values">{metrics.map((metric, index) => <div key={index}>
        <dt>{metric.name}</dt><dd>{metric.approximate && '约 '}{metric.value}{metric.unit}</dd>
      </div>)}</dl>
    </section>
  })
}

function ExperienceWork({ work, samples, platformName }) {
  const [open, setOpen] = useState(false)
  const title = <>{experienceTitle(work)}{work.reviewId && ' · 已有复盘'}</>
  if (!samples.length) return <article>{title}</article>
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{title} · {samples.length} 条样本</summary>
    {open && samples.map(sample => <article key={`${sample.platform}:${sample.account}`}>
      <strong>{[platformName(sample.platform), sample.account].filter(Boolean).join(' · ')}</strong>
      <small>采集时间 · {experienceTime(sample.capturedAt)}{sample.match && ` · ${{ id: '作品 ID', body_prefix: '正文开头', title: '标题' }[sample.match] || sample.match}匹配`}</small>
      <small>发布时间{!sample.verified && '（未核实）'} · {experienceTime(sample.publishedAt)}</small>
      <MetricSources sample={sample} />
    </article>)}
  </details>
}

function ExperienceLibrary({ workId, experience, busy, submit, setError }) {
  const { revision, rules, works, platforms } = experience
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState('')
  const [draft, setDraft] = useState(null)
  const conflict = draft && (draft.conflict || draft.revision !== revision)
  const choices = [['', '全平台'], ...platforms.map(({ id, name }) => [id, name])]
  const platformName = id => choices.find(([key]) => key === (id || ''))?.[1] || id
  const applicable = rules.filter(rule => !filter || !rule.platform || rule.platform === filter)
  const history = works.map(work => ({ work, samples: filter ? work.samples.filter(s => s.platform === filter) : work.samples }))
    .filter(({ samples }) => !filter || samples.length)

  async function save(event, id) {
    if (!event.isTrusted || busy || conflict) return
    const text = draft?.text.trim()
    if (id == null ? !text || text.length > 400 : draft) return
    try {
      const body = { workId, revision, requestId: crypto.randomUUID() }
      if (id != null) await submit({ ...body, action: 'retire', id })
      else {
        const { category, platform } = draft
        await submit({ ...body, action: 'experience', category, platform, text })
        setFilter(platform)
        setDraft(null)
      }
    } catch (err) {
      if (err.status === 409 && draft) setDraft({ ...draft, conflict: true })
      setError(err.message)
    }
  }

  return <details className="production-progress work-journal experience-library"
    onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>系列经验库 · {rules.length} 条经验 · {works.length} 部历史作品</summary>
    {open && <>
      <div className="session-create">
        <SelectControl label="筛选平台" menuClassName="draft-menu" choices={choices} value={filter} onValueChange={setFilter} />
        {!draft && <Action className="btn btn-pill btn-sm" disabled={busy}
          onClick={() => setDraft({ revision, category: 'general', platform: filter, text: '' })}>新增经验</Action>}
      </div>
      {draft && <div className="journal-editor">
        {conflict && <div role="alert">系列经验版本冲突，未保存的经验只读。</div>}
        <div className="session-create">
          <SelectControl label="经验分类" menuClassName="draft-menu" choices={Object.entries(experienceCategories)} value={draft.category}
            disabled={busy || conflict} onValueChange={category => setDraft({ ...draft, category })} />
          <SelectControl label="适用平台" menuClassName="draft-menu" choices={choices} value={draft.platform}
            disabled={busy || conflict} onValueChange={platform => setDraft({ ...draft, platform })} />
        </div>
        <textarea aria-label="经验内容" rows={3} maxLength={400} disabled={busy} readOnly={!!conflict} value={draft.text}
          onChange={event => setDraft({ ...draft, text: event.target.value })} />
        <div className="session-create">
          {!conflict && <Action className="btn btn-primary btn-sm" disabled={busy || !draft.text.trim()} onClick={event => save(event)}>确认经验</Action>}
          <Action className="btn btn-pill btn-sm" disabled={busy} onClick={() => setDraft(null)}>{conflict ? '丢弃未保存内容' : '取消'}</Action>
        </div>
      </div>}
      <h3>已确认经验（{applicable.length}）</h3>
      {applicable.map(rule => <article key={rule.id}>
        <header><strong>{experienceCategories[rule.category]} · {platformName(rule.platform)}</strong>
          <Action className="btn btn-pill btn-sm" disabled={busy || !!draft} onClick={event => save(event, rule.id)}>撤销</Action>
        </header>
        <div>{rule.text}</div>
        <small>来源 · {experienceTitle(rule)} · {experienceTime(rule.at)}</small>
      </article>)}
      <h3>历史作品（{history.length}）</h3>
      {history.map(({ work, samples }) => <ExperienceWork key={work.workId} work={work} samples={samples} platformName={platformName} />)}
    </>}
  </details>
}

function JournalEntry({ entry, label }) {
  const { at, kind, done, next, position, text, changes } = entry
  return <article>
    <small>{label}{kind && ` · ${kinds[kind] || kind}`} · <time dateTime={at}>{new Date(at).toLocaleString('zh-CN')}</time></small>
    {text && <div>{text}</div>}
    {done && <div>已做 · {done}</div>}
    {position && <div>当前位置 · {position}</div>}
    {next && <div>下一步 · {next}</div>}
    {!!changes?.length && <small>记录时较上次快照 · {changes.join('、')}</small>}
  </article>
}

const journalLabels = { note: 'AI 记录（非验收）', decision: '人工决定', clear: '已撤销人工决定', snapshot: '工程快照' }

function WorkJournal({ workId, context: { journal, checkpoint }, busy, submit, setError }) {
  const { latest, decision, changes, history, stale, revision } = journal
  const [draft, setDraft] = useState(null)
  // Never rebase unsaved text onto a refreshed decision or project checkpoint.
  const version = JSON.stringify([revision, checkpoint])
  const conflict = draft && (draft.conflict || draft.version !== version)
  async function save(event, action) {
    if (!event.isTrusted || busy || conflict) return
    const text = draft?.text.trim()
    if (action === 'decision' ? !text || text === decision?.text : !decision || draft) return
    try {
      const body = { action, workId, revision, checkpoint, requestId: crypto.randomUUID() }
      if (action === 'decision') body.text = text
      await submit(body)
      setDraft(null)
    } catch (err) {
      if (err.status === 409 && draft) setDraft({ ...draft, conflict: true })
      setError(err.message)
    }
  }
  return <section className="production-progress work-journal" aria-label="续做记录">
    <header><h3>续做记录</h3>
      {!draft && <div className="session-create">
        <Action className="btn btn-pill btn-sm" disabled={busy} onClick={() => setDraft({ version, text: decision?.text || '' })}>
          {decision ? '编辑决定' : '写下决定'}
        </Action>
        {decision && <Action className="btn btn-pill btn-sm" disabled={busy} onClick={event => save(event, 'clear')}>撤销当前决定</Action>}
      </div>}
    </header>
    {latest && <JournalEntry entry={latest} label="最新 AI 记录（非验收）" />}
    {latest && stale && <div role="status">AI 记录后，工程、采用版本、系列经验或人工决定已变化</div>}
    {!!changes.length && <small>当前较上次快照 · {changes.join('、')}</small>}
    {decision && <JournalEntry entry={decision} label="当前人工决定" />}
    {draft && <div className="journal-editor">
      {conflict && <div role="alert">记录或工程版本冲突，未保存的决定只读。</div>}
      <textarea aria-label="人工决定" maxLength={600} rows={3} disabled={busy} readOnly={!!conflict} value={draft.text}
        onChange={event => setDraft({ ...draft, text: event.target.value })} />
      <div className="session-create">
        {!conflict && <Action className="btn btn-primary btn-sm" disabled={busy || !draft.text.trim() || draft.text.trim() === decision?.text}
          onClick={event => save(event, 'decision')}>{decision ? '更新决定' : '保存决定'}</Action>}
        <Action className="btn btn-pill btn-sm" disabled={busy} onClick={() => setDraft(null)}>{conflict ? '丢弃未保存内容' : '取消编辑'}</Action>
      </div>
    </div>}
    {!!history.length && <details>
      <summary>{history.length === 30 ? '最近 30 条记录' : `历史记录（${history.length}）`}</summary>
      {history.map((entry, index) => <JournalEntry key={`${entry.at}-${index}`} entry={entry} label={journalLabels[entry.type]} />)}
    </details>}
  </section>
}

export function WorkSessions({ workId }) {
  const [kind, setKind] = useState('idea')
  const { data, loading, busy, error, setError, refresh, submit } = useSessions(workId)
  async function openSession(event, item) {
    if (!event.isTrusted || busy || !data) return
    // Reserve the tab during user activation, then detach it before any navigation.
    const tab = window.open('about:blank', '_blank')
    if (!tab) return setError('浏览器已拦截新标签页')
    try {
      tab.opener = null
      const body = item ? { action: 'resume', workId, id: item.id } : {
        action: 'create', workId, kind, revision: data.revision, requestId: crypto.randomUUID(),
      }
      if (data.context?.checkpoint) body.checkpoint = data.context.checkpoint
      const { url } = await submit(body)
      if (typeof url !== 'string' || !/^http:\/\/127\.0\.0\.1:30141\/\?session=(?:[a-zA-Z0-9._~-]|%[a-fA-F0-9]{2})+$/.test(url)) {
        throw new Error('Pi Web 会话地址无效')
      }
      tab.location.replace(url)
    } catch (err) {
      tab.close()
      setError(err.message)
    }
  }
  return <section className="work-sessions" aria-label="AI 创作" aria-busy={busy}>
    <div className="session-create">
      <SelectControl label="工作类型" menuClassName="draft-menu" choices={Object.entries(kinds)}
        value={kind} onValueChange={setKind} disabled={busy} />
      <Action className="btn btn-primary btn-sm" disabled={busy || !data} onClick={event => openSession(event)}>新建并打开 Pi Web 会话</Action>
    </div>
    {data && <small>{modelLabel(data.preferences[kind])}</small>}
    <ContextSummary context={data?.context} kind={kind} />
    <ProductionProgress progress={data?.context?.progress} busy={busy} refresh={refresh} />
    {data?.context?.experience && <ExperienceLibrary key={`experience:${workId}`} workId={workId} experience={data.context.experience} busy={busy} submit={submit} setError={setError} />}
    {data?.context?.journal && <WorkJournal key={workId} workId={workId} context={data.context} busy={busy} submit={submit} setError={setError} />}
    <FormError message={error} />
    <header><h3>关联会话</h3>
      <Action className="btn btn-soft btn-sm" disabled={busy} onClick={() => refresh()}>刷新会话</Action>
    </header>
    {loading && <InlineSkeleton label="正在读取会话…" rows={2} compact />}
    {data && (data.items.length ? <ul>{data.items.map(item => <li key={item.id}>
      <div>{kinds[item.kind]}<small><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString('zh-CN')}</time> · {modelLabel(item.model)}</small></div>
      <Action className="btn btn-pill btn-sm" disabled={busy} onClick={event => openSession(event, item)}>继续</Action>
    </li>)}</ul> : !loading && <p className="section-empty">暂无关联会话</p>)}
  </section>
}

export function ModelPreferences() {
  const [open, setOpen] = useState(false)
  return <>
    <Action className="btn btn-pill btn-sm" aria-haspopup="dialog" onClick={() => setOpen(true)}>模型偏好</Action>
    {open && <PreferencesDialog close={() => setOpen(false)} />}
  </>
}

export function PreferencesDialog({ close }) {
  const { data, loading, saving, busy, error, refresh, submit } = useSessions()
  const [draft, setDraft] = useState(null)
  const preferences = draft ?? data?.preferences
  const choices = [['', '跟随 Pi 默认'], ...(data?.models || []).map(model =>
    [modelKey(model), `${model.name} · ${model.provider} / ${model.modelId}`])]
  function change(kind, key) {
    const next = { ...preferences }
    if (key) {
      const [provider, modelId] = JSON.parse(key)
      next[kind] = { provider, modelId }
    } else delete next[kind]
    setDraft(next)
  }
  async function save(event) {
    if (!event.isTrusted || busy || !draft) return
    try {
      await submit({ action: 'preferences', preferences, revision: data.revision })
      setDraft(null)
    } catch (err) {
      if (err.status === 409) setDraft(null)
    }
  }
  return <Modal id="model-preferences" titleId="model-preferences-title" className="dialog-md" setDialog={close}>
    <DialogHeader id="model-preferences" titleId="model-preferences-title" title="模型偏好" closeLabel="关闭模型偏好" />
    <div className="dialog-body" aria-busy={busy}>
      <FormError message={error} />
      {loading && <InlineSkeleton label="正在读取模型偏好…" rows={4} compact />}
      {preferences && Object.entries(kinds).map(([kind, label]) => {
        const value = modelKey(preferences[kind])
        const options = choices.some(([key]) => key === value) ? choices : [...choices, [value, modelLabel(preferences[kind])]]
        return <div className="model-choice" key={kind}>
          <span>{label}</span>
          <SelectControl label={`${label}默认模型`} menuClassName="draft-menu" choices={options} value={value}
            disabled={busy} onValueChange={key => change(kind, key)} />
        </div>
      })}
    </div>
    <footer className="dialog-footer">
      <Action className="btn btn-pill" disabled={busy} onClick={() => { setDraft(null); refresh() }}>刷新偏好</Action>
      <Action className="btn btn-primary" disabled={busy || !draft} onClick={save}>{saving ? '保存中…' : '保存偏好'}</Action>
    </footer>
  </Modal>
}
