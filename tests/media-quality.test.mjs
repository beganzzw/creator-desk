import assert from 'node:assert/strict'
import childProcess, { execFileSync, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { after, test } from 'node:test'
import { inspectQuality } from '../media-quality.mjs'
import { avMp4, silentMp4 } from './fixtures/media.mjs'

const temp = mkdtempSync(join(tmpdir(), 'desk-media-quality-'))
after(() => rmSync(temp, { recursive: true, force: true }))
const ffmpeg = process.env.CREATOR_DESK_FFMPEG || 'ffmpeg'
const ffprobe = process.env.CREATOR_DESK_FFPROBE || 'ffprobe'
const hasTools = [ffmpeg, ffprobe].every(binary => spawnSync(binary, ['-version'], { shell: false, windowsHide: true, timeout: 5000, stdio: 'ignore' }).status === 0)
const real = { skip: !hasTools && 'Real ffmpeg and ffprobe are required for media integration checks' }
const packet = (assets, platform) => ({ version: 1, work: { id: 'quality-1', title: '质量测试', series: '测试' }, ...(platform ? { platform: { id: platform, name: platform } } : {}), assets })
const put = (name, data = avMp4) => { const path = join(temp, name); writeFileSync(path, data); return path }
const videoAsset = path => ({ role: 'video', title: '成片', path })
const coverAsset = (path, title = '封面') => ({ role: 'cover', title, path })
const finding = (report, suffix, index = 0) => {
  const check = report.checks.find(check => check.id === `asset-${index}-${suffix}`)
  assert.ok(check, `Missing ${suffix}: ${JSON.stringify(report)}`)
  return check
}
function schema(report) {
  assert.deepEqual(Object.keys(report).sort(), ['checks', 'issues', 'summary', 'type', 'version'])
  assert.equal(report.type, 'media-quality')
  assert.equal(report.version, 1)
  assert.equal(typeof report.summary, 'string')
  for (const check of report.checks) {
    assert.deepEqual(Object.keys(check).sort(), ['id', 'label', 'status', 'detail', ...('assetIndex' in check ? ['assetIndex'] : [])].sort())
    assert.ok(['passed', 'failed', 'unverified'].includes(check.status))
    for (const key of ['id', 'label', 'detail']) assert.equal(typeof check[key], 'string')
    if ('assetIndex' in check) assert.ok(Number.isInteger(check.assetIndex) && check.assetIndex >= 0)
  }
  for (const issue of report.issues) {
    assert.deepEqual(Object.keys(issue).sort(), ['id', 'message', 'severity', ...('assetIndex' in issue ? ['assetIndex'] : []), ...('time' in issue ? ['time'] : [])].sort())
    assert.ok(['error', 'warning'].includes(issue.severity))
    for (const key of ['id', 'message']) assert.equal(typeof issue[key], 'string')
    if ('assetIndex' in issue) assert.ok(Number.isInteger(issue.assetIndex) && issue.assetIndex >= 0)
    if ('time' in issue) assert.ok(Number.isFinite(issue.time) && issue.time >= 0)
  }
  assert.equal(new Set(report.checks.map(check => check.id)).size, report.checks.length)
  assert.equal(new Set(report.issues.map(issue => issue.id)).size, report.issues.length)
}
function encode(args, path) {
  execFileSync(ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', ...args, path], { shell: false, windowsHide: true, timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'] })
  return path
}
function png(name, size) {
  return encode(['-f', 'lavfi', '-i', `color=c=blue:s=${size}`, '-frames:v', '1', '-threads', '1'], join(temp, name))
}
const mediaInfo = (duration = '1') => ({
  format: { format_name: 'mov,mp4', duration, start_time: '10' },
  streams: [
    { index: 0, codec_type: 'video', codec_name: 'h264', width: 64, height: 64, duration, start_time: '10' },
    { index: 1, codec_type: 'audio', codec_name: 'aac', duration, start_time: '10' },
  ],
})
const progress = 'frame=5\nout_time_us=1000000\nprogress=end\n'
const volume = '[Parsed_volumedetect_1 @ 0x123] n_samples: 8000\n[Parsed_volumedetect_1 @ 0x123] mean_volume: -20.0 dB\n[Parsed_volumedetect_1 @ 0x123] max_volume: -15.0 dB\n'

