import React from 'react'
import { createRoot } from 'react-dom/client'
import { AccountSelect, IconAction, FormError } from '../ui/FormControls'
export { receiptAccountChoices } from '../ui/account-options.mjs'

// Only the account field is a React island; the surrounding publishing flow keeps
// its existing DOM, Chrome APIs, cancellation, and native receipt inputs.
export function mountReceiptAccount(container, { onValueChange, onRefresh, onAdd }) {
  const root = createRoot(container)
  return {
    update({ choices = [], value = '', disabled = true, loading = false, saving = false, canAdd = false, error = '' }) {
      root.render(<div className="receipt-account-controls">
        <span id="receipt-account-label">发布账号</span>
        <div className="receipt-account-row" role="group" aria-labelledby="receipt-account-label">
          <AccountSelect label="发布账号" choices={choices} value={value}
            disabled={disabled || saving} emptyLabel={loading ? '正在读取账号…' : undefined} required onValueChange={onValueChange} />
          <IconAction id="reload-receipt-accounts" icon="refresh" label="刷新账号"
            disabled={loading || saving} onClick={onRefresh} />
          <IconAction id="add-receipt-account" icon="account" label="新增账号"
            disabled={saving || !canAdd} onClick={onAdd} />
        </div>
        <FormError id="receipt-account-feedback" message={error} />
      </div>)
    },
    unmount() { root.unmount() },
  }
}
