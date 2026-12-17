import React from 'react'
import * as Select from '@radix-ui/react-select'

export function Action({ className = 'text-button', ...props }) {
  return <button type="button" className={className} {...props} />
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