// Model only the child-process boundary for deadlines, corruption diagnostics,
// and file races. Real integration tests below prove actual decoding and volume.
function fakeTools(t, handler = call => call.args.includes('-show_entries') ? { stdout: JSON.stringify(mediaInfo()) } : { stdout: progress, stderr: volume }) {
  const calls = []
  const waiters = []
  t.mock.method(childProcess, 'spawn', (binary, args, options) => {
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.kills = []
    child.unref = () => {}
    child.kill = signal => {
      child.kills.push(signal)
      queueMicrotask(() => child.emit('close', null))
      return true
    }
    const call = { binary, args, options, child }
    calls.push(call)
    for (const waiter of waiters) if (calls.length >= waiter.count) waiter.resolve()
    queueMicrotask(async () => {
      try {
        const result = await handler(call, calls.length)
        if (!result || child.kills.length) return
        if (result.error) { child.emit('error', Object.assign(new Error('private OS details'), { code: result.error })); return }
        if (result.stdout) child.stdout.write(result.stdout)
        if (result.stderr) child.stderr.write(result.stderr)
        child.stdout.end()
        child.stderr.end()
        child.emit('close', result.code ?? 0)
      } catch (error) { child.emit('error', error) }
    })
    return child
  })
  syncBuiltinESMExports()
  t.after(() => { t.mock.restoreAll(); syncBuiltinESMExports() })
  return { calls, until: count => calls.length >= count ? Promise.resolve() : new Promise(resolve => waiters.push({ count, resolve })) }
}
function env(t, key, value) {
  const previous = process.env[key]
  process.env[key] = value
  t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous })
}

test('export returns only report v1 fields, keeps visual/content/cropping unverified, and does not change inputs or media', real, async () => {
  const path = put('audible source.mp4')
  const fingerprint = { size: statSync(path).size, mtimeMs: statSync(path).mtimeMs }
  const input = packet([{ ...videoAsset(path), fingerprint }])
  Object.freeze(input.assets[0]); Object.freeze(input.assets); Object.freeze(input.work); Object.freeze(input)
  const before = statSync(path)
  const files = readdirSync(temp)
  const report = await inspectQuality(input)
  schema(report)
  for (const suffix of ['probe', 'duration', 'audio-track', 'decode', 'audio-volume']) assert.equal(finding(report, suffix).status, 'passed')
  for (const id of ['visual-review', 'content-review', 'caption-cropping']) assert.equal(report.checks.find(check => check.id === id)?.status, 'unverified')
  assert.equal(report.issues.length, 0)
  assert.deepEqual(readFileSync(path), avMp4)
  assert.equal(statSync(path).mtimeMs, before.mtimeMs)
  assert.deepEqual(readdirSync(temp), files)
})

test('real decoding distinguishes a missing audio track from a present but silent track', real, async () => {
  const noTrack = put('no-audio-track.mp4', silentMp4)
  const muted = encode(['-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=5:d=1', '-f', 'lavfi', '-i', 'anullsrc=r=8000:cl=mono', '-t', '1', '-c:v', 'mpeg4', '-c:a', 'aac', '-shortest'], join(temp, 'silent-audio-track.mp4'))
  const report = await inspectQuality(packet([videoAsset(noTrack), videoAsset(muted)]))
  schema(report)
  assert.equal(finding(report, 'audio-track').status, 'failed')
  assert.equal(finding(report, 'decode').status, 'passed')
  assert.equal(finding(report, 'audio-volume').status, 'unverified')
  assert.equal(finding(report, 'audio-track', 1).status, 'passed')
  assert.equal(finding(report, 'decode', 1).status, 'passed')
  assert.equal(finding(report, 'audio-volume', 1).status, 'failed')
  assert.match(finding(report, 'audio-volume', 1).detail, /峰值 -/)
  assert.ok(report.issues.some(issue => issue.id === 'asset-1-audio-silent' && issue.severity === 'error'))
})

