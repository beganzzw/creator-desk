// Streaming agent events for Pi's `--mode json` output.
// Reference: pi-coding-agent docs/json.md. Records are strict JSONL: split on LF only,
// because Unicode line/paragraph separators are legal inside JSON strings.

const secretPattern = /(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|sk-[A-Za-z0-9_-]{16,}|npm_[A-Za-z0-9]{16,}|(?:token|cookie|authorization|secret|password)\s*[:=]\s*[A-Za-z0-9._~-]{12,})/ig

export function sanitize(value, max = 160) {
  const text = typeof value === 'string' ? value : JSON.stringify(value ?? '')
  return text.replace(secretPattern, '[已隐藏]').replace(/\s+/g, ' ').trim().slice(0, max)
}

// Incremental LF splitter. Returns complete parsed records for each chunk.
export function createEventSplitter() {
  let buffer = ''
  return function feed(chunk) {
    buffer += chunk
    const records = []
    let index
    while ((index = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, index).replace(/\r$/, '')
      buffer = buffer.slice(index + 1)
      if (!line.trim()) continue
      try { records.push(JSON.parse(line)) } catch { /* A partial or non-JSON line is not an event. */ }
    }
    // A single record can never exceed this bound; drop runaway input.
    if (buffer.length > 4 * 1024 * 1024) buffer = ''
    return records
  }
}

function contentText(message) {
  const content = message?.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.filter(block => block?.type === 'text' && typeof block.text === 'string').map(block => block.text).join('')
}

function usageOf(message) {
  const usage = message?.usage
  if (!usage || typeof usage !== 'object') return null
  const number = value => (Number.isFinite(value) ? value : 0)
  return { input: number(usage.input), output: number(usage.output), totalTokens: number(usage.totalTokens),
    cost: Number.isFinite(usage.cost?.total) ? usage.cost.total : 0 }
}

// Accumulates one Pi run into bounded, displayable steps plus the authoritative answer.
export function createAgentEventState({ maxSteps = 40, now = () => new Date().toISOString() } = {}) {
  const steps = []
  const tools = new Map()
  let retryStep
  const state = { steps, text: '', finalText: '', error: '', model: '', provider: '', usage: null, settled: false }

  function push(step) {
    steps.push(step)
    if (steps.length > maxSteps) {
      const removed = steps.shift()
      if (removed.callId) tools.delete(removed.callId)
    }
    return step
  }

  function apply(record) {
    if (!record || typeof record !== 'object' || typeof record.type !== 'string') return null
    const at = now()
    switch (record.type) {
      case 'tool_execution_start': {
        const step = push({ kind: 'tool', callId: record.toolCallId, tool: sanitize(record.toolName || 'tool', 80), label: '', status: 'running', at })
        tools.set(record.toolCallId, step)
        return step
      }
      case 'tool_execution_end': {
        const step = tools.get(record.toolCallId)
        const isError = record.isError === true
        const detail = isError ? '工具执行失败' : ''
        if (step) {
          step.status = isError ? 'error' : 'done'
          if (Number.isFinite(record.durationMs)) step.durationMs = record.durationMs
          if (detail) step.detail = detail
          tools.delete(record.toolCallId)
          return step
        }
        return push({ kind: 'tool', tool: sanitize(record.toolName || 'tool', 80), label: '', status: isError ? 'error' : 'done', at, ...(detail && { detail }) })
      }
      case 'message_start':
        if (record.message?.role === 'assistant') {
          state.text = state.finalText = state.error = ''
        }
        return null
      case 'message_update': {
        const event = record.assistantMessageEvent
        if (event?.type === 'text_delta' && typeof event.delta === 'string') state.text = (state.text + event.delta).slice(0, 8192)
        return null
      }
      case 'message_end': {
        const message = record.message
        if (message?.role !== 'assistant') return null
        const text = contentText(message)
        // message_end is authoritative: replace reconstructed deltas.
        const failed = ['error', 'aborted', 'toolUse', 'pending'].includes(message.stopReason) || message.errorMessage
        state.text = state.finalText = failed ? '' : text.slice(0, 8192)
        state.error = ''
        if (typeof message.model === 'string') state.model = message.model
        if (typeof message.provider === 'string') state.provider = message.provider
        const usage = usageOf(message)
        if (usage) state.usage = usage
        if (typeof message.errorMessage === 'string' && message.errorMessage) state.error = sanitize(message.errorMessage, 300)
        return null
      }
      case 'auto_retry_start': {
        if (retryStep) retryStep.status = 'error'
        retryStep = push({ kind: 'retry', label: `第 ${record.attempt}/${record.maxAttempts} 次重试`, status: 'running', at,
          detail: /429|usage limit/i.test(record.errorMessage || '') ? '模型调用受限' : '' })
        return retryStep
      }
      case 'auto_retry_end': {
        if (record.success !== true && typeof record.finalError === 'string') state.error = sanitize(record.finalError, 300)
        if (retryStep) retryStep.status = record.success ? 'done' : 'error'
        retryStep = undefined
        return push({ kind: 'retry', label: record.success === true ? `第 ${record.attempt} 次重试成功` : '重试未成功', status: record.success === true ? 'done' : 'error', at })
      }
      case 'agent_settled':
        state.settled = true
        if (record.aborted) state.text = state.finalText = ''
        return null
      default:
        return null
    }
  }

  return { state, apply }
}
