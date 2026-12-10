#!/usr/bin/env node
import { open, readFile } from 'node:fs/promises'
import { request } from 'node:http'
import { json, text } from 'node:stream/consumers'
import { parseArgs } from 'node:util'

const defaultUrl = 'http://127.0.0.1:8789'
const timeoutMs = 10_000
const resultLimit = 20_000
const reportLimit = 256 * 1024
const help = `Usage: node scripts/bot-handoff.mjs <command>

  claim                                 Claim the next handoff or return {"handoff":null}
  renew <id>                            Extend the current lease
  complete <id> [--result-file <path>] [--report-file <path>]
                                        Save a successful result and optional media-quality report
  fail <id> [--result-file <path>]      Save a failure result

Set CREATOR_DESK_BOT_TOKEN for every command and CREATOR_DESK_HANDOFF_LEASE
for renew, complete, and fail. Set CREATOR_DESK_URL to override ${defaultUrl}
with a loopback HTTP address. Read result text as UTF-8 from the file or stdin.
--report-file is complete-only: strict media-quality v1 UTF-8 JSON, at most
${reportLimit} bytes. The entire request must also fit within ${reportLimit} bytes.
With a report and no result file, use its summary when stdin is a TTY or empty.
Successful responses are JSON on stdout. Errors are JSON on stderr.`

class CliError extends Error {
  constructor(code, message, status) {
    super(message)
    this.code = code
    this.status = status
  }
}

function deskUrl() {
  const url = URL.parse(process.env.CREATOR_DESK_URL ?? defaultUrl)
  if (!url || url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new CliError('invalid_url', 'CREATOR_DESK_URL must be a loopback HTTP origin.')
  }
  if (url.hostname === 'localhost') url.hostname = '127.0.0.1'
  return url
}

async function post(base, action, token, body) {
  const payload = JSON.stringify(body)
  if (body.report !== undefined && Buffer.byteLength(payload) > reportLimit) {
    throw new CliError('invalid_report', `The complete request, including result and report, must not exceed ${reportLimit} UTF-8 bytes.`)
  }
  const url = new URL(`/api/agent/handoff-worker/${action}`, base)
  const signal = AbortSignal.timeout(timeoutMs)
  try {
    const response = await new Promise((resolve, reject) => {
      const req = request(url, {
        method: 'POST',
        agent: false,
        signal,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          Accept: 'application/json',
        },
      }, resolve)
      req.once('error', reject)
      req.end(payload)
    })
    const status = response.statusCode
    if (status < 200 || status >= 300) {
      response.destroy()
      if (status === 401) throw new CliError('unauthorized', 'Check that CREATOR_DESK_BOT_TOKEN is valid and enabled.', status)
      if (status === 409) throw new CliError('lease_conflict', 'This handoff lease is stale, expired, or ended.', status)
      throw new CliError('http_error', `Creator Desk returned HTTP ${status}.`, status)
    }
    return await json(response)
  } catch (error) {
    if (error instanceof CliError) throw error
    if (signal.aborted) throw new CliError('timeout', 'Creator Desk did not respond within 10 seconds.')
    if (error instanceof SyntaxError) throw new CliError('invalid_response', 'Creator Desk returned invalid JSON.')
    throw new CliError('connection_error', 'Could not exchange data with the local Creator Desk service.')
  }
}