test('real silence intervals use media seconds, accounting for a delayed audio track and nonzero container start', real, async () => {
  const path = encode([
    '-f', 'lavfi', '-i', 'color=c=black:s=64x64:r=5:d=8',
    '-itsoffset', '3', '-f', 'lavfi', '-i', "sine=frequency=440:sample_rate=8000:duration=5,volume=0:enable='between(t,1,4)'",
    '-c:v', 'mpeg4', '-c:a', 'pcm_s16le', '-output_ts_offset', '10',
  ], join(temp, 'offset-silence.mkv'))
  const report = await inspectQuality(packet([videoAsset(path)]))
  schema(report)
  assert.equal(finding(report, 'decode').status, 'passed')
  assert.equal(finding(report, 'audio-volume').status, 'passed')
  const silence = report.issues.find(issue => issue.id === 'asset-0-silence-0')
  assert.ok(silence, JSON.stringify(report))
  assert.equal(silence.severity, 'warning')
  assert.ok(silence.time >= 3.9 && silence.time < 4.3, JSON.stringify(silence))
  assert.equal(finding(report, 'silence').status, 'unverified')
})

test('real probing rejects truncated containers and real decoding detects damaged packets even when metadata is readable', real, async () => {
  const truncated = put('truncated.mp4', avMp4.subarray(0, Math.floor(avMp4.length * 0.6)))
  const damaged = Buffer.from(avMp4)
  // Damage only the first video packet, leaving its MP4 index and codec metadata intact.
  const source = put('packet-source.mp4')
  const packets = JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_packets', '-show_entries', 'packet=pos,size', '-of', 'json', source], { shell: false, windowsHide: true, timeout: 5000, encoding: 'utf8' })).packets
  damaged.fill(0xff, Number(packets[0].pos), Number(packets[0].pos) + Number(packets[0].size))
  const corrupt = put('damaged-packets.mp4', damaged)
  const report = await inspectQuality(packet([videoAsset(truncated), videoAsset(corrupt)]))
  schema(report)
  assert.equal(finding(report, 'probe').status, 'failed')
  assert.match(finding(report, 'probe').detail, /moov|数据无效/)
  assert.equal(finding(report, 'probe', 1).status, 'passed')
  assert.equal(finding(report, 'decode', 1).status, 'failed')
  const issue = report.issues.find(issue => issue.id === 'asset-1-decode')
  assert.equal(issue.severity, 'error')
  assert.equal('time' in issue, false, 'Packet and progress counters are not reliable media timestamps')
})

test('real cover dimensions use declared purposes, leaving generic YouTube and dual-cover purposes unverified', real, async () => {
  const landscape = png('landscape.png', '320x180')
  const vertical = png('vertical.png', '90x160')
  const share = png('share.png', '400x300')
  const unknown = await inspectQuality(packet([coverAsset(vertical)], 'youtube'))
  assert.equal(finding(unknown, 'ratio').status, 'unverified')
  assert.match(finding(unknown, 'dimensions').detail, /90×160/)
  const shorts = await inspectQuality(packet([coverAsset(vertical, 'YouTube Shorts 封面')], 'youtube'))
  assert.equal(finding(shorts, 'ratio').status, 'passed')
  const normal = await inspectQuality(packet([coverAsset(vertical, 'YouTube 横版封面')], 'youtube'))
  assert.equal(finding(normal, 'ratio').status, 'failed')
  const mixedPacket = packet([coverAsset(landscape, '横版封面'), coverAsset(vertical, '竖版封面')], 'youtube')
  mixedPacket.work.title = '示例动画（YouTube Shorts 版）'
  const mixed = await inspectQuality(mixedPacket)
  assert.equal(finding(mixed, 'ratio').status, 'passed')
  assert.equal(finding(mixed, 'ratio', 1).status, 'passed')
  const declared = await inspectQuality(packet([coverAsset(landscape, 'cover_16x9')]))
  assert.equal(finding(declared, 'ratio').status, 'passed')
  const dual = await inspectQuality(packet([coverAsset(share), coverAsset(share, '分享封面')], 'channels'))
  assert.equal(finding(dual, 'ratio').status, 'unverified')
  assert.equal(finding(dual, 'ratio', 1).status, 'passed')
  for (const report of [unknown, shorts, normal, mixed, declared, dual]) schema(report)
})

