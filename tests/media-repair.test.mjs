import assert from 'node:assert/strict'
import childProcess, { execFileSync, spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { after, test } from 'node:test'
import { repairPlan, runRepairs } from '../media-repair.mjs'
import { silentMp4 } from './fixtures/media.mjs'

const temp = mkdtempSync(join(tmpdir(), 'desk-media-repair-'))
after(() => rmSync(temp, { recursive: true, force: true }))
const ffmpeg = process.env.CREATOR_DESK_FFMPEG || 'ffmpeg'
const ffprobe = process.env.CREATOR_DESK_FFPROBE || 'ffprobe'
const hasTools = [ffmpeg, ffprobe].every(binary => spawnSync(binary, ['-version'], { shell: false, windowsHide: true, timeout: 5000, stdio: 'ignore' }).status === 0)
const real = { skip: !hasTools && 'Real ffmpeg and ffprobe are required for media repair checks' }
let sequence = 0
const workspace = () => { const dir = join(temp, `w${++sequence}`); mkdirSync(dir); return dir }
const put = (dir, name, data) => { const path = join(dir, name); writeFileSync(path, data); return path }
const packet = assets => ({ version: 1, work: { id: 'repair-1', title: '修复测试', series: '测试' }, assets })
const report = (checks, issues = []) => ({ type: 'media-quality', version: 1, summary: '质检结果', checks, issues })
const ratioCheck = (index, detail) => ({ id: `asset-${index}-ratio`, label: '封面比例', status: 'failed', detail, assetIndex: index })
const volumeCheck = (index, detail) => ({ id: `asset-${index}-audio-volume`, label: '主音轨实际音量', status: 'failed', detail, assetIndex: index })
const coverAsset = (path, title = '封面') => ({ role: 'cover', title, path })
const videoAsset = (path, title = '成片') => ({ role: 'video', title, path })

function encode(args, path) {
  execFileSync(ffmpeg, ['-hide_banner', '-nostdin', '-v', 'error', ...args, path], { shell: false, windowsHide: true, timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] })
  return path
}
const png = (dir, name, size) => encode(['-f', 'lavfi', '-i', `color=c=blue:s=${size}`, '-frames:v', '1', '-threads', '1'], join(dir, name))
const quietVideo = (dir, name, gain = -30) => encode([
  '-f', 'lavfi', '-i', 'color=c=black:s=320x180:r=10:d=2',
  '-f', 'lavfi', '-i', `sine=frequency=440:sample_rate=44100:duration=2,volume=${gain}dB`,
  '-c:v', 'mpeg4', '-c:a', 'aac', '-b:a', '128k', '-shortest',
], join(dir, name))
const audibleVideo = (dir, name) => quietVideo(dir, name, 12)

function probeStreams(path) {
  return JSON.parse(execFileSync(ffprobe, ['-v', 'error', '-show_entries', 'format=duration:stream=index,codec_type,width,height,duration', '-of', 'json', '-i', path], {
    shell: false, windowsHide: true, timeout: 10_000, encoding: 'utf8',
  })).streams
}
function meanVolume(path) {
  const result = spawnSync(ffmpeg, ['-hide_banner', '-nostdin', '-v', 'info', '-i', path, '-map', '0:a:0', '-af', 'volumedetect', '-f', 'null', '-'], {
    shell: false, windowsHide: true, timeout: 20_000, encoding: 'utf8',
  })
  const match = /mean_volume:\s*(-?inf|-?\d+(?:\.\d+)?)\s*dB/.exec(result.stderr || '')
  assert.ok(match, `volumedetect failed: ${result.stderr}`)
  return /^-?inf$/i.test(match[1]) ? -Infinity : Number(match[1])
}
function schema(result) {
  assert.deepEqual(Object.keys(result).sort(), ['items', 'summary', 'type', 'version'])
  assert.equal(result.type, 'media-repair')
  assert.equal(result.version, 1)
  assert.equal(typeof result.summary, 'string')
  assert.match(result.summary, /^已修复 \d+ 项，需人工 \d+ 项，失败 \d+ 项$/)
  for (const item of result.items) {
    assert.ok(['cover-ratio', 'audio-loudness', 'manual'].includes(item.kind))
    assert.ok(['fixed', 'manual', 'failed'].includes(item.status))
    assert.equal(typeof item.detail, 'string')
    assert.ok(Number.isInteger(item.assetIndex) && item.assetIndex >= 0)
    if (item.status === 'fixed') {
      assert.equal(typeof item.verified, 'string')
      assert.ok(item.verified.length > 0)
      assert.deepEqual(Object.keys(item.output).sort(), ['mtimeMs', 'path', 'size'])
      assert.equal(typeof item.output.path, 'string')
      assert.ok(Number.isInteger(item.output.size) && item.output.size > 0)
      assert.ok(Number.isFinite(item.output.mtimeMs))
    } else {
      assert.equal(item.output, undefined)
      assert.equal(item.verified, undefined)
    }
  }
  assert.equal(result.summary, `已修复 ${result.items.filter(item => item.status === 'fixed').length} 项，需人工 ${result.items.filter(item => item.status === 'manual').length} 项，失败 ${result.items.filter(item => item.status === 'failed').length} 项`)
}
function env(t, key, value) {
  const previous = process.env[key]
  process.env[key] = value
  t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous })
}

