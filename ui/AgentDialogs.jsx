import React, { useEffect, useState } from 'react'
import { basePlatform } from '../content-key.mjs'
import { resolveLocalCopy } from '../publish-material.mjs'
import { hasDedicatedCopy, hasNonVideo, materialKind, nonVideo, materialError, PlatformMaterial } from './PlatformMaterial'
import { Logo, useDesk } from './shared'
import { Cancel, DialogHeader, FormError, Modal, publishPlatforms, useDialogSave } from './DialogParts'
import { FilterSelect } from './ViewParts'
import { PlatformTime, PublishSchedule, ScheduleEditor, ScheduleIcon, SchedulePreview, usePublishSchedule } from './PublishSchedule'
import { aliasMap, canonicalAccount } from '../accounts.mjs'

const activeStatuses = new Set(['queued', 'running', 'awaiting_login', 'awaiting_user'])

function modelLabel({ provider, id, name }) {
  return name && name !== id ? `${name}（${provider} / ${id}）` : `${provider} / ${id}`
}

function modelValue(model) {
  return model ? JSON.stringify({ provider: model.provider, id: model.id }) : ''
}

function ModelPicker({ id, request, saved }) {
  const [attempt, retry] = useState(0)
  const [list, setList] = useState(null)
  const [failed, setFailed] = useState(false)
  const savedValue = modelValue(saved)
  useEffect(() => {
    let current = true
    request('/api/agent/models').then(result => {
      if (current) setList(result)
    }).catch(() => { if (current) setFailed(true) })
    return () => { current = false }
  }, [request, attempt])
  const hint = failed ? '模型列表暂时无法读取。' : !list ? '正在读取可选模型…' : ''
  return <div id={id} className="wide agent-model-field">
    <label>Agent 模型<select name="model" defaultValue={savedValue}>
      <option value="">{list?.defaultModel ? `跟随 Pi 默认（当前为 ${modelLabel(list.defaultModel)}）` : '跟随 Pi 默认'}</option>
      {saved && <option value={savedValue}>{modelLabel(saved)} · 已保存</option>}
      {list?.models.filter(model => modelValue(model) !== savedValue).map(model => <option key={modelValue(model)} value={modelValue(model)}>{modelLabel(model)}</option>)}
    </select></label>
    {hint && <small className="work-sub" role="status">{hint}</small>}
    <button type="button" className="text-button" hidden={!failed} onClick={() => { setFailed(false); retry(value => value + 1) }}>重试加载模型</button>
  </div>
}

export function RetryTaskDialog({ task, ...props }) {
  const { workById, platform } = useDesk()
  const { error, busy, save } = useDialogSave(props)
  const [reply, setReply] = useState(task.result?.userReply ?? '')
  const binding = task.result?.accountBinding
  const title = workById(task.workId)?.title ?? task.workId
  const place = platform(task.platform)?.name ?? task.platform
  const materials = task.details?.materials
  const depth = Number.isInteger(task.result?.retryDepth) ? task.result.retryDepth : 0
  const ready = reply.trim().length >= 4
  function send(dispatch) {
    if (!ready || busy) return
    void save(async () => {
      const { catalog } = await props.request('/api/agent/retry', { id: task.id, reply: reply.trim(), ...(dispatch ? {} : { dispatch: false }) })
      return { catalog }
    })
  }
  return <Modal id="agent-retry" titleId="agent-retry-title" className="dialog-md" setDialog={props.setDialog}>
    <form id="agent-retry-form" onSubmit={event => { event.preventDefault(); send(true) }}>
      <DialogHeader id="agent-retry" titleId="agent-retry-title" title="回复失败任务" subtitleId="agent-retry-task">{title} · {place}</DialogHeader>
      <div className="dialog-body fields">
        <dl className="bot-publish-facts wide">
          <div><dt>原任务</dt><dd>{task.id} · {task.statusLabel}</dd></div>
          <div><dt>失败原因</dt><dd>{typeof task.result?.message === 'string' ? task.result.message.split(/\r?\n/)[0].slice(0, 200) : '未记录'}</dd></div>
          <div><dt>目标账号</dt><dd>{binding ? `${binding.account} · ${binding.profileName}` : task.result?.expectedAccount || '沿用原方式'}</dd></div>
          <div><dt>当前素材</dt><dd>{materials?.title || '未读取到标题'}</dd></div>
          <div><dt>已重新派发</dt><dd>{depth ? `${depth} 次` : '未重新派发'}</dd></div>
        </dl>
        <label className="wide">回复
          <textarea rows={3} maxLength={500} value={reply} disabled={busy}
            onChange={event => setReply(event.target.value)} />
        </label>
        <FormError id="agent-retry-error" message={error} />
      </div>
      <footer className="dialog-footer"><Cancel id="agent-retry" />
        <button type="button" className="btn btn-pill" disabled={busy || !ready} onClick={() => send(false)}>仅记录回复</button>
        <button type="submit" className="btn btn-primary" disabled={busy || !ready}>{busy ? '处理中…' : '按回复重新准备'}</button>
      </footer>
    </form>
  </Modal>
}

