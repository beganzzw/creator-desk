import { EventEmitter } from 'node:events'
import { Writable, PassThrough } from 'node:stream'
import { randomUUID } from 'node:crypto'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

let pid = 80000
// Explicit process stand-in for HTTP controller tests; never calls an executable.
export function spawnFakeBotPi(workspace, args) {
  const child = new EventEmitter()
  child.pid = ++pid
  child.exitCode = null
  child.signalCode = null
  child.stdout = new PassThrough()
  child.stderr = new PassThrough()
  let input = '', timer, closePoll, closed = false, heldClose = false, killRequested = false
  const holdCloseFile = join(workspace, 'fake-bot-pi-hold-close')
  const file = args[args.indexOf('--session') + 1]
  const sessionId = randomUUID()
  const emit = event => { if (!closed) child.stdout.write(JSON.stringify(event) + '\n') }
  const finish = () => {
    if (closed) return
    closed = true; clearTimeout(timer); clearInterval(closePoll); child.exitCode = 0
    child.emit('exit', 0); child.emit('close', 0)
    if (heldClose) writeFileSync(join(workspace, 'fake-bot-pi-late-close.json'), JSON.stringify({ pid: child.pid, killRequested }))
  }
  const requestClose = () => {
    if (closed) return
    if (!existsSync(holdCloseFile)) { setImmediate(finish); return }
    // Opt-in HTTP shutdown failure scenario: end/kill stay synthetic and wait for
    // the test to release this file after observing the real transport timeout.
    heldClose = true
    closePoll ||= setInterval(() => { if (!existsSync(holdCloseFile)) finish() }, 10)
  }
  child.kill = () => { killRequested = true; requestClose(); return true }
  child.stdin = new Writable({
    write(chunk, _encoding, done) {
      input += chunk.toString()
      let newline
      while ((newline = input.indexOf('\n')) >= 0) {
        const line = input.slice(0, newline); input = input.slice(newline + 1)
        if (!line) continue
        const command = JSON.parse(line)
        let data = {}
        if (command.type === 'get_state') data = { sessionId, sessionFile: file, isStreaming: false, pendingMessageCount: 0, model: { provider: 'synthetic', id: 'fixture' } }
        if (command.type === 'prompt') {
          writeFileSync(join(workspace, `fake-bot-pi-${child.pid}.txt`), command.message)
          data = { disposition: 'started' }
          timer = setTimeout(() => {
            emit({ type: 'message_start', message: { role: 'assistant', content: [] } })
            emit({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: '合成独立会话回答。' } })
            emit({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: '合成独立会话回答。' }], stopReason: 'stop' } })
            emit({ type: 'agent_settled', aborted: false })
          }, 120)
        }
        if (command.type === 'abort') { clearTimeout(timer); emit({ type: 'agent_settled', aborted: true }) }
        emit({ type: 'response', id: command.id, command: command.type, success: true, data })
      }
      done()
    },
    final(done) { done(); requestClose() },
  })
  return child
}
