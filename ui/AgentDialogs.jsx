import React, { useEffect, useState } from 'react'
import { Logo, useDesk } from './shared'
import { Cancel, DialogHeader, FormError, Modal, publishPlatforms, useDialogSave } from './DialogParts'
import { FilterSelect } from './ViewParts'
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
  const hint = failed ? '模型列表暂时无法读取，仍可使用当前选择。' : !list ? '正在读取可选模型…' : list.models.length ? '' : '当前没有其他可选模型。'
  return <div id={id} className="wide agent-model-field">
    <label>Agent 模型<select name="model" defaultValue={savedValue}>
      <option value="">{list?.defaultModel ? `跟随 Pi 默认（当前为 ${modelLabel(list.defaultModel)}）` : '跟随 Pi 默认'}</option>
      {saved && <option value={savedValue}>{modelLabel(saved)} · 已保存</option>}
      {list?.models.filter(model => modelValue(model) !== savedValue).map(model => <option key={modelValue(model)} value={modelValue(model)}>{modelLabel(model)}</option>)}
    </select></label>
    <small className="work-sub" role="status">{hint}</small>
    <button type="button" className="text-button" hidden={!failed} onClick={() => { setFailed(false); retry(value => value + 1) }}>重试加载模型</button>
  </div>
}

export function ModelDialog({ task, ...props }) {
  const { workById, platform } = useDesk()
  const { error, busy, save } = useDialogSave(props)
  const resume = task.status === 'awaiting_login' || task.canResume === true
  const saved = task.result?.model
  function submit(event) {
    event.preventDefault()
    const value = new FormData(event.currentTarget).get('model')
    const change = value === modelValue(saved) ? {} : { model: JSON.parse(value || 'null') }
    void save(async () => {
      const { catalog } = await props.request(resume ? '/api/agent/resume' : '/api/agent/start', { id: task.id, ...change, ...(resume && task.materialChanged ? { refreshMaterials: true } : {}) })
      return { catalog }
    })
  }
  return <Modal id="agent-model-dialog" titleId="agent-model-title" className="dialog-sm" setDialog={props.setDialog}>
    <form id="agent-model-form" onSubmit={submit}>
      <DialogHeader id="agent-model-dialog" titleId="agent-model-title" title="更改 Agent 模型" subtitleId="agent-model-task">
        {workById(task.workId)?.title ?? task.workId} · {platform(task.platform)?.name ?? task.platform}
      </DialogHeader>
      <div className="dialog-body fields">
        <ModelPicker id="task-model-field" saved={saved} request={props.request} />
        <FormError id="agent-model-error" message={error} />
      </div>
      <footer className="dialog-footer"><Cancel id="agent-model-dialog" />
        <button type="submit" className="btn btn-primary" disabled={busy}>{resume ? (task.materialChanged ? '用最新素材继续原页' : task.result?.resumeFromCheckpoint ? '继续原草稿' : task.canResume || task.result?.resumeFromPage ? '继续原页' : '已登录，继续填写') : '启动 Agent'}</button>
      </footer>
    </form>
  </Modal>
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
        <p className="wide dialog-lead">回复会告诉 Bot 这次发生了什么、要改什么；只有「按回复重新准备」才会新建任务。若已在平台发布，请改用任务行的「核对已发」。</p>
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
  const active = new Set((desk.catalog.agentTasks ?? []).filter(task => task.workId === work.id && activeStatuses.has(task.status)).map(task => task.platform))
  const platforms = publishPlatforms(work, desk)
  const available = platforms.filter(({ id }) => !active.has(id))
  const ready = id => work.channels[id]?.status === 'prepared'
  const draft = props.dialog?.accountDraft
  const [selection, setSelection] = useState(() => new Set(draft?.platforms ?? available.filter(({ id }) => ready(id)).map(item => item.id)))
  const selected = available.filter(({ id }) => selection.has(id)).map(item => item.id)
  const [accounts, setAccounts] = useState(null)
  const [accountsError, setAccountsError] = useState('')
  const [accountsAttempt, retryAccounts] = useState(0)
  const [targets, setTargets] = useState(draft?.targets ?? {})
  const [reading, setReading] = useState(true)
  const aliases = aliasMap(accounts?.aliases)

  function accountGroups(data, id) {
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
            : groups.filter(group => configured.some(value => group.account === canonicalAccount(id, value, names) || group.aliases.includes(value)))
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
  }, [props.request, accountsAttempt, work.id])

  function targetState(id) {
    const groups = accountGroups(accounts, id)
    const bound = groups.filter(group => group.binding)
    const target = targets[id]
    const group = groups.find(group => group.account === canonicalAccount(id, target?.account, aliases))
    const currentBinding = group?.binding
    let issue = ''
    if (target?.account && ((target.id && !currentBinding) || (currentBinding && (target.id !== currentBinding.id || target.revision !== currentBinding.revision)))) issue = '目标账号绑定已变化，请重新选择目标账号。'
    else if (bound.length && !target?.account) issue = '请选择目标账号。'
    else if (bound.length && !currentBinding) issue = '目标账号未绑定登录环境。'
    const binding = target?.id && target.id === currentBinding?.id && target.revision === currentBinding.revision ? currentBinding : null
    return { bound, target, binding, issue }
  }
  function select(ids) {
    if (busy) return
    setSelection(new Set(ids))
    setError('')
  }
  function manageAccounts(id, form) {
    const values = new FormData(form)
    props.setDialog({ type: 'accounts', platform: id, returnEnqueue: {
      ...props.dialog, accountDraft: { platforms: selected, targets, note: values.get('note'), model: values.get('model') },
    } })
  }
  function submit(event) {
    event.preventDefault()
    if (busy || reading || accountsError) return
    if (!selected.length) return setError('请至少勾选一个平台。')
    const choices = {}
    for (const id of selected) {
      const { target, binding, issue } = targetState(id)
      if (issue) return setError(`${desk.platform(id)?.name ?? id} · ${issue}`)
      if (binding && target?.id === binding.id) choices[id] = { id: target.id, revision: target.revision }
    }
    const form = new FormData(event.currentTarget)
    const data = { workId: work.id, platforms: selected, note: form.get('note').trim(), autoStart: true, model: JSON.parse(form.get('model') || 'null'),
      ...(Object.keys(choices).length ? { accounts: choices } : {}) }
    void save(async () => {
      const { catalog } = await props.request('/api/agent/tasks', data)
      return { catalog }
    })
  }
  const close = next => { if (!busy) props.setDialog(next ?? props.dialog?.returnHandoff ?? null) }
  const invalid = selected.some(id => targetState(id).issue)
  return <Modal id="agent-enqueue" titleId="agent-enqueue-title" className="dialog-md" setDialog={close}>
    <form id="agent-enqueue-form" data-work-id={work.id} onSubmit={submit}>
      <DialogHeader id="agent-enqueue" titleId="agent-enqueue-title" title="交接给 Pi 发布 Bot" subtitleId="agent-enqueue-work">{work.series}｜{work.title}</DialogHeader>
      <div className="dialog-body fields">
        <div className="wide"><div className="field-caption-row">
          <span className="field-caption" id="agent-pick-summary">{available.length ? `选择平台（已选 ${selected.length} / ${available.length}）` : '这件作品当前没有可入队的待发平台'}</span>
          <div className="pick-tools">
            <button type="button" className="text-button" data-agent-select="ready" disabled={busy} onClick={() => select(available.filter(({ id }) => ready(id)).map(item => item.id))}>仅选已备稿</button>
            <button type="button" className="text-button" data-agent-select="all" disabled={busy} onClick={() => select(available.map(item => item.id))}>全选</button>
            <button type="button" className="text-button" data-agent-select="none" disabled={busy} onClick={() => select([])}>清空</button>
          </div>
        </div>
        <div id="agent-plat-checks" className="agent-plat-checks">
          {platforms.map(({ id, name }) => <label className="agent-check" key={id}>
            <input type="checkbox" name="platforms" value={id} data-ready={ready(id) ? '1' : '0'} disabled={busy || active.has(id)} checked={!active.has(id) && selection.has(id)}
              onChange={event => select(event.target.checked ? [...selected, id] : selected.filter(value => value !== id))} />
            <Logo id={id} small /><span className="agent-plat-name">{desk.platformShortNames[id] ?? name}</span>
            {active.has(id) ? <span className="agent-plat-tag queued">队列中</span> : ready(id) && <span className="agent-plat-tag ready">已备稿</span>}
          </label>)}
        </div></div>
        <div className="wide enqueue-targets" aria-busy={reading}>
          <div className="enqueue-targets-head"><span className="field-caption">目标账号</span>
            <button type="button" className="text-button" disabled={reading || busy} onClick={() => retryAccounts(value => value + 1)}>重新读取账号</button>
          </div>
          {reading && <p role="status">正在读取目标账号…</p>}
          <FormError message={accountsError} />
          {accounts && selected.map(id => {
            const { bound, target, binding, issue } = targetState(id)
            const name = desk.platform(id)?.name ?? id
            const legacy = !bound.length && !target?.id
            const account = legacy ? originalAccounts(id).join('、') : target?.account
            return <section className="enqueue-target" key={id} aria-label={`${name}目标账号`}>
              <label>{name} · 目标账号<FilterSelect name="account" label={`${name}目标账号`}
                choices={bound.length ? [[ '', '未选择目标账号' ], ...bound.map(group => [group.account,
                  `${group.account} · 登录环境 ${group.binding.profileName || '名称未记录'} · ${group.binding.displayName || group.account}`]) ] : [['legacy', '沿用作品原账号']]}
                filter={{ account: bound.length ? (!issue && binding ? target.account : '') : legacy ? 'legacy' : '' }} disabled={reading || busy}
                setFilter={next => {
                  const group = bound.find(group => group.account === next.account)
                  setTargets(current => ({ ...current, [id]: group ? targetValue(group) : { account: '', id: null, revision: null } }))
                  setError('')
                }} menuClassName="account-profile-menu" /></label>
              {(legacy || account) && <dl className="account-binding-data">
                <div><dt>目标账号</dt><dd>{account || '作品未登记账号'}</dd></div>
                <div><dt>登录环境</dt><dd>{binding ? binding.profileName || '名称未记录' : '未绑定'}</dd></div>
              </dl>}
              {issue && <p className="form-error" role="alert">{issue}</p>}
              {binding && <details className="account-native-details"><summary>账号资料</summary>
                <dl className="account-binding-data"><div><dt>实读账号</dt><dd>{binding.displayName || binding.account}</dd></div>
                  <div><dt>平台账号 ID</dt><dd>{binding.nativeId}</dd></div>
                  {binding.verifiedAt && <div><dt>核验时间</dt><dd><time dateTime={binding.verifiedAt}>{desk.when(binding.verifiedAt)}</time></dd></div>}
                </dl>
              </details>}
              <button type="button" className="text-button" disabled={busy} onClick={event => manageAccounts(id, event.currentTarget.form)}>账号管理</button>
            </section>
          })}
        </div>
        <p className="wide dialog-lead">核对后，请你在平台页面手动点击最终的「发布」。</p>
        <ModelPicker id="enqueue-model-field" request={props.request} saved={draft?.model ? JSON.parse(draft.model) : undefined} />
        <label className="wide">发布准备要求（可选）<textarea name="note" maxLength={500} rows={2} defaultValue={draft?.note ?? props.dialog?.note ?? ''} /></label>
        <FormError id="agent-enqueue-error" message={error} />
      </div>
      <footer className="dialog-footer"><Cancel id="agent-enqueue">{props.dialog?.returnHandoff ? '返回交接' : '取消'}</Cancel>
        <button type="submit" className="btn btn-primary" id="agent-enqueue-submit" disabled={busy || reading || Boolean(accountsError) || !selected.length || invalid}>入队并启动 Bot{selected.length ? `（${selected.length}）` : ''}</button>
      </footer>
    </form>
  </Modal>
}