test('stale fingerprints, missing files and invalid packets return actionable reports without starting tools', async t => {
  const { calls } = fakeTools(t)
  const path = put('stale.mp4')
  const fingerprint = { size: statSync(path).size + 1, mtimeMs: statSync(path).mtimeMs }
  const staleTime = { size: statSync(path).size, mtimeMs: statSync(path).mtimeMs + 1 }
  const report = await inspectQuality(packet([{ ...videoAsset(path), fingerprint }, { ...videoAsset(path), fingerprint: staleTime }, videoAsset(join(temp, 'missing.mp4'))]))
  schema(report)
  assert.equal(finding(report, 'file').status, 'failed')
  assert.match(finding(report, 'file').detail, /指纹不一致/)
  assert.match(finding(report, 'file', 1).detail, /指纹不一致/)
  assert.match(finding(report, 'file', 2).detail, /文件不存在/)
  for (const value of [undefined, {}, { ...packet([]), version: 2 }]) {
    const invalid = await inspectQuality(value)
    schema(invalid)
    assert.equal(invalid.checks[0].status, 'failed')
  }
  assert.equal(calls.length, 0)
})

test('file mutations during probing or decoding invalidate measurements and cannot produce stale passes', async t => {
  const path = put('changing.mp4')
  let phase = 'probe'
  const { calls } = fakeTools(t, call => {
    const probe = call.args.includes('-show_entries')
    if ((probe && phase === 'probe') || (!probe && phase === 'decode')) writeFileSync(path, Buffer.concat([avMp4, Buffer.from('changed')]))
    return probe ? { stdout: JSON.stringify(mediaInfo()) } : { stdout: progress, stderr: volume }
  })
  for (const target of ['probe', 'decode']) {
    phase = target
    writeFileSync(path, avMp4)
    const start = calls.length
    const report = await inspectQuality(packet([videoAsset(path)]))
    schema(report)
    assert.equal(finding(report, 'file').status, 'failed')
    assert.equal(report.checks.some(check => check.assetIndex === 0 && check.status === 'passed'), false)
    assert.ok(report.issues.some(issue => issue.id === 'asset-0-changed'))
    assert.equal(calls.length - start, target === 'probe' ? 1 : 2)
  }
})

test('a later decode cannot conceal a replacement of an already-inspected asset', async t => {
  const first = put('completed-before-change.mp4')
  const second = put('later-decode.mp4')
  fakeTools(t, call => {
    if (call.args.includes('-show_entries')) return { stdout: JSON.stringify(mediaInfo()) }
    if (call.args[call.args.indexOf('-i') + 1] === second) writeFileSync(first, Buffer.concat([avMp4, Buffer.from('replaced')]))
    return { stdout: progress, stderr: volume }
  })
  const report = await inspectQuality(packet([videoAsset(first), videoAsset(second)]))
  schema(report)
  assert.equal(finding(report, 'file').status, 'failed')
  assert.equal(finding(report, 'decode').status, 'unverified')
  assert.equal(finding(report, 'audio-volume').status, 'unverified')
  assert.equal(finding(report, 'decode', 1).status, 'passed')
})

test('limits video selection and refuses full decode for unknown or over-30-minute duration', async t => {
  const path = put('bounded.mp4')
  let info = mediaInfo()
  const { calls } = fakeTools(t, call => call.args.includes('-show_entries') ? { stdout: JSON.stringify(info) } : { stdout: progress, stderr: volume })
  const report = await inspectQuality(packet(Array.from({ length: 5 }, () => videoAsset(path))))
  schema(report)
  assert.equal(calls.length, 8)
  assert.equal(finding(report, 'limit', 4).status, 'unverified')
  for (const duration of ['1801', 'N/A', '0']) {
    info = mediaInfo(duration)
    const start = calls.length
    const limited = await inspectQuality(packet([videoAsset(path)]))
    schema(limited)
    assert.equal(calls.length - start, 1)
    assert.equal(finding(limited, 'duration').status, 'unverified')
    assert.equal(finding(limited, 'decode').status, 'unverified')
    assert.equal(finding(limited, 'audio-volume').status, 'unverified')
  }
})