export function EnqueueDialog({ work, ...props }) {
  const desk = useDesk()
  const { error, setError, busy, save } = useDialogSave(props)
  const active = new Set(desk.publishTasks.filter(task => task.workId === work.id && activeStatuses.has(task.status)).map(task => task.platform))
  const platforms = publishPlatforms(work, desk)
  const ready = id => work.channels[id]?.status === 'prepared' && !materialError(work, id)
  const draft = props.dialog?.accountDraft
  const requested = props.dialog?.platformId
  const [manual, setManual] = useState(props.dialog?.method === 'manual')
  const [manualId, setManualId] = useState(() => platforms.find(item => item.id === requested)?.id
    ?? platforms.find(({ id }) => ready(id))?.id ?? platforms.find(({ id }) => !materialError(work, id))?.id ?? platforms[0]?.id)
  const [liveDraft, setLiveDraft] = useState(null)
  const [copyDirty, setCopyDirty] = useState(false)
  const [botFields, setBotFields] = useState({ note: draft?.note ?? props.dialog?.note ?? '', model: draft?.model })
  const [accounts, setAccounts] = useState(null)
  const [accountsError, setAccountsError] = useState('')
  const [accountsAttempt, retryAccounts] = useState(0)
  const [targets, setTargets] = useState(draft?.targets ?? {})
  const [reading, setReading] = useState(true)
  const aliases = aliasMap(accounts?.aliases)

  function accountGroups(data, key) {
    const id = basePlatform(key)
    const names = aliasMap(data?.aliases)
    const groups = new Map()
    for (const row of data?.accounts ?? []) {
      if (row.platform !== id) continue
      const name = row.canonical || canonicalAccount(id, row.account, names)
      const group = groups.get(name) ?? { account: name, aliases: [], binding: null }
      group.aliases.push(row.account)
      group.binding ||= row.binding ?? null
      groups.set(name, group)
    }
    for (const binding of data?.bindings ?? []) {
      if (binding.platform !== id) continue
      const name = canonicalAccount(id, binding.account, names)
      const group = groups.get(name) ?? { account: name, aliases: [binding.account], binding: null }
      group.binding = binding
      groups.set(name, group)
    }
    return [...groups.values()]
  }
  function originalAccounts(id) {
    return [...new Set([work.channels[id]?.account, work.channels[id]?.configuredAccount].filter(value => value?.trim()))]
  }
  const targetValue = group => ({ account: group.account, id: group.binding?.id ?? null, revision: group.binding?.revision ?? null })

  useEffect(() => {
    setLiveDraft(null)
    setCopyDirty(false)
    if (!manual || !manualId || manualId === 'stickers') return
    const controller = new AbortController()
    const query = new URLSearchParams({ workId: work.id, platform: manualId })
    props.request(`/api/publish?${query}`, undefined, controller.signal).then(data => {
      if (!controller.signal.aborted && data?.materials && data?.materialKey) setLiveDraft(data)
    }).catch(() => {})
    return () => controller.abort()
  }, [manual, manualId, work.id, props.request])

  useEffect(() => {
    if (manual) return
    const controller = new AbortController()
    setReading(true)
    setAccountsError('')
    props.request('/api/accounts', undefined, controller.signal).then(data => {
      if (controller.signal.aborted) return
      setAccounts(data)
      setTargets(current => {
        const next = { ...current }
        for (const { id } of platforms) {
          // A selection, including an explicit empty one, survives every reread.
          if (Object.hasOwn(current, id)) continue
          const groups = accountGroups(data, id)
          const configured = originalAccounts(id)
          const names = aliasMap(data.aliases)
          const identity = work.channels[id]?.accountIdentity
          const matches = identity ? groups.filter(group => group.binding?.nativeType === identity.nativeType && group.binding?.nativeId === identity.nativeId)
            : groups.filter(group => configured.some(value => group.account === canonicalAccount(basePlatform(id), value, names) || group.aliases.includes(value)))
          const bound = groups.filter(group => group.binding)
          if (matches.length === 1) next[id] = targetValue(matches[0])
          else if (configured.length === 1 && matches.length === 0) next[id] = { account: configured[0], id: null, revision: null }
          else if (bound.length === 1) next[id] = targetValue(bound[0])
        }
        return next
      })
    }).catch(reason => { if (!controller.signal.aborted) setAccountsError(reason.message) })
      .finally(() => { if (!controller.signal.aborted) setReading(false) })
    return () => controller.abort()
  }, [manual, props.request, accountsAttempt, work.id])

  function targetState(id) {
    const groups = accountGroups(accounts, id)
    const bound = groups.filter(group => group.binding)
    const target = targets[id]
    const group = groups.find(group => group.account === canonicalAccount(basePlatform(id), target?.account, aliases))
    const currentBinding = group?.binding
    let issue = ''
    if (target?.account && ((target.id && !currentBinding) || (currentBinding && (target.id !== currentBinding.id || target.revision !== currentBinding.revision)))) issue = '目标账号绑定已变化，请重新选择目标账号。'
    else if (nonVideo(work, id) && !bound.length) issue = `${id === 'wechat' || id === 'wechat__image_set' ? '公众号纯图片' : desk.platform(id)?.name ?? id}需要绑定目标账号和登录环境。`
    else if (bound.length && !target?.account) issue = '请选择目标账号。'
    else if (bound.length && !currentBinding) issue = '目标账号未绑定登录环境。'
    if (nonVideo(work, id) && currentBinding) {
      const identity = work.channels[id]?.accountIdentity
      const mismatch = identity ? identity.nativeType !== currentBinding.nativeType || identity.nativeId !== currentBinding.nativeId
        : originalAccounts(id).some(name => canonicalAccount(basePlatform(id), name, aliases) !== group.account)
      if (mismatch) issue = `所选目标账号与作品登记的${basePlatform(id) === 'wechat' ? '公众号' : '账号'}不一致。`
    }
    const binding = !issue && target?.id && target.id === currentBinding?.id && target.revision === currentBinding.revision ? currentBinding : null
    return { bound, target, binding, issue }
  }
  const available = platforms.filter(({ id }) => !materialError(work, id) &&
    (manual || (!active.has(id) && (!nonVideo(work, id) || targetState(id).binding))))
  const [selection, setSelection] = useState(() => new Set(draft?.platforms ?? (requested ? [requested] : platforms.filter(({ id }) => ready(id)).map(item => item.id))))
  const selected = available.filter(({ id }) => manual ? id === manualId : selection.has(id)).map(item => item.id)
  const mixed = hasNonVideo(work)
  const platformCount = new Set(selected.map(basePlatform)).size
  function channelName(id) {
    const base = basePlatform(id)
    const name = desk.platformShortNames[base] ?? desk.platform(base)?.name ?? base
    if (!mixed || base === 'stickers') return name
    const type = { video: '视频', image_set: '图文', article: '文章' }[materialKind(work, id)]
    return `${name} · ${type}`
  }
  const [date, time] = (props.dialog?.scheduledAt || '').split('T')
  const initialPlan = time ? { timed: true, date, time, overrides: {} } : draft?.schedule
  const schedule = usePublishSchedule(initialPlan, selected, setError, channelName, manual)
  function changeMethod(nextManual, form) {
    if (nextManual === manual || busy) return
    if (nextManual) {
      const values = new FormData(form)
      setBotFields({ note: values.get('note'), model: values.get('model') })
      if (selected.length === 1) setManualId(selected[0])
    } else {
      setReading(true)
      if (selection.size <= 1 && manualId) setSelection(new Set([manualId]))
    }
    setError('')
    setManual(nextManual)
  }
  const { plan } = schedule
  const selectable = available.filter(({ id }) => !plan.timed || id !== 'stickers')
  function select(ids) {
    if (busy) return
    setSelection(new Set(ids))
    setError('')
  }
  function manageAccounts(id, form) {
    const values = new FormData(form)
    props.setDialog({ type: 'accounts', platform: basePlatform(id), returnEnqueue: {
      ...props.dialog, method: 'bot', scheduledAt: undefined, accountDraft: { platforms: [...selection], targets, schedule: plan, note: values.get('note'), model: values.get('model') },
    } })
  }
  function submit(event) {
    event.preventDefault()
    if (manual || busy || reading || accountsError) return
    if (!selected.length) return setError('请至少勾选一个平台。')
    const scheduleError = schedule.validate()
    if (scheduleError) return setError(scheduleError)
    const choices = {}
    const imageKeys = {}
    for (const id of selected) {
      if (nonVideo(work, id) && work.channels[id]?.materialKey) imageKeys[id] = work.channels[id].materialKey
      const { target, binding, issue } = targetState(id)
      if (issue) return setError(`${desk.platform(id)?.name ?? id} · ${issue}`)
      if (binding && target?.id === binding.id) choices[id] = { id: target.id, revision: target.revision }
    }
    const form = new FormData(event.currentTarget)
    const note = form.get('note').trim()
    const model = JSON.parse(form.get('model') || 'null')
    void save(async () => {
      for (const id of selected) {
        if (!nonVideo(work, id) || imageKeys[id]) continue
        const query = new URLSearchParams({ workId: work.id, platform: id })
        const fetched = await props.request(`/api/publish?${query}`)
        if (fetched?.materialKey) imageKeys[id] = fetched.materialKey
      }
      const data = { workId: work.id, platforms: selected, note, autoStart: true, model,
        ...(plan.timed ? { schedules: schedule.schedules } : {}),
        ...(Object.keys(imageKeys).length ? { imageKeys } : {}),
        ...(Object.keys(choices).length ? { accounts: choices } : {}) }
      const { catalog } = await props.request('/api/agent/tasks', data)
      return { catalog }
    })
  }
  const kindOrder = [['video', '视频'], ['image_set', '图文'], ['article', '文章']]
  const manualGroups = kindOrder
    .map(([kind, heading]) => ({ kind, heading, items: platforms.filter(({ id }) => materialKind(work, id) === kind) }))
    .filter(group => group.items.length > 0)
  const groupedManual = manualGroups.length > 1
  const platformName = pid => desk.platform(pid)?.name ?? pid
  const manualMaterialKey = manualId && nonVideo(work, manualId)
    ? (liveDraft?.materialKey || work.channels[manualId]?.materialKey || resolveLocalCopy(work, manualId, platformName).materialKey || '')
    : ''
  function configureMaterials() {
    props.setDialog({ type: 'material-paths', workId: work.id, platformId: manualId,
      parent: { ...props.dialog, platformId: manualId, method: 'manual', scheduledAt: undefined,
        accountDraft: { platforms: [...selection], targets, schedule: plan, ...botFields } } })
  }
  const renderManualChip = ({ id }) => {
    const problem = materialError(work, id)
    const base = basePlatform(id)
    const chipName = groupedManual ? (desk.platformShortNames[base] ?? desk.platform(base)?.name ?? base) : channelName(id)
    const own = hasDedicatedCopy(work, id)
    const isPicked = manualId === id && (selected.includes(id) || Boolean(problem && !nonVideo(work, id)))
    return <label key={id} className={`agent-check${isPicked ? ' is-selected' : ''}`}>
      <input type="radio" name="platforms" value={id} checked={isPicked}
        disabled={(Boolean(problem) && (id === 'stickers' || nonVideo(work, id))) || (plan.timed && id === 'stickers') || (copyDirty && id !== manualId)}
        onChange={() => setManualId(id)} />
      <Logo id={id} small /><span className="ps-plat-label">{chipName}</span>
      {own && <span className="ps-own-tag">专属</span>}
      {problem && <span className="form-error">{problem}</span>}
    </label>
  }
  const close = next => { if (!busy) props.setDialog(next ?? props.dialog?.returnHandoff ?? null) }
  const invalid = !manual && selected.some(id => targetState(id).issue)
  const timingError = schedule.validate()
  return <Modal id="agent-enqueue" titleId="agent-enqueue-title" className="publish-dialog" setDialog={close}>
    <form id="agent-enqueue-form" data-work-id={work.id} onSubmit={submit}>
      <DialogHeader id="agent-enqueue" titleId="agent-enqueue-title" title={manual ? '发布作品' : props.dialog?.returnHandoff ? '交接给 发布 Bot' : '交给发布 Bot'} />
      <div className="ps-sheet">
        <SchedulePreview work={work} selected={selected} schedule={schedule} previewId={manual ? manualId : null} />
        <div className="ps-main">
        <PublishSchedule schedule={schedule} busy={busy} manual={manual} onMethodChange={changeMethod} />
        {manual ? <>
          <div className="ps-spread ps-platforms"><h3>发布平台</h3>
            {manualId && manualId !== 'stickers' && !nonVideo(work, manualId) &&
              <button type="button" className="text-button" disabled={copyDirty} onClick={configureMaterials}>设置{platformName(manualId)}素材</button>}
          </div>
          <div id="agent-plat-checks" className={`ps-manual${groupedManual ? ' is-grouped' : ''}`} role="radiogroup" aria-label="发布平台">
            {groupedManual ? manualGroups.map(group => <div key={group.kind} className="ps-kind-group">
              <span className="ps-kind-title">{group.heading}</span>
              <div className="ps-manual-grid">{group.items.map(renderManualChip)}</div>
            </div>) : platforms.map(renderManualChip)}
          </div>
          {!platforms.length && <FormError message="这件作品暂无可发布的平台。" />}
          {selected.length === 1 && manualId !== 'stickers' && <PlatformMaterial key={manualId} work={work} id={manualId}
            platformName={platformName} editable liveDraft={liveDraft}
            request={props.request} refresh={props.refresh}
            onDraftChange={setLiveDraft} onDirtyChange={setCopyDirty} />}
        </> : <>
        <div className="ps-spread ps-platforms">
          <h3>发布平台 <small id="agent-pick-summary">{available.length ? `${platformCount} 个平台 · ${selected.length} 项` : '这件作品当前没有可入队的待发平台'}</small></h3>
          {plan.timed && Object.keys(plan.overrides).length > 0 && <button type="button" className="text-button" disabled={busy} onClick={() => schedule.update({ overrides: {} })}>全部跟随统一时间</button>}
        </div>
        <div className="ps-spread enqueue-targets-head">
          <div className="pick-tools">
            <button type="button" className="text-button" data-agent-select="ready" disabled={busy} onClick={() => select(selectable.filter(({ id }) => ready(id)).map(item => item.id))}>仅选已备稿</button>
            <button type="button" className="text-button" data-agent-select="all" disabled={busy} onClick={() => select(selectable.map(item => item.id))}>全选</button>
            <button type="button" className="text-button" data-agent-select="none" disabled={busy} onClick={() => select([])}>清空</button>
          </div>
          <button type="button" className="text-button" disabled={reading || busy} onClick={() => retryAccounts(value => value + 1)}>重新读取账号</button>
        </div>
        <div id="agent-plat-checks" className={`agent-plat-checks enqueue-targets${mixed ? ' mixed-content' : ''}`} aria-busy={reading}>
          {reading && <p role="status">正在读取目标账号…</p>}
          <FormError message={accountsError} />
          {platforms.map(({ id, name }) => {
            const checked = selected.includes(id)
            const written = nonVideo(work, id)
            const problem = materialError(work, id)
            const disabled = !available.some(item => item.id === id) || (plan.timed && id === 'stickers')
            const shortName = channelName(id)
            const { bound, target, binding, issue } = targetState(id)
            const legacy = !written && !bound.length && !target?.id
            const account = legacy ? originalAccounts(id).join('、') : target?.account
            return <section className={`ps-row${checked ? ' enqueue-target' : ' ps-off'}`} key={id} aria-label={checked ? `${name}目标账号` : undefined}>
              <label className="agent-check">
                <input type="checkbox" name="platforms" value={id} data-ready={ready(id) ? '1' : '0'} disabled={busy || disabled} checked={checked}
                  onChange={event => select(event.target.checked ? [...selected, id] : selected.filter(value => value !== id))} />
                <Logo id={id} small /><span className="agent-plat-name">{shortName}</span>
                {active.has(id) ? <span className="agent-plat-tag queued">队列中</span> : ready(id) && <span className="agent-plat-tag ready">已备稿</span>}
              </label>
              <PlatformTime schedule={schedule} id={id} name={shortName} checked={checked} busy={busy} />
              {written && (checked || problem || !binding) && <PlatformMaterial work={work} id={id} platformName={platformName} />}
              {checked && !written && id !== 'stickers' && mixed && <details className="video-preview">
                <summary>{shortName}素材</summary><PlatformMaterial work={work} id={id} platformName={platformName} />
              </details>}
              {!written && problem && <p className="form-error material-issue" role="alert">{problem}</p>}
              {accounts && (checked || (written && !active.has(id) && !problem)) && <>
              {(!written || bound.length > 0) && <FilterSelect name="account" label={`${name}目标账号`}
                choices={bound.length ? [[ '', '未选择目标账号' ], ...bound.map(group => [group.account,
                  `${group.account} · 登录环境 ${group.binding.profileName || '名称未记录'} · ${group.binding.displayName || group.account}`]) ] : [['legacy', '沿用作品原账号']]}
                filter={{ account: bound.length ? (!issue && binding ? target.account : '') : legacy ? 'legacy' : '' }} disabled={reading || busy}
                setFilter={next => {
                  const group = bound.find(group => group.account === next.account)
                  setTargets(current => ({ ...current, [id]: group ? targetValue(group) : { account: '', id: null, revision: null } }))
                  setError('')
                }} menuClassName="account-profile-menu" />}
              <div className="ps-account">
              {(legacy || account) && <dl className="account-binding-data">
                <div><dt>目标账号</dt><dd>{account || '作品未登记账号'}</dd></div>
                <div><dt>登录环境</dt><dd>{binding ? binding.profileName || '名称未记录' : '未绑定'}</dd></div>
              </dl>}
              {binding && <details className="account-native-details"><summary>账号资料</summary>
                <dl className="account-binding-data"><div><dt>实读账号</dt><dd>{binding.displayName || binding.account}</dd></div>
                  <div><dt>平台账号 ID</dt><dd>{binding.nativeId}</dd></div>
                  {binding.verifiedAt && <div><dt>核验时间</dt><dd><time dateTime={binding.verifiedAt}>{desk.when(binding.verifiedAt)}</time></dd></div>}
                </dl>
              </details>}
              <button type="button" className="text-button" disabled={busy} onClick={event => manageAccounts(id, event.currentTarget.form)}>账号管理</button>
              </div>
              {issue && <p className="form-error material-issue" role="alert">{issue}</p>}
              </>}
            </section>
          })}
        </div>
        <div className="fields ps-options">
        <ModelPicker id="enqueue-model-field" request={props.request} saved={botFields.model ? JSON.parse(botFields.model) : undefined} />
        <label className="wide">发布准备要求（可选）<textarea name="note" maxLength={500} rows={2} defaultValue={botFields.note} /></label>
        </div>
        </>}
        <FormError id="agent-enqueue-error" message={timingError || error || (manual && props.actionError)} />
        <footer className="dialog-footer">
          <Cancel id="agent-enqueue">{props.dialog?.returnHandoff ? '返回交接' : '取消'}</Cancel>
          {manual ? <button key="manual" type="button" className="btn btn-primary" id="agent-enqueue-submit"
            data-method="manual" data-launch={work.id} data-channel={manualId}
            data-schedule={schedule.schedules?.[manualId] ?? ''}
            data-material-key={manualMaterialKey}
            disabled={selected.length !== 1 || Boolean(timingError || liveDraft?.materialError) || copyDirty}>打开发布页</button>
          : <button key="bot" type="submit" className="btn btn-primary" id="agent-enqueue-submit" disabled={busy || reading || Boolean(accountsError || timingError) || !selected.length || invalid}>启动发布 Bot（{selected.length}）<ScheduleIcon name="arrow" /></button>}
        </footer>
        </div>
      </div>
    </form>
    {schedule.editing && <ScheduleEditor schedule={schedule} />}
  </Modal>
}
