import React, { useEffect, useRef, useState } from 'react'
import { basePlatform } from '../content-key.mjs'
import { platformStateChoices, useDesk, workPlatforms } from './shared'
import { Cancel, DialogHeader, FormError, Modal, useDialogSave } from './DialogParts'
import { AccountSelect } from './FormControls'
import { receiptAccountChoices } from './account-options.mjs'

export function WorkDialog(props) {
  const { seriesNames } = useDesk()
  const { error, busy, save } = useDialogSave(props)
  function submit(event) {
    event.preventDefault()
    const data = Object.fromEntries(new FormData(event.currentTarget))
    void save(async () => {
      const { id, catalog } = await props.request('/api/works', data)
      return { catalog, next: { type: 'detail', workId: id } }
    })
  }
  return <Modal id="new-work" titleId="work-title" setDialog={props.setDialog}>
    <form id="work-form" onSubmit={submit}>
      <DialogHeader id="new-work" titleId="work-title" title="新建作品" closeLabel="关闭新建窗口" />
      <div className="dialog-body fields">
        <label className="wide">作品名称<input name="title" required maxLength={150} /></label>
        <label className="wide">系列<input name="series" required maxLength={60} list="series-list" /></label>
        <datalist id="series-list">{seriesNames().map(name => <option key={name} value={name} />)}</datalist>
        <FormError id="work-error" message={error} />
      </div>
      <footer className="dialog-footer"><Cancel id="new-work" /><button type="submit" className="btn btn-primary" disabled={busy}>保存作品</button></footer>
    </form>
  </Modal>
}