test('uses configured executables as argv with shell disabled and only discards decoded output', async t => {
  const path = put('name with ; & $() spaces.mp4')
  env(t, 'CREATOR_DESK_FFPROBE', 'C:/tools with spaces/probe;literal.exe')
  env(t, 'CREATOR_DESK_FFMPEG', 'C:/tools with spaces/decode&literal.exe')
  const { calls } = fakeTools(t)
  const report = await inspectQuality(packet([videoAsset(path)]))
  schema(report)
  assert.equal(finding(report, 'decode').status, 'passed')
  assert.deepEqual(calls.map(call => call.binary), [process.env.CREATOR_DESK_FFPROBE, process.env.CREATOR_DESK_FFMPEG])
  for (const call of calls) {
    assert.equal(call.options.shell, false)
    assert.equal(call.args[call.args.indexOf('-i') + 1], path)
    assert.equal(call.args.includes('-y'), false)
  }
  assert.deepEqual(calls[1].args.slice(-3), ['-f', 'null', '-'])
  assert.match(calls[1].args[calls[1].args.indexOf('-af') + 1], /volumedetect,silencedetect/)
})

test('missing tools, invalid JSON and bounded stderr return causes without leaking raw diagnostics', async t => {
  const secret = 'TOKEN_PRIVATE_EXAMPLE_DO_NOT_EXPOSE'
  const path = put('tool-errors.mp4')
  let mode = 'missing'
  const { calls } = fakeTools(t, () => mode === 'missing' ? { error: 'ENOENT' } : mode === 'json' ? { stdout: `{${secret}` } : { stderr: `private path /users/${secret}\nmoov atom not found\n`, code: 1 })
  for (const variant of ['missing', 'json', 'stderr']) {
    mode = variant
    const report = await inspectQuality(packet([videoAsset(path)]))
    schema(report)
    assert.equal(finding(report, 'probe').status, variant === 'stderr' ? 'failed' : 'unverified')
    assert.equal(JSON.stringify(report).includes(secret), false)
    if (variant === 'missing') assert.match(finding(report, 'probe').detail, /CREATOR_DESK_FFPROBE/)
    if (variant === 'stderr') assert.match(finding(report, 'probe').detail, /moov/)
  }
  assert.equal(calls.length, 3)
})

test('zero exit does not hide decode errors; only explicit error times produce media timestamps', async t => {
  const path = put('decode-diagnostics.mp4')
  let log = 'error while decoding at time 00:00:02.500\n'
  fakeTools(t, call => call.args.includes('-show_entries') ? { stdout: JSON.stringify(mediaInfo('20')) } : { stdout: progress, stderr: volume + log })
  const explicit = await inspectQuality(packet([videoAsset(path)]))
  schema(explicit)
  assert.equal(finding(explicit, 'decode').status, 'failed')
  assert.equal(finding(explicit, 'audio-volume').status, 'unverified')
  assert.equal(explicit.issues.find(issue => issue.id === 'asset-0-decode').time, 2.5)
  log = 'frame=300 time=00:05:00.000\nerror while decoding MB 25 18\n'
  const untimed = await inspectQuality(packet([videoAsset(path)]))
  assert.equal('time' in untimed.issues.find(issue => issue.id === 'asset-0-decode'), false)
  log = 'error while decoding pts_time:12.5\n'
  const absolute = await inspectQuality(packet([videoAsset(path)]))
  assert.equal(absolute.issues.find(issue => issue.id === 'asset-0-decode').time, 2.5)
  log = '[h264 @ 0x123] [error] slice header damaged\n'
  const tagged = await inspectQuality(packet([videoAsset(path)]))
  assert.equal(finding(tagged, 'decode').status, 'failed')
})

test('track metadata and a zero exit cannot substitute for measured volume or completed decoding', async t => {
  const path = put('incomplete-results.mp4')
  let output = progress
  let stderr = ''
  fakeTools(t, call => call.args.includes('-show_entries') ? { stdout: JSON.stringify(mediaInfo()) } : { stdout: output, stderr })
  const noVolume = await inspectQuality(packet([videoAsset(path)]))
  assert.equal(finding(noVolume, 'audio-track').status, 'passed')
  assert.equal(finding(noVolume, 'audio-volume').status, 'unverified')
  output = 'frame=5\nprogress=continue\n'
  stderr = volume
  const partial = await inspectQuality(packet([videoAsset(path)]))
  schema(partial)
  assert.equal(finding(partial, 'decode').status, 'unverified')
  assert.equal(finding(partial, 'audio-volume').status, 'unverified')
})