// Model only the child-process boundary, for cancellation, deadlines and
// missing executables. Real integration tests below prove actual media repairs.
function fakeTools(t, handler) {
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
const coverProbe = () => JSON.stringify({
  format: { format_name: 'png_pipe', duration: 'N/A' },
  streams: [{ index: 0, codec_type: 'video', codec_name: 'png', width: 320, height: 180 }],
})

test('repairPlan only schedules deterministic cover and loudness repairs, handing everything else to a human with a reason', () => {
  const assets = [
    coverAsset('C:/media/cover.png'),
    videoAsset('C:/media/film.mp4'),
    videoAsset('C:/media/no-audio.mp4'),
    videoAsset('C:/media/broken.mp4'),
    videoAsset('C:/media/silence.mp4'),
    videoAsset('C:/media/long.mp4'),
    videoAsset('C:/media/visual.mp4'),
    videoAsset('C:/media/silent.mp4'),
    videoAsset('C:/media/loud-enough.mp4'),
    coverAsset('C:/media/vertical.png'),
    coverAsset('C:/media/unknown-target.png'),
  ]
  const quality = report([
    { id: 'asset-0-file', label: '素材文件', status: 'passed', detail: '文件存在', assetIndex: 0 },
    ratioCheck(0, '实测 320×180，目标 3:4（比例误差容限 2%）；裁切和文字安全区需另行核对'),
    volumeCheck(1, '主音轨峰值 -28.0 dB，平均 -26.4 dB，实测 44100 个采样'),
    { id: 'asset-2-audio-track', label: '音轨存在', status: 'failed', detail: '视频没有音轨；请检查是否遗漏配音或混音后重新导出', assetIndex: 2 },
    { id: 'asset-3-decode', label: '完整解码', status: 'failed', detail: '发现 3 条解码损坏记录；请重新导出或替换成片', assetIndex: 3 },
    { id: 'asset-4-silence', label: '主音轨静音区间', status: 'unverified', detail: '检测到 2 个低于 -50 dB 且持续至少 2 秒的区间；需要核对是否为有意留白', assetIndex: 4 },
    { id: 'asset-5-duration', label: '媒体时长', status: 'unverified', detail: '实测 2400 秒，超过单片 30 分钟检测上限；请分段检测', assetIndex: 5 },
    { id: 'asset-6-visual-review', label: '画面视觉质量', status: 'unverified', detail: '需要查看实际成片，核对黑屏、闪帧和构图', assetIndex: 6 },
    volumeCheck(7, '主音轨峰值 -62.0 dB，平均 -70.0 dB，实测 8000 个采样'),
    volumeCheck(8, '主音轨峰值 -12.0 dB，平均 -14.0 dB，实测 8000 个采样'),
    ratioCheck(9, '实测 90×160，目标 3:4'),
    ratioCheck(10, '实测 320×180'),
  ], [
    { id: 'asset-4-silence-0', message: '媒体 3.0 秒开始有 2 秒的静音或低音量；请核对是否为有意留白', severity: 'warning', assetIndex: 4 },
    { id: 'asset-5-duration-limit', message: '时长未知或超过检测上限，请修复媒体信息或分段检测', severity: 'warning', assetIndex: 5 },
    { id: 'visual-review', message: '画面视觉质量需要人工核对', severity: 'warning' },
  ])
  const plan = repairPlan(packet(assets), quality)
  const byAsset = index => plan.items.filter(item => item.assetIndex === index)
  assert.deepEqual(byAsset(0).map(item => item.kind), ['cover-ratio'])
  assert.match(byAsset(0)[0].action, /3:4/)
  assert.match(byAsset(0)[0].action, /135×180/)
  assert.deepEqual(byAsset(1).map(item => item.kind), ['audio-loudness'])
  assert.match(byAsset(1)[0].action, /loudnorm/)
  assert.match(byAsset(1)[0].action, /-16 LUFS/)
  for (const [index, keyword] of [[2, /音轨/], [3, /解码/], [4, /静音/], [5, /时长/], [6, /画面视觉/], [7, /静音/], [8, /未低于 -20 dB/], [10, /目标比例无法确定/]]) {
    assert.deepEqual(byAsset(index).map(item => item.kind), ['manual'], `asset ${index}`)
    assert.match(byAsset(index)[0].reason, keyword, `asset ${index}`)
    assert.equal(byAsset(index)[0].action, '交回人工处理')
  }
  assert.deepEqual(byAsset(9).map(item => item.kind), ['cover-ratio'])
  assert.match(byAsset(9)[0].action, /90×120/)
  for (const item of plan.items) {
    assert.ok(['cover-ratio', 'audio-loudness', 'manual'].includes(item.kind))
    assert.ok(Number.isInteger(item.assetIndex) && item.assetIndex >= 0)
  }
  // Nothing to repair, nothing to hand back.
  assert.deepEqual(repairPlan(packet([videoAsset('C:/media/ok.mp4')]), report([
    { id: 'asset-0-audio-volume', label: '主音轨实际音量', status: 'passed', detail: '主音轨峰值 -3.0 dB，平均 -18.0 dB', assetIndex: 0 },
  ])).items, [])
  // Invalid input never throws and never invents an asset index.
  for (const invalid of [repairPlan(null, quality), repairPlan(packet(assets), null), repairPlan(packet(assets), { ...quality, version: 2 })]) {
    assert.equal(invalid.items.length, 1)
    assert.equal(invalid.items[0].kind, 'manual')
    assert.match(invalid.items[0].reason, /修复输入无效/)
    assert.equal('assetIndex' in invalid.items[0], false)
  }
})

test('a mis-sized cover is cropped to an exact target ratio in 修复/ without touching the original', real, async () => {
  const dir = workspace()
  const source = png(dir, 'cover.png', '320x180')
  const bytes = readFileSync(source)
  const before = statSync(source)
  const input = packet([coverAsset(source)])
  const quality = report([ratioCheck(0, '实测 320×180，目标 3:4（比例误差容限 2%）；裁切和文字安全区需另行核对')])
  const result = await runRepairs(input, quality)
  schema(result)
  assert.equal(result.items.length, 1)
  const item = result.items[0]
  assert.equal(item.kind, 'cover-ratio')
  assert.equal(item.status, 'fixed')
  assert.match(item.detail, /135×180/)
  assert.match(item.verified, /135×180/)
  assert.match(item.verified, /3:4/)
  assert.equal(item.output.path, join(dir, '修复', 'cover-修复.png'))
  const streams = probeStreams(item.output.path)
  assert.deepEqual([streams[0].width, streams[0].height], [135, 180])
  assert.equal(streams[0].width * 4, streams[0].height * 3)
  assert.equal(item.output.size, statSync(item.output.path).size)
  // The original file is byte-identical and its mtime is untouched.
  const after = statSync(source)
  assert.deepEqual(readFileSync(source), bytes)
  assert.equal(after.size, before.size)
  assert.equal(after.mtimeMs, before.mtimeMs)
  assert.deepEqual(readdirSync(dir).sort(), ['cover.png', '修复'])

  // A second round must never overwrite the earlier output.
  const second = await runRepairs(input, quality)
  schema(second)
  assert.equal(second.items[0].status, 'fixed')
  assert.equal(second.items[0].output.path, join(dir, '修复', 'cover-修复-2.png'))
  assert.deepEqual(readdirSync(join(dir, '修复')).sort(), ['cover-修复-2.png', 'cover-修复.png'])
  assert.equal(statSync(join(dir, '修复', 'cover-修复.png')).size, item.output.size)
  assert.deepEqual(readFileSync(source), bytes)
})

test('a cover that already matches the target produces no output and says why', real, async () => {
  const dir = workspace()
  const source = png(dir, 'flat.png', '320x180')
  const files = readdirSync(dir).sort()
  const result = await runRepairs(packet([coverAsset(source)]), report([ratioCheck(0, '实测 320×180，目标 16:9（比例误差容限 2%）')]))
  schema(result)
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].kind, 'cover-ratio')
  assert.equal(result.items[0].status, 'manual')
  assert.match(result.items[0].detail, /已精确符合目标 16:9/)
  assert.match(result.items[0].detail, /无需修复/)
  assert.deepEqual(readdirSync(dir).sort(), files)
})

