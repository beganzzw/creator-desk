import React from 'react'
import * as Select from '@radix-ui/react-select'

export function Action({ className = 'text-button', ...props }) {
  return <button type="button" className={className} {...props} />
}

const actionPaths = {
  preview: 'M6 4.5a1 1 0 0 1 1.5-.87l13 7.5a1 1 0 0 1 0 1.74l-13 7.5A1 1 0 0 1 6 19.5Z',
  info: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 11v6m0-10v.3',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  account: 'M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M12.5 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0M19 8v7m-3.5-3.5h7',
  list: 'M3 5h1m4 0h13M3 12h1m4 0h13M3 19h1m4 0h13',
  calendar: 'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM7 3v4m10-4v4M3 10h18M8 14h1m3 0h1m3 0h1M8 17h1m3 0h1',
  refresh: 'M20.5 10A8.7 8.7 0 0 0 5 6.5L3 9m0-5v5h5 M3.5 14A8.7 8.7 0 0 0 19 17.5l2-2.5m0 5v-5h-5',
  retry: 'M3 4v6h6M3 10a9 9 0 1 1 1.7 8',
  login: 'M14 3h5a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-5M2 12h13m-5-5 5 5-5 5',
  down: 'M6 9l6 6 6-6',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M12 6v6l4 2',
  monitor: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0 M5 12h4l2-5 2 10 2-5h4',
  readAll: 'M2 12l5 5L18 6M11 16l2 2 9-10',
  settings: 'M3 7h4m6 0h8M3 17h8m6 0h4M13 7a3 3 0 1 1-6 0 3 3 0 1 1 6 0M17 17a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
}

export function ActionIcon({ name }) {
  return <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth={name === 'more' ? 3.6 : 1.85} strokeLinecap="round" strokeLinejoin="round"><path d={actionPaths[name]} /></svg>
}

export function IconAction({ icon, label, className = '', ...props }) {
  return <Action className={`desk-icon ${className}`} aria-label={label} {...props}><ActionIcon name={icon} /></Action>
}

export function FormError({ id, message }) {
  return <p id={id} className="form-error wide" role="alert" hidden={!message}>{message}</p>
}

export function SelectControl({ label, choices, value, onValueChange, disabled, required, emptyLabel = '', menuClassName = '', className = '', ...triggerProps }) {
  // Radix reserves the empty string. Prefix every value so names cannot collide.
  return <Select.Root value={`:${value}`} onValueChange={item => onValueChange(item.slice(1))} disabled={disabled}>
    <Select.Trigger {...triggerProps} className={`filter-select filter-select-trigger ${className}`} aria-label={label} aria-required={required || undefined}>
      <Select.Value>{(choices.find(([key]) => key === value)?.[1] ?? value) || emptyLabel}</Select.Value>
      <Select.Icon aria-hidden="true">▾</Select.Icon>
    </Select.Trigger>
    <Select.Portal>
      <Select.Content className={`filter-select-content ${menuClassName}`} position="popper" sideOffset={4} collisionPadding={8} aria-label={label}>
        <Select.Viewport>
          {choices.map(([key, text]) => <Select.Item className="filter-select-item" key={key} value={`:${key}`}>
            <Select.ItemText>{text}</Select.ItemText>
            <Select.ItemIndicator aria-hidden="true">✓</Select.ItemIndicator>
          </Select.Item>)}
        </Select.Viewport>
      </Select.Content>
    </Select.Portal>
  </Select.Root>
}

export function FilterSelect({ name, label, choices, filter, setFilter, disabled, menuClassName = '' }) {
  return <SelectControl label={label} choices={choices} value={filter[name] ?? ''}
    onValueChange={value => setFilter({ ...filter, [name]: value })} disabled={disabled}
    menuClassName={menuClassName} data-filter={name} />
}

export function AccountSelect({ label = '平台账号', name, choices, value, onValueChange, disabled, required, emptyLabel = choices.length ? '未选择账号' : '暂无可选账号', menuClassName = '' }) {
  const options = [
    ['', emptyLabel || (choices.length ? '未选择账号' : '暂无可选账号')],
    ...choices.filter(account => account !== '').map(account => [account, account]),
  ]
  return <>
    <SelectControl label={label} choices={options} value={value}
      onValueChange={onValueChange} disabled={disabled} required={required} emptyLabel={emptyLabel}
      className="account-select-trigger" menuClassName={`account-select-menu ${menuClassName}`} />
    {name && <input type="hidden" name={name} value={value} disabled={disabled} />}
  </>
}
