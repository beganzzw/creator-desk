(() => {
const desks = new Set(['http://127.0.0.1:8789', 'http://localhost:8789'])

if (desks.has(location.origin) && location.pathname === '/') {
  if (globalThis.deskBridgeActive) return
  globalThis.deskBridgeActive = true
  const checkVersion = () => {
    if (chrome.runtime?.id && !document.hidden) chrome.runtime.sendMessage({type:'checkLocalVersion'}).catch(() => {})
  }
  checkVersion()
  document.addEventListener('visibilitychange', checkVersion)
  setInterval(checkVersion, 60000)
  document.addEventListener('desk:manual-probe', event => { if (chrome.runtime?.id) event.preventDefault() })
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.id === chrome.runtime.id && message?.type === 'receiptSaved') {
      document.dispatchEvent(new Event('desk:receipt-saved'))
    }
  })
  document.addEventListener('click', async event => {
    const button = event.target.closest?.('button[data-launch][data-channel]')
    if (!chrome.runtime?.id || !button || !event.isTrusted || button.disabled) return
    event.preventDefault()
    const label = button.textContent
    button.disabled = true
    button.textContent = '正在打开…'
    try {
      const target = { workId: button.dataset.launch, platform: button.dataset.channel }
      if (button.dataset.materialKey && !target.platform.includes('__')) throw Error('请同步作品并重选图文渠道。')
      if (button.dataset.schedule || target.platform.includes('__')) Object.assign(target, {
        method: 'manual', scheduledAt: button.dataset.schedule || '', materialKey: button.dataset.materialKey || '',
      })
      const result = await chrome.runtime.sendMessage({ type: 'startPublish', ...target })
      if (!result?.ok) throw new Error(result?.error ?? '发布助手没有响应，请刷新工作台后重试。')
      document.dispatchEvent(new CustomEvent('desk:publish-opened', { detail: { ...target, watch: result.watch, manualReceipt: result.manualReceipt } }))
      document.dispatchEvent(new CustomEvent('desk:publish-feedback', { detail: result.message }))
    } catch (error) {
      document.dispatchEvent(new CustomEvent('desk:publish-feedback', { detail: error.message }))
    } finally {
      button.disabled = false
      button.textContent = label
    }
  }, { capture: true })
}
})()