test('a quiet video is normalized with loudnorm and re-measured, keeping the video stream', real, async () => {
  const dir = workspace()
  const source = quietVideo(dir, 'quiet.mp4')
  const before = statSync(source)
  const bytes = readFileSync(source)
  const inputMean = meanVolume(source)
  assert.ok(inputMean < -20, `fixture must be too quiet, got ${inputMean}`)
  const inputVideo = probeStreams(source).find(stream => stream.codec_type === 'video')
  const result = await runRepairs(packet([videoAsset(source)]), report([volumeCheck(0, `主音轨峰值 ${(inputMean + 3).toFixed(1)} dB，平均 ${inputMean.toFixed(1)} dB，实测 88200 个采样`)]))
  schema(result)
  assert.equal(result.items.length, 1)
  const item = result.items[0]
  assert.equal(item.kind, 'audio-loudness')
  assert.equal(item.status, 'fixed', JSON.stringify(item))
  assert.equal(item.output.path, join(dir, '修复', 'quiet-修复.mp4'))
  const outputMean = meanVolume(item.output.path)
  assert.ok(outputMean > inputMean + 10, `expected a large gain, ${inputMean} -> ${outputMean}`)
  assert.ok(Math.abs(outputMean + 16) <= 3, `expected -16 dB ±3, got ${outputMean}`)
  assert.match(item.verified, /平均音量/)
  assert.match(item.verified, /-16±3 dB/)
  const outputVideo = probeStreams(item.output.path).find(stream => stream.codec_type === 'video')
  assert.equal(outputVideo.codec_type, 'video')
  assert.ok(Math.abs(Number(outputVideo.duration) - Number(inputVideo.duration)) <= 0.05)
  const after = statSync(source)
  assert.equal(after.size, before.size)
  assert.equal(after.mtimeMs, before.mtimeMs)
  assert.deepEqual(readFileSync(source), bytes)
})

