import React, { useEffect, useState } from 'react'
import { Logo, useDesk } from './shared'
import { Cancel, DialogHeader, FormError, Modal, publishPlatforms, useDialogSave } from './DialogParts'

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
  const resume = task.status === 'awaiting_login'
  const saved = task.result?.model
  function submit(event) {
    event.preventDefault()
    const value = new FormData(event.currentTarget).get('model')
    const change = value === modelValue(saved) ? {} : { model: JSON.parse(value || 'null') }
    void save(async () => {
      const { catalog } = await props.request(resume ? '/api/agent/resume' : '/api/agent/start', { id: task.id, ...change })
      return { catalog, message: resume ? '已请求 Agent 继续填写' : '已请求启动 Agent' }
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
        <button type="submit" className="btn btn-primary" disabled={busy}>{resume ? '已登录，继续填写' : '启动 Agent'}</button>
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
  const [selection, setSelection] = useState(() => new Set(available.filter(({ id }) => ready(id)).map(item => item.id)))
  const selected = available.filter(({ id }) => selection.has(id)).map(item => item.id)
  function select(ids) {
    setSelection(new Set(ids))
    setError('')
  }
  function submit(event) {
    event.preventDefault()
    if (!selected.length) return setError('请至少勾选一个平台。')
    const form = new FormData(event.currentTarget)
    const data = { workId: work.id, platforms: selected, note: form.get('note').trim(), autoStart: true, model: JSON.parse(form.get('model') || 'null') }
    void save(async () => {
      const { catalog, created } = await props.request('/api/agent/tasks', data)
      return { catalog, message: created.length ? `已为 ${created.length} 个平台入队并请求启动 Agent` : '所选平台已在队列中' }
    })
  }
  return <Modal id="agent-enqueue" titleId="agent-enqueue-title" className="dialog-md" setDialog={props.setDialog}>
    <form id="agent-enqueue-form" data-work-id={work.id} onSubmit={submit}>
      <DialogHeader id="agent-enqueue" titleId="agent-enqueue-title" title="入队并启动 Agent" subtitleId="agent-enqueue-work">{work.series}｜{work.title}</DialogHeader>
      <div className="dialog-body fields">
        <div className="wide"><div className="field-caption-row">
          <span className="field-caption" id="agent-pick-summary">{available.length ? `选择平台（已选 ${selected.length} / ${available.length}，已发或审核中自动跳过）` : '这件作品当前没有可入队的待发平台'}</span>
          <div className="pick-tools">
            <button type="button" className="text-button" data-agent-select="ready" onClick={() => select(available.filter(({ id }) => ready(id)).map(item => item.id))}>仅选已备稿</button>
            <button type="button" className="text-button" data-agent-select="all" onClick={() => select(available.map(item => item.id))}>全选</button>
            <button type="button" className="text-button" data-agent-select="none" onClick={() => select([])}>清空</button>
          </div>
        </div>
        <div id="agent-plat-checks" className="agent-plat-checks">
          {!platforms.length && <span className="gpill">这件作品当前没有可入队的待发平台</span>}
          {platforms.map(({ id, name }) => <label className="agent-check" key={id} title={name}>
            <input type="checkbox" name="platforms" value={id} data-ready={ready(id) ? '1' : '0'} disabled={active.has(id)} checked={!active.has(id) && selection.has(id)}
              onChange={event => select(event.target.checked ? [...selected, id] : selected.filter(value => value !== id))} />
            <Logo id={id} small /><span className="agent-plat-name">{desk.platformShortNames[id] ?? name}</span>
            {active.has(id) ? <span className="agent-plat-tag queued">队列中</span> : ready(id) && <span className="agent-plat-tag ready">已备稿</span>}
          </label>)}
        </div></div>
        <p className="wide dialog-lead">Agent 会逐个平台填写表单。核对后，请你在平台页面手动点击最终的「发布」。</p>
        <ModelPicker id="enqueue-model-field" request={props.request} />
        <label className="wide">给 Agent 的额外要求（可选）<textarea name="note" maxLength={500} rows={2} placeholder="如：小红书勾选「笔记含AI合成内容」、抖音选「养犬日常」合集" /></label>
        <FormError id="agent-enqueue-error" message={error} />
      </div>
      <footer className="dialog-footer"><Cancel id="agent-enqueue" />
        <button type="submit" className="btn btn-primary" id="agent-enqueue-submit" disabled={busy || !selected.length}>入队并启动 Agent{selected.length ? `（${selected.length}）` : ''}</button>
      </footer>
    </form>
  </Modal>
}
