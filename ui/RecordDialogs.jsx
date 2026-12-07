import React, { useRef, useState } from 'react'
import { useDesk } from './shared'
import { Cancel, DialogHeader, FormError, Modal, useDialogSave } from './DialogParts'

export function WorkDialog(props) {
  const { seriesNames } = useDesk()
  const { error, busy, save } = useDialogSave(props)
  function submit(event) {
    event.preventDefault()
    const data = Object.fromEntries(new FormData(event.currentTarget))
    void save(async () => {
      const { id, catalog } = await props.request('/api/works', data)
      return { catalog, message: '作品已保存', next: { type: 'detail', workId: id } }
    })
  }
  return <Modal id="new-work" titleId="work-title" setDialog={props.setDialog}>
    <form id="work-form" onSubmit={submit}>
      <DialogHeader id="new-work" titleId="work-title" title="新建作品" closeLabel="关闭新建窗口">记录本地待排期或新立项的内容</DialogHeader>
      <div className="dialog-body fields">
        <label className="wide">作品名称<input name="title" required maxLength={150} placeholder="输入作品标题" /></label>
        <label className="wide">系列<input name="series" required maxLength={60} list="series-list" placeholder="如：科普短片 / 日常 Vlog" /></label>
        <datalist id="series-list">{seriesNames().map(name => <option key={name} value={name} />)}</datalist>
        <FormError id="work-error" message={error} />
      </div>
      <footer className="dialog-footer"><Cancel id="new-work" /><button type="submit" className="btn btn-primary" disabled={busy}>保存作品</button></footer>
    </form>
  </Modal>
}

function PlanFields({ channel }) {
  const { live, catalog } = useDesk()
  const original = channel.local ? channel.sourceStatus : channel.status
  const choices = live.has(original) ? [[original, catalog.states[original]]] : Object.entries(catalog.states)
  const [status, setStatus] = useState(live.has(original) ? original : channel.status ?? 'pending')
  const dateInput = text => text?.replace(' ', 'T').slice(0, 16) ?? ''
  return <>
    <label>状态<select required name="status" value={status} onChange={event => setStatus(event.target.value)}>
      {choices.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>
    <label>计划时间（北京时间）<input type="datetime-local" name="scheduledAt" required={status === 'planned'} defaultValue={dateInput(channel.scheduledAt)} /></label>
    <label id="published-field" hidden={!live.has(status)}>实际发布时间（北京时间）<input type="datetime-local" name="publishedAt" defaultValue={dateInput(channel.publishedAt)} /></label>
    <label className="wide">平台账号<input name="account" maxLength={100} placeholder="可选" defaultValue={channel.account ?? ''} /></label>
    <label className="wide">作品链接<input type="url" name="url" maxLength={2000} placeholder="https://" defaultValue={channel.url ?? ''} /></label>
    <label className="wide">备注<textarea name="note" maxLength={1000} rows={3} placeholder="可选备注" defaultValue={channel.note ?? ''} /></label>
  </>
}

export function PlanDialog({ dialog, ...props }) {
  const { catalog, workById, byRecent, live } = useDesk()
  const works = [...catalog.works].sort(byRecent)
  const [workId, selectWork] = useState(workById(dialog.workId)?.id ?? works[0].id)
  const [platformId, selectPlatform] = useState(catalog.platforms.find(item => item.id === dialog.platformId)?.id ?? catalog.platforms[0]?.id ?? '')
  const channel = workById(workId)?.channels[platformId] ?? {}
  const form = useRef(null)
  const { error, setError, busy, save } = useDialogSave(props)
  function submit(remove) {
    const data = Object.fromEntries(new FormData(form.current))
    if (!live.has(data.status)) delete data.publishedAt
    if (remove) data.remove = true
    void save(async () => {
      const catalog = await props.request('/api/plans', data)
      return { catalog, message: remove ? '已撤销本地登记' : '记录已保存', next: dialog.returnDetail ? { type: 'detail', workId: data.workId } : null }
    })
  }
  return <Modal id="plan" titleId="plan-title" setDialog={props.setDialog}>
    <form id="plan-form" ref={form} onSubmit={event => { event.preventDefault(); submit(false) }}>
      <DialogHeader id="plan" titleId="plan-title" title="登记计划与回执" closeLabel="关闭登记窗口">保存到本地工作台数据库，不改动原始项目文件</DialogHeader>
      <div className="dialog-body fields">
        <label className="wide">作品<select name="workId" required value={workId} onChange={event => { selectWork(event.target.value); setError('') }}>
          {works.map(work => <option key={work.id} value={work.id}>{work.series}｜{work.title}</option>)}
        </select></label>
        <label>平台<select name="platform" required value={platformId} onChange={event => { selectPlatform(event.target.value); setError('') }}>
          {catalog.platforms.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <PlanFields key={JSON.stringify([workId, platformId])} channel={channel} />
        <FormError id="plan-error" message={error} />
      </div>
      <footer className="dialog-footer">
        <button type="button" id="remove-plan" className="btn btn-danger-subtle" hidden={!channel.local} disabled={busy} onClick={() => submit(true)}>撤销本地登记</button>
        <Cancel id="plan" /><button type="submit" className="btn btn-primary" disabled={busy}>保存记录</button>
      </footer>
    </form>
  </Modal>
}