test('already-aborted and mid-decode cancellation return reports and kill the running child', async t => {
  const path = put('cancel.mp4')
  const control = new AbortController()
  const tools = fakeTools(t, call => call.args.includes('-show_entries') ? { stdout: JSON.stringify(mediaInfo()) } : null)
  const preAborted = new AbortController()
  preAborted.abort()
  const aborted = await inspectQuality(packet([videoAsset(path)]), { signal: preAborted.signal })
  schema(aborted)
  assert.equal(aborted.issues.some(issue => issue.id === 'media-selection'), false)
  assert.equal(tools.calls.length, 0)
  const pending = inspectQuality(packet([videoAsset(path)]), { signal: control.signal })
  await tools.until(2)
  control.abort()
  const report = await pending
  schema(report)
  assert.deepEqual(tools.calls[1].child.kills, ['SIGKILL'])
  assert.equal(finding(report, 'decode').status, 'unverified')
  assert.equal(finding(report, 'audio-volume').status, 'unverified')
  assert.ok(report.issues.some(issue => /取消/.test(issue.message)))
})

test('probe and decode deadlines kill hanging tools well below 90 seconds', async t => {
  const path = put('timeout.mp4')
  let hangProbe = true
  const tools = fakeTools(t, call => call.args.includes('-show_entries') && !hangProbe ? { stdout: JSON.stringify(mediaInfo()) } : null)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  for (const timeout of [12_000, 60_000]) {
    hangProbe = timeout === 12_000
    const count = tools.calls.length + (hangProbe ? 1 : 2)
    const pending = inspectQuality(packet([videoAsset(path)]))
    await tools.until(count)
    t.mock.timers.tick(timeout)
    const report = await pending
    schema(report)
    assert.deepEqual(tools.calls.at(-1).child.kills, ['SIGKILL'])
    assert.equal(finding(report, hangProbe ? 'probe' : 'decode').status, 'unverified')
    assert.ok(report.issues.some(issue => /超时/.test(issue.message)))
  }
})

test('the total run budget stops a later decode and a missing close event cannot hang cancellation', async t => {
  const path = put('total-budget.mp4')
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1_000_000 })
  let decoded = 0, mode = 'budget', ready
  let running = new Promise(resolve => { ready = resolve })
  const tools = fakeTools(t, call => {
    if (call.args.includes('-show_entries')) return { stdout: JSON.stringify(mediaInfo()) }
    if (mode === 'budget' && ++decoded <= 3) {
      t.mock.timers.tick(25_000)
      return { stdout: progress, stderr: volume }
    }
    if (mode === 'no-close') call.child.kill = signal => { call.child.kills.push(signal); return true }
    ready()
    return null
  })
  const pending = inspectQuality(packet(Array.from({ length: 4 }, () => videoAsset(path))))
  await running
  t.mock.timers.tick(5000)
  const report = await pending
  schema(report)
  assert.equal(finding(report, 'decode', 3).status, 'unverified')
  assert.ok(report.issues.some(issue => /80 秒/.test(issue.message)))
  assert.deepEqual(tools.calls.at(-1).child.kills, ['SIGKILL'])

  mode = 'no-close'
  running = new Promise(resolve => { ready = resolve })
  const controller = new AbortController()
  const cancelled = inspectQuality(packet([videoAsset(path)]), { signal: controller.signal })
  await running
  controller.abort()
  t.mock.timers.tick(1000)
  const result = await cancelled
  schema(result)
  assert.deepEqual(tools.calls.at(-1).child.kills, ['SIGKILL'])
  assert.equal(finding(result, 'decode').status, 'unverified')
})

test('excessive tool output kills the child and never returns an unbounded diagnostic', async t => {
  const path = put('output-limit.mp4')
  const secret = 'UNBOUNDED_PRIVATE_DIAGNOSTIC'
  const tools = fakeTools(t, () => ({ stderr: secret.repeat(50_000) }))
  const report = await inspectQuality(packet([videoAsset(path)]))
  schema(report)
  assert.deepEqual(tools.calls[0].child.kills, ['SIGKILL'])
  assert.equal(finding(report, 'probe').status, 'unverified')
  assert.match(finding(report, 'probe').detail, /输出超过安全上限/)
  assert.ok(JSON.stringify(report).length < 10_000)
  assert.equal(JSON.stringify(report).includes(secret), false)
})
