import React from 'react'
import { createRoot } from 'react-dom/client'
import { AccountSelect, Action, FormError } from '../ui/FormControls'
export { receiptAccountChoices } from '../ui/account-options.mjs'

// Only the account field is a React island; the surrounding publishing flow keeps
// its existing DOM, Chrome APIs, cancellation, and native receipt inputs.
export function mountReceiptAccount(container, { onValueChange, onRefresh }) {
  const root = createRoot(container)
  return {
    update({ choices = [], value = '', disabled = true, loading = false, saving = false, error = '' }) {
      root.render(<div className="receipt-account-controls">
        <label>发布账号<AccountSelect label="发布账号" choices={choices} value={value}
          disabled={disabled || saving} emptyLabel={loading ? '正在读取账号…' : undefined} required onValueChange={onValueChange} /></label>
        <Action id="reload-receipt-accounts" className="btn btn-pill btn-sm" type="button"
          disabled={loading || saving} onClick={onRefresh}>刷新账号</Action>
        <FormError id="receipt-account-feedback" message={error} />
      </div>)
    },
    unmount() { root.unmount() },
  }
}