async function readReport(path) {
  let report
  try {
    const file = await open(path, 'r')
    let source
    try {
      const buffer = Buffer.alloc(reportLimit + 1)
      let size = 0
      while (size < buffer.length) {
        const { bytesRead } = await file.read(buffer, size, buffer.length - size, null)
        if (!bytesRead) break
        size += bytesRead
      }
      if (size > reportLimit) {
        throw new CliError('invalid_report', `Report file must not exceed ${reportLimit} bytes.`)
      }
      source = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size))
    } finally {
      await file.close()
    }
    report = JSON.parse(source)
  } catch (error) {
    if (error instanceof CliError) throw error
    throw new CliError('invalid_report', 'Could not read the report as UTF-8 JSON.')
  }

  const fields = (value, required, optional = []) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
    required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key))
  const nonempty = value => typeof value === 'string' && Boolean(value.trim())
  const indexed = value => !Object.hasOwn(value, 'assetIndex') || (Number.isSafeInteger(value.assetIndex) && value.assetIndex >= 0)
  if (!fields(report, ['type', 'version', 'summary', 'checks', 'issues']) ||
      report.type !== 'media-quality' || report.version !== 1 || !nonempty(report.summary) ||
      !Array.isArray(report.checks) || !report.checks.every(check =>
        fields(check, ['id', 'label', 'status', 'detail'], ['assetIndex']) &&
        nonempty(check.id) && nonempty(check.label) && ['passed', 'failed', 'unverified'].includes(check.status) &&
        typeof check.detail === 'string' && indexed(check)) ||
      !Array.isArray(report.issues) || !report.issues.every(issue =>
        fields(issue, ['id', 'message', 'severity'], ['assetIndex', 'time']) &&
        nonempty(issue.id) && nonempty(issue.message) && ['error', 'warning'].includes(issue.severity) && indexed(issue) &&
        (!Object.hasOwn(issue, 'time') || (Number.isFinite(issue.time) && issue.time >= 0)))) {
    throw new CliError('invalid_report', 'Report must match the media-quality version 1 contract with no extra fields.')
  }
  return report
}

async function readResult(file, summary) {
  if (file === undefined && process.stdin.isTTY && summary === undefined) {
    throw new CliError('invalid_result', 'Provide result text using --result-file or pipe it to stdin.')
  }
  let result
  try {
    result = (file === undefined
      ? process.stdin.isTTY ? summary : await text(process.stdin)
      : await readFile(file, 'utf8')).trim()
    if (!result && file === undefined && summary !== undefined) result = summary.trim()
  } catch {
    throw new CliError('invalid_result', 'Could not read the result text.')
  }
  if (!result || result.length > resultLimit) {
    throw new CliError('invalid_result', `Result text must contain 1 to ${resultLimit} characters.`)
  }
  return result
}

async function run(args) {
  const usage = 'Run node scripts/bot-handoff.mjs --help for usage.'
  let parsed
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: {
      help: { type: 'boolean', short: 'h' },
      'result-file': { type: 'string' },
      'report-file': { type: 'string' },
    } })
  } catch {
    throw new CliError('usage', usage)
  }
  const { values, positionals: [command, id, ...extra] } = parsed
  if (!args.length || values.help || (command === 'help' && args.length === 1)) {
    console.log(help)
    return
  }

  const finishing = command === 'complete' || command === 'fail'
  const resultFile = values['result-file']
  const reportFile = values['report-file']
  if (!(command === 'claim' || command === 'renew' || finishing) || extra.length ||
      (command === 'claim' ? id !== undefined : !id?.trim()) || (resultFile !== undefined && (!finishing || !resultFile)) ||
      (reportFile !== undefined && (command !== 'complete' || !reportFile))) {
    throw new CliError('usage', usage)
  }

  const base = deskUrl()
  const token = process.env.CREATOR_DESK_BOT_TOKEN?.trim()
  if (!token) throw new CliError('missing_bot_token', 'Set CREATOR_DESK_BOT_TOKEN in the environment.')
  const body = {}
  if (command !== 'claim') {
    const leaseToken = process.env.CREATOR_DESK_HANDOFF_LEASE?.trim()
    if (!leaseToken) throw new CliError('missing_lease', 'Set CREATOR_DESK_HANDOFF_LEASE from the claim response.')
    Object.assign(body, { id, leaseToken })
  }
  if (finishing) {
    body.status = command === 'complete' ? 'done' : 'failed'
    if (reportFile !== undefined) body.report = await readReport(reportFile)
    body.result = await readResult(resultFile, body.report?.summary)
  }

  const data = await post(base, finishing ? 'finish' : command, token, body)
  console.log(JSON.stringify(data))
}

try {
  await run(process.argv.slice(2))
} catch (error) {
  if (error instanceof CliError) {
    console.error(JSON.stringify({ error: error.code, message: error.message, status: error.status }))
    process.exitCode = error.code === 'usage' ? 2 : 1
  } else {
    console.error(JSON.stringify({ error: 'unexpected_error', message: 'Bot handoff failed.' }))
    process.exitCode = 1
  }
}