test('a video without an audio track is handed back to a human instead of being "repaired"', real, async () => {
  const dir = workspace()
  const source = put(dir, 'silent.mp4', silentMp4)
  const files = readdirSync(dir).sort()
  const quality = report([
    { id: 'asset-0-audio-track', label: '音轨存在', status: 'failed', detail: '视频没有音轨；请检查是否遗漏配音或混音后重新导出', assetIndex: 0 },
    { id: 'asset-0-decode', label: '完整解码', status: 'passed', detail: '已完整解码主画面与主音轨，未发现解码错误', assetIndex: 0 },
    { id: 'asset-0-audio-volume', label: '主音轨实际音量', status: 'unverified', detail: '没有音轨，无法测量音量', assetIndex: 0 },
  ])
  assert.deepEqual(repairPlan(packet([videoAsset(source)]), quality).items.map(item => item.kind), ['manual'])
  const result = await runRepairs(packet([videoAsset(source)]), quality)
  schema(result)
  assert.equal(result.items[0].status, 'manual')
  assert.match(result.items[0].detail, /音轨/)
  assert.match(result.items[0].detail, /人工/)
  assert.deepEqual(readdirSync(dir).sort(), files)
})

test('a stale low-volume report is re-measured and never fabricates a repair', real, async () => {
  const dir = workspace()
  const source = audibleVideo(dir, 'audible.mp4')
  const actual = meanVolume(source)
  assert.ok(actual >= -20, `fixture must be loud enough, got ${actual}`)
  const files = readdirSync(dir).sort()
  const result = await runRepairs(packet([videoAsset(source)]), report([volumeCheck(0, '主音轨峰值 -30.0 dB，平均 -28.0 dB，实测 44100 个采样')]))
  schema(result)
  assert.equal(result.items[0].kind, 'audio-loudness')
  assert.equal(result.items[0].status, 'manual')
  assert.match(result.items[0].detail, /未低于 -20 dB/)
  assert.match(result.items[0].detail, /无需修复/)
  assert.deepEqual(readdirSync(dir).sort(), files)
})

test('a missing ffmpeg is reported as failed instead of crashing or writing output', real, async t => {
  const dir = workspace()
  const source = png(dir, 'cover.png', '320x180')
  env(t, 'CREATOR_DESK_FFMPEG', join(dir, 'missing-tools', 'ffmpeg.exe'))
  const quality = report([ratioCheck(0, '实测 320×180，目标 3:4')])
  const result = await runRepairs(packet([coverAsset(source)]), quality)
  schema(result)
  assert.equal(result.items[0].status, 'failed')
  assert.match(result.items[0].detail, /CREATOR_DESK_FFMPEG/)
  const video = quietVideo(dir, 'quiet.mp4')
  const loudness = await runRepairs(packet([videoAsset(video)]), report([volumeCheck(0, '主音轨峰值 -48.0 dB，平均 -51.0 dB')]))
  schema(loudness)
  assert.equal(loudness.items[0].status, 'failed')
  assert.match(loudness.items[0].detail, /CREATOR_DESK_FFMPEG/)
  assert.deepEqual(readdirSync(join(dir, '修复')), [])
})