function PlanFields({ channel, platformId, accounts, task }) {
  const { live, catalog } = useDesk()
  const original = channel.local ? channel.sourceStatus : channel.status
  const choices = live.has(original) ? [[original, catalog.states[original]]] : platformStateChoices(catalog.states, platformId)
  const [status, setStatus] = useState(live.has(original) ? original : task?.result.schedule.state === 'confirmed' ? 'booked' : task ? 'planned' : channel.status ?? 'pending')
  const [snapshot] = useState(task)
  const schedule = snapshot?.result.schedule
  const savedAccount = snapshot?.result.accountBinding?.account || snapshot?.result.expectedAccount || schedule?.account || channel.account || channel.configuredAccount || ''
  const [account, selectAccount] = useState(savedAccount)
  const base = basePlatform(platformId)
  const { choices: savedChoices } = receiptAccountChoices(accounts, base, channel)
  const { choices: currentChoices, selected: selectedAccount } = receiptAccountChoices(accounts, base, { account })
  const accountChoices = [...new Set([...savedChoices, ...currentChoices])].sort((a, b) => a.localeCompare(b, 'zh-CN'))
  const dateInput = text => text?.replace(' ', 'T').slice(0, 16) ?? ''
  const [planned, setPlanned] = useState(dateInput(schedule?.at || channel.scheduledAt))
  const [actual, setActual] = useState(dateInput(channel.publishedAt))
  const future = live.has(status) && actual && Date.parse(`${actual}+08:00`) > Date.now()
  return <>
    <label>状态<select required name="status" value={status} onChange={event => setStatus(event.target.value)}>
      {choices.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
    </select></label>
    <label>{status === 'booked' ? '平台预约时间' : '计划时间'}（北京时间）<input type="datetime-local" name="scheduledAt" required={['planned','booked'].includes(status)} value={planned} onChange={event => setPlanned(event.target.value)} /></label>
    <label id="published-field" hidden={!live.has(status)}>实际发布时间（北京时间）<input type="datetime-local" name="publishedAt" value={actual} onChange={event => setActual(event.target.value)} /></label>
    {future && choices.some(([id]) => id === 'booked') && <div className="wide">实际发布时间不能在未来。<button type="button" className="text-button" onClick={() => { setPlanned(actual); setStatus('booked'); setActual('') }}>改为登记预约</button></div>}
    <label className="wide">平台账号<AccountSelect name="account" choices={accountChoices} value={selectedAccount} onValueChange={selectAccount} /></label>
    {platformId === 'xhs' && (!channel.contentType || channel.contentType === 'video') &&
      <label className="wide">平台实际标题<input name="platformTitle" autoComplete="off" defaultValue={channel.platformTitle ?? ''} /></label>}
    <label className="wide">作品链接<input type="url" name="url" maxLength={2000} defaultValue={channel.url ?? ''} /></label>
    <label className="wide">备注<textarea name="note" maxLength={1000} rows={3} defaultValue={channel.note ?? ''} /></label>
    {schedule && <label className="wide agent-check">
      <input type="checkbox" required name="takeover" value={JSON.stringify({id:snapshot.id,status:snapshot.status,updatedAt:snapshot.updatedAt,at:schedule.at,state:schedule.state})} />
      手动接管，停止此平台的本地自动跟进。平台上的预约不会更改或取消。
    </label>}
  </>
}

export function PlanDialog({ dialog, ...props }) {
  const { catalog, workById, byRecent, live, publishTasks } = useDesk()
  const works = [...catalog.works].sort(byRecent)
  const [workId, selectWork] = useState(workById(dialog.workId)?.id ?? works[0].id)
  const work = workById(workId)
  const platforms = workPlatforms(work, catalog.platforms)
  const [choice, selectPlatform] = useState(dialog.platformId)
  const platformId = platforms.find(item => item.id === choice)?.id ?? platforms.find(item => work?.channels[item.id])?.id ?? platforms[0]?.id ?? ''
  const channel = work?.channels[platformId] ?? {}
  const task = publishTasks.find(item => item.workId === workId && item.platform === platformId && item.result?.schedule &&
    ['queued','running','awaiting_login','awaiting_user'].includes(item.status))
  const [accounts, setAccounts] = useState({ accounts: [], aliases: [] })
  const [accountError, setAccountError] = useState('')
  const { request } = props
  useEffect(() => {
    const controller = new AbortController()
    request('/api/accounts', undefined, controller.signal).then(result => {
      if (!controller.signal.aborted) setAccounts(result)
    }).catch(() => {
      if (!controller.signal.aborted) setAccountError('无法读取平台账号。')
    })
    return () => controller.abort()
  }, [request])
  const form = useRef(null)
  const { error, setError, busy, save } = useDialogSave(props)
  function submit(remove) {
    const data = Object.fromEntries(new FormData(form.current))
    if (!live.has(data.status)) delete data.publishedAt
    if (data.takeover) data.takeover = JSON.parse(data.takeover)
    if (remove) data.remove = true
    void save(async () => {
      const catalog = await props.request('/api/plans', data)
      return { catalog, next: dialog.returnDetail ? { type: 'detail', workId: data.workId } : null }
    })
  }
  return <Modal id="plan" titleId="plan-title" setDialog={props.setDialog}>
    <form id="plan-form" ref={form} onSubmit={event => { event.preventDefault(); submit(false) }}>
      <DialogHeader id="plan" titleId="plan-title" title="登记计划与回执" closeLabel="关闭登记窗口" />
      <div className="dialog-body fields">
        <label className="wide">作品<select name="workId" required value={workId} onChange={event => { selectWork(event.target.value); setError('') }}>
          {works.map(work => <option key={work.id} value={work.id}>{work.series}｜{work.title}</option>)}
        </select></label>
        <label>平台<select name="platform" required value={platformId} onChange={event => { selectPlatform(event.target.value); setError('') }}>
          {platforms.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>
        <PlanFields key={JSON.stringify([workId, platformId])} channel={channel} platformId={platformId} accounts={accounts} task={task} />
        <FormError message={accountError} />
        <FormError id="plan-error" message={error} />
      </div>
      <footer className="dialog-footer">
        <button type="button" id="remove-plan" className="btn btn-danger-subtle" hidden={!channel.local || Boolean(task)} disabled={busy} onClick={() => submit(true)}>撤销本地登记</button>
        <Cancel id="plan" /><button type="submit" className="btn btn-primary" disabled={busy}>{task ? '接管并保存' : '保存记录'}</button>
      </footer>
    </form>
  </Modal>
}