test('an already-aborted signal returns failed items and touches no media', real, async () => {
  const dir = workspace()
  const source = png(dir, 'cover.png', '320x180')
  const controller = new AbortController()
  controller.abort()
  const result = await runRepairs(packet([coverAsset(source)]), report([ratioCheck(0, '实测 320×180，目标 3:4')]), { signal: controller.signal })
  schema(result)
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].status, 'failed')
  assert.match(result.items[0].detail, /取消/)
  assert.deepEqual(readdirSync(dir), ['cover.png'])
})

test('cancellation during a running tool kills it and reports the real partial result', async t => {
  const dir = workspace()
  const source = png(dir, 'cover.png', '320x180')
  const controller = new AbortController()
  const tools = fakeTools(t, call => call.args.includes('-show_entries') ? { stdout: coverProbe() } : null)
  const pending = runRepairs(packet([coverAsset(source)]), report([ratioCheck(0, '实测 320×180，目标 3:4')]), { signal: controller.signal })
  await tools.until(2)
  controller.abort()
  const result = await pending
  schema(result)
  assert.equal(result.items[0].status, 'failed')
  assert.match(result.items[0].detail, /取消/)
  assert.deepEqual(tools.calls.at(-1).child.kills, ['SIGKILL'])
  assert.deepEqual(readdirSync(join(dir, '修复')), [])
})

test('a hanging encode times out, is killed, and returns failed', async t => {
  const dir = workspace()
  const source = png(dir, 'cover.png', '320x180')
  const tools = fakeTools(t, call => call.args.includes('-show_entries') ? { stdout: coverProbe() } : null)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = runRepairs(packet([coverAsset(source)]), report([ratioCheck(0, '实测 320×180，目标 3:4')]))
  await tools.until(2)
  t.mock.timers.tick(100_000)
  const result = await pending
  schema(result)
  assert.equal(result.items[0].status, 'failed')
  assert.match(result.items[0].detail, /超时/)
  assert.deepEqual(tools.calls.at(-1).child.kills, ['SIGKILL'])
})

test('an unwritable 修复/ location returns failed and leaves the original alone', real, async () => {
  const dir = workspace()
  const source = png(dir, 'cover.png', '320x180')
  const bytes = readFileSync(source)
  const before = statSync(source)
  writeFileSync(join(dir, '修复'), 'occupied')
  const result = await runRepairs(packet([coverAsset(source)]), report([ratioCheck(0, '实测 320×180，目标 3:4')]))
  schema(result)
  assert.equal(result.items[0].status, 'failed')
  assert.match(result.items[0].detail, /输出目录/)
  assert.deepEqual(readFileSync(source), bytes)
  assert.equal(statSync(source).mtimeMs, before.mtimeMs)
  assert.equal(readFileSync(join(dir, '修复'), 'utf8'), 'occupied')
})

test('invalid input returns a media-repair v1 failure report without an invented asset index', async () => {
  for (const [input, quality] of [[null, null], [{}, report([])], [packet([]), { type: 'media-quality', version: 2 }], [packet([]), null]]) {
    const result = await runRepairs(input, quality)
    assert.equal(result.type, 'media-repair')
    assert.equal(result.version, 1)
    assert.match(result.summary, /^修复输入无效/)
    // The contract requires every item to cite an in-range asset; an invalid packet has none.
    assert.deepEqual(result.items, [])
  }
})

test('a round repairs at most 12 assets and reports the rest as failed', async t => {
  const dir = workspace()
  const source = png(dir, 'cover.png', '320x180')
  const tools = fakeTools(t, call => call.args.includes('-show_entries') ? { stdout: coverProbe() } : { code: 0 })
  const assets = Array.from({ length: 13 }, () => coverAsset(source))
  const checks = assets.map((_, index) => ratioCheck(index, '实测 320×180，目标 3:4'))
  const result = await runRepairs(packet(assets), report(checks))
  schema(result)
  assert.equal(result.items.length, 13)
  assert.equal(result.items.slice(0, 12).every(item => item.status === 'failed'), true)
  assert.match(result.items[12].detail, /最多修复 12 个素材/)
  assert.equal(tools.calls.length, 24)
})
