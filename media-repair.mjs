// Deterministic repair step for the media quality bot chain.
//
// The quality bot reports problems; this module turns the subset that can be
// repaired deterministically (cover aspect ratio, too-quiet main audio track)
// into real repairs, verifies every output by re-measuring it, and hands
// everything else back to a human with a concrete reason.
//
// Invariants: the original file is never touched, outputs always land in a
// `修复/` sibling directory with a unique name, every tool call is a direct
// argv spawn without a shell, and all work is bounded (12 assets per round,
// 120 s per asset, 180 s per round, cancellable).
import { spawn } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import { copyFile, mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { StringDecoder } from 'node:string_decoder'

const MAX_ASSETS = 12
const ASSET_MS = 120_000
const RUN_MS = 180_000
const PROBE_MS = 20_000
const MEASURE_MS = 90_000
const ENCODE_MS = 100_000
const OUTPUT_BYTES = 1024 * 1024
const MAX_DETAIL = 600
const TARGET_LUFS = -16
const LOUDNESS_TOLERANCE = 3
const LOW_MEAN_DB = -20
const SILENT_PEAK_DB = -60
const MAX_DIMENSION = 4096
const REPAIR_DIR = '修复'
const OUTPUT_EXTENSIONS = new Set(['mp4', 'mov', 'm4v', 'mkv', 'webm', 'ts', 'flv'])

const number = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : undefined
const clip = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : ''
const db = value => Number.isFinite(value) ? value.toFixed(1) : '-inf'
const seconds = value => Number.isFinite(value) ? value.toFixed(3).replace(/\.?0+$/, '') : '未知'
const toolPath = name => process.env[`CREATOR_DESK_${name.toUpperCase()}`] || name

// Keep only recognized causes. Never echo paths, metadata or arbitrary stderr.
function diagnostic(line) {
  if (/already exists/i.test(line)) return '输出文件已存在，未覆盖；请人工整理 修复/ 目录中的同名文件后重试'
  if (/no space left|disk full/i.test(line)) return '输出目录空间不足；请清理后重试'
  if (/moov atom not found/i.test(line)) return 'MP4 缺少 moov 索引，文件可能被截断；需人工重新导出'
  if (/permission denied|access is denied/i.test(line)) return '工具无权读写文件；请检查文件权限和占用情况'
  if (/no such file or directory|error opening input file/i.test(line)) return '工具无法打开输入文件；请检查文件是否仍然存在且可读'
  if (/no such filter|filter not found|unrecognized option|option not found|decoder .*not found|unknown decoder|unknown encoder/i.test(line)) return '工具缺少所需的编码器、解码器、滤镜或参数支持；请安装完整版本的 ffmpeg/ffprobe'
  if (/protocol .*not on whitelist/i.test(line)) return '输入需要外部协议；请改用独立的本地媒体文件'
  if (/invalid data found|invalid input|could not find codec parameters/i.test(line)) return '输入媒体数据无效或编解码参数损坏；需人工重新导出或替换文件'
}

// A direct child, bounded output and a hard kill deadline. No shell is involved,
// including on Windows. The fallback bounds even a missing child close event.
function runTool(name, args, { signal, deadline, timeout, onLine = () => {} }) {
  return new Promise(resolveResult => {
    const budget = Math.min(timeout, deadline - Date.now())
    if (signal?.aborted || budget <= 0) {
      resolveResult({ reason: signal?.aborted ? 'cancelled' : 'budget', code: null, stdout: '', causes: [] })
      return
    }
    let child, timer, reapTimer, finished = false, reason, spawnCode
    let stdout = '', stdoutBytes = 0, stderrBytes = 0, pending = ''
    const decoder = new StringDecoder('utf8')
    const causes = new Set()
    const line = text => {
      const cause = diagnostic(text)
      if (cause) causes.add(cause)
      onLine(text)
    }
    const finish = code => {
      if (finished) return
      finished = true
      clearTimeout(timer)
      clearTimeout(reapTimer)
      signal?.removeEventListener('abort', cancel)
      if (pending) line(pending)
      resolveResult({ reason, spawnCode, code, stdout, causes: [...causes] })
    }
    const terminate = why => {
      if (finished || reason) return
      reason = why
      try { child?.kill('SIGKILL') } catch { /* Still finish on the bounded fallback. */ }
      if (!finished) reapTimer = setTimeout(() => { child?.stdout?.destroy(); child?.stderr?.destroy(); child?.unref(); finish(null) }, 1000)
    }
    const cancel = () => terminate('cancelled')
    try {
      child = spawn(toolPath(name), args, { shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      spawnCode = error.code
      reason = 'spawn'
      finish(null)
      return
    }
    child.on('error', error => { spawnCode = error.code; reason ||= 'spawn'; finish(null) })
    child.on('close', code => finish(code))
    child.stdout.on('data', chunk => {
      stdoutBytes += chunk.length
      if (stdoutBytes > OUTPUT_BYTES) { terminate('output'); return }
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', chunk => {
      stderrBytes += chunk.length
      if (stderrBytes > OUTPUT_BYTES) { terminate('output'); return }
      pending += decoder.write(chunk)
      let end
      while ((end = pending.indexOf('\n')) >= 0) {
        line(pending.slice(0, end).slice(0, 4096))
        pending = pending.slice(end + 1)
      }
      if (pending.length > 4096) { pending = ''; terminate('output') }
    })
    signal?.addEventListener('abort', cancel, { once: true })
    timer = setTimeout(() => terminate(budget < timeout ? 'budget' : 'timeout'), budget)
    if (signal?.aborted) cancel()
  })
}

function processCause(result, name) {
  const setting = `CREATOR_DESK_${name.toUpperCase()}`
  switch (result.reason) {
    case 'cancelled': return '修复已取消；本次进程已终止，原文件未改动'
    case 'budget': return `本轮修复已达到 ${RUN_MS / 1000} 秒时间上限；请分批修复其余素材`
    case 'timeout': return `${name} 超时并已终止；请检查文件大小或缩短单个素材后重试`
    case 'output': return `${name} 输出超过安全上限，进程已终止；请检查文件是否损坏或工具是否正常`
    case 'spawn': {
      const cause = result.spawnCode === 'ENOENT' ? '未找到可执行文件' : result.spawnCode === 'EACCES' || result.spawnCode === 'EPERM' ? '可执行文件权限被拒绝' : '无法启动可执行文件'
      return `${name} ${cause}；请安装工具到 PATH 或配置 ${setting} 为可直接执行的程序路径`
    }
    default: return `${name} 退出码 ${Number.isInteger(result.code) ? result.code : '未知'}；${result.causes[0] || '工具未正常完成，请用完整版本的工具检查所选文件'}`
  }
}

// ---------------------------------------------------------------------------
// Report interpretation
// ---------------------------------------------------------------------------

const isCoverRole = role => typeof role === 'string' && /^cover(?:$|[-_:])/.test(role)
const isVideoRole = role => role === 'video'

function suffixOf(item, assetIndex) {
  const id = typeof item?.id === 'string' ? item.id : ''
  const prefix = `asset-${assetIndex}-`
  return (id.startsWith(prefix) ? id.slice(prefix.length) : id).toLowerCase()
}

// Map an arbitrary check/issue id onto a small set of causes. `ratio` and
// `loudness` are the only categories that can be repaired automatically.
function categoryOf(suffix) {
  const key = String(suffix || '').toLowerCase()
  // `duration` contains the letters of `ratio`, so the ratio pattern is anchored.
  if (/duration|length|too-?long/.test(key)) return 'duration'
  if (/(?:^|[-_])ratios?(?:$|[-_])|aspect/.test(key)) return 'ratio'
  if (/volume|loudness|db|level/.test(key)) return 'loudness'
  if (/audio-?track|no-?audio|missing-?audio|audio-?missing/.test(key)) return 'audio-track'
  if (/probe|container|video-?missing|codec|index|moov/.test(key)) return 'container'
  if (/decode|decoding/.test(key)) return 'decode'
  if (/silence|silent/.test(key)) return 'silence'
  if (/visual|black|blur|frame/.test(key)) return 'visual'
  if (/content|copy|text|claim/.test(key)) return 'content'
  if (/caption|subtitle|cropping|safe-?area/.test(key)) return 'caption'
  if (/file|fingerprint|changed|missing/.test(key)) return 'file'
  if (/limit|count/.test(key)) return 'limit'
  if (/dimension|size|pixel/.test(key)) return 'dimensions'
  if (/scope|role|kind/.test(key)) return 'scope'
  return 'other'
}

function parseRatioDetail(detail) {
  if (typeof detail !== 'string') return undefined
  const match = /实测\s*(\d+)\s*[×xX*]\s*(\d+)[^0-9]{0,16}?目标\s*(\d+)\s*[:：]\s*(\d+)/.exec(detail)
  if (!match) return undefined
  const [width, height, rw, rh] = match.slice(1).map(Number)
  if (!(width > 0 && height > 0 && rw > 0 && rh > 0)) return undefined
  return { width, height, rw, rh }
}

function parseVolumeDetail(detail) {
  if (typeof detail !== 'string') return undefined
  const mean = /平均\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(detail)
  const peak = /峰值\s*(-?inf|-?\d+(?:\.\d+)?)\s*dB/i.exec(detail)
  const value = {
    mean: mean ? Number(mean[1]) : undefined,
    peak: peak ? (/^-?inf$/i.test(peak[1]) ? -Infinity : Number(peak[1])) : undefined,
  }
  return value.mean === undefined && value.peak === undefined ? undefined : value
}

// Largest pixel-exact multiple of the target ratio that fits inside the source
// frame, so a repair never upscales the cover.
function targetPixels({ width, height, rw, rh }) {
  const ceiling = Math.max(1, Math.floor(MAX_DIMENSION / Math.max(rw, rh)))
  const k = Math.max(1, Math.min(ceiling, Math.floor(width / rw), Math.floor(height / rh)))
  return { width: rw * k, height: rh * k }
}

const LOUDNESS_PHRASE = '音量测量结果不可用，需人工确认主音轨音量'
const PHRASES = {
  'audio-track': '缺少可用音轨，需人工补配音或重新混音',
  container: '容器或媒体信息损坏，需人工重新导出',
  decode: '解码失败，需人工重新导出或替换成片',
  silence: '存在静音或接近静音的音轨区间，增益无法修复，需人工确认是否为有意留白',
  duration: '时长未知或超出限制，需人工剪辑后分段处理',
  visual: '画面视觉质量需人工查看实际成片',
  content: '内容与公开文案需人工核对',
  caption: '字幕与裁切需人工在平台预览中核对',
  file: '素材文件状态异常，需人工确认最新版本',
  limit: '素材数量超出本轮上限，需分批处理',
  dimensions: '封面尺寸信息异常，需人工确认',
  scope: '该素材不是视频或封面，需人工确认用途',
  ratio: '封面目标比例无法确定，需人工确认用途后裁切',
  loudness: LOUDNESS_PHRASE,
  other: '仍有未通过的检查项，需人工核对',
}

function loudnessReason(detail) {
  const measured = parseVolumeDetail(detail)
  if (measured?.peak !== undefined && measured.peak <= SILENT_PEAK_DB) return `主音轨峰值 ${db(measured.peak)} dB，接近静音，增益无法修复，需人工补配音或重新混音`
  if (measured?.mean !== undefined) return `主音轨平均音量 ${db(measured.mean)} dB 未低于 ${LOW_MEAN_DB} dB，无需自动归一`
  return LOUDNESS_PHRASE
}

function reasonText(entry) {
  if (entry.category === 'loudness') return loudnessReason(entry.detail)
  const phrase = PHRASES[entry.category] || PHRASES.other
  return entry.detail ? `${phrase}：${entry.detail}` : phrase
}

function invalidReason(packet, report) {
  if (!packet || typeof packet !== 'object' || Array.isArray(packet)) return '需要 version: 1、work 和 assets 数组的素材包'
  if (packet.version !== 1 || !packet.work || !Array.isArray(packet.assets)) return '需要 version: 1、work 和 assets 数组的素材包'
  if (packet.assets.length > 64) return '单轮素材包最多 64 个素材，请缩小范围后重试'
  if (!report || typeof report !== 'object' || Array.isArray(report)) return '需要 media-quality 版本 1 的质检报告'
  if (report.type !== 'media-quality' || report.version !== 1 || !Array.isArray(report.checks) || !Array.isArray(report.issues)) return '需要 media-quality 版本 1 的质检报告（checks 与 issues 数组）'
  return null
}

// Categories that make the two automatic repairs unsafe or impossible.
const BLOCKERS = {
  'cover-ratio': new Set(['container', 'file', 'decode', 'limit', 'scope', 'dimensions']),
  'audio-loudness': new Set(['container', 'file', 'decode', 'audio-track', 'silence', 'duration', 'limit', 'scope', 'dimensions']),
}

function assetEntries(report, assetIndex) {
  const checks = report.checks
    .filter(item => item && typeof item === 'object' && item.assetIndex === assetIndex && item.status !== 'passed')
    .map(item => ({ id: item.id, category: categoryOf(suffixOf(item, assetIndex)), status: item.status, detail: clip(item.detail, MAX_DETAIL) }))
  const issues = report.issues
    .filter(item => item && typeof item === 'object' && item.assetIndex === assetIndex)
    .map(item => ({ id: item.id, category: categoryOf(suffixOf(item, assetIndex)), status: item.severity === 'error' ? 'failed' : 'unverified', detail: clip(item.message, MAX_DETAIL) }))
  return [...checks, ...issues]
}

function planAsset(packet, report, assetIndex) {
  const asset = packet.assets[assetIndex]
  const entries = assetEntries(report, assetIndex)
  if (!entries.length) return []
  // Repair only applies to media. A text asset (copy, notes) is not a defect to fix here.
  if (!isCoverRole(asset?.role) && !isVideoRole(asset?.role)) return []
  const pathOk = asset && typeof asset.path === 'string' && asset.path.length > 0 && !asset.path.includes('\0')
  const checks = report.checks.filter(item => item && typeof item === 'object' && item.assetIndex === assetIndex)
  const items = []
  let repaired
  if (pathOk && isCoverRole(asset.role)) {
    const ratio = checks.find(item => item.status === 'failed' && categoryOf(suffixOf(item, assetIndex)) === 'ratio')
    const target = ratio && parseRatioDetail(ratio.detail)
    if (ratio && target && !entries.some(entry => entry.id !== ratio.id && BLOCKERS['cover-ratio'].has(entry.category))) {
      const size = targetPixels(target)
      items.push({
        assetIndex, kind: 'cover-ratio',
        action: `按目标 ${target.rw}:${target.rh} 裁切并缩放到 ${size.width}×${size.height} 像素，输出 PNG 到同目录 ${REPAIR_DIR}/ 子目录`,
      })
      repaired = ratio.id
    }
  } else if (pathOk && isVideoRole(asset.role)) {
    const volume = checks.find(item => item.status === 'failed' && categoryOf(suffixOf(item, assetIndex)) === 'loudness')
    const measured = volume && parseVolumeDetail(volume.detail)
    const tooQuiet = measured?.mean !== undefined && measured.mean < LOW_MEAN_DB && !(measured.peak !== undefined && measured.peak <= SILENT_PEAK_DB)
    if (volume && tooQuiet && !entries.some(entry => entry.id !== volume.id && BLOCKERS['audio-loudness'].has(entry.category))) {
      items.push({
        assetIndex, kind: 'audio-loudness',
        action: `用 loudnorm 将主音轨平均音量归一到约 ${TARGET_LUFS} LUFS，视频流复制、只重编码音频，输出到同目录 ${REPAIR_DIR}/ 子目录`,
      })
      repaired = volume.id
    }
  }
  const reasons = []
  const seen = new Set()
  for (const entry of entries) {
    if (repaired && entry.id === repaired) continue
    const key = entry.category === 'other' ? `other:${entry.id}` : entry.category
    if (seen.has(key)) continue
    seen.add(key)
    reasons.push(reasonText(entry))
  }
  if (!pathOk) reasons.unshift('素材缺少有效的本地文件路径，需人工重新选择')
  if (reasons.length) {
    items.push({ assetIndex, kind: 'manual', action: '交回人工处理', reason: clip(reasons.join('；'), 2000) })
  }
  return items
}

/** Map the deterministic repairs in a quality report onto a bounded plan. */
export function repairPlan(packet, report) {
  try {
    const invalid = invalidReason(packet, report)
    if (invalid) return { items: [{ kind: 'manual', action: '交回人工处理', reason: `修复输入无效：${invalid}` }] }
    const indexes = new Set()
    for (const item of [...report.checks, ...report.issues]) {
      if (!item || typeof item !== 'object') continue
      if (Number.isInteger(item.assetIndex) && item.assetIndex >= 0 && item.assetIndex < packet.assets.length) indexes.add(item.assetIndex)
    }
    const items = []
    for (const assetIndex of [...indexes].sort((a, b) => a - b)) items.push(...planAsset(packet, report, assetIndex))
    return { items }
  } catch {
    return { items: [{ kind: 'manual', action: '交回人工处理', reason: '修复输入无效：无法读取素材包或质检报告' }] }
  }
}

// ---------------------------------------------------------------------------
// Tool wrappers
// ---------------------------------------------------------------------------

const PROBE_ARGS = file => [
  '-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_entries',
  'format=format_name,duration,start_time:stream=index,codec_type,codec_name,width,height,duration,start_time,sample_aspect_ratio:stream_disposition=attached_pic,default:stream_side_data=rotation',
  '-of', 'json', '-i', file,
]

const validStream = stream => stream && Number.isInteger(stream.index) && stream.index >= 0

function mainStreams(info) {
  const streams = Array.isArray(info?.streams) ? info.streams : []
  const videos = streams.filter(stream => validStream(stream) && stream.codec_type === 'video' && !stream.disposition?.attached_pic)
  const audios = streams.filter(stream => validStream(stream) && stream.codec_type === 'audio')
  return { video: videos.find(stream => stream.disposition?.default) || videos[0], audio: audios.find(stream => stream.disposition?.default) || audios[0] }
}

const streamDuration = (stream, info) => number(stream?.duration) ?? number(info?.format?.duration)

async function probeInfo(file, { signal, deadline }) {
  const result = await runTool('ffprobe', PROBE_ARGS(file), { signal, deadline, timeout: PROBE_MS })
  if (result.reason || result.code !== 0) return { error: processCause(result, 'ffprobe') }
  let info
  try { info = JSON.parse(result.stdout) } catch { /* Treated as an unusable response. */ }
  if (!info || !Array.isArray(info.streams) || info.streams.length > 64) return { error: 'ffprobe 未返回可用的媒体信息；请检查工具版本和配置' }
  return { info }
}

async function measureVolume(file, selector, { signal, deadline }) {
  let samples, mean, peak
  const result = await runTool('ffmpeg', [
    '-hide_banner', '-nostdin', '-nostats', '-v', 'info', '-threads', '1', '-protocol_whitelist', 'file,pipe',
    '-i', file, '-map', selector, '-af', 'volumedetect', '-f', 'null', '-',
  ], {
    signal, deadline, timeout: MEASURE_MS,
    onLine(line) {
      if (!/\[Parsed_volumedetect_\d+\s+@/.test(line)) return
      const count = /\bn_samples:\s*(\d+)/.exec(line)
      const max = /\bmax_volume:\s*(-?inf|-?\d+(?:\.\d+)?)\s*dB/i.exec(line)
      const average = /\bmean_volume:\s*(-?inf|-?\d+(?:\.\d+)?)\s*dB/i.exec(line)
      if (count) samples = Number(count[1])
      if (max) peak = /^-?inf$/i.test(max[1]) ? -Infinity : Number(max[1])
      if (average) mean = /^-?inf$/i.test(average[1]) ? -Infinity : Number(average[1])
    },
  })
  if (result.reason || result.code !== 0) return { error: processCause(result, 'ffmpeg') }
  if (!(samples > 0) || mean === undefined) return { error: '未取得 volumedetect 实际采样结果，请检查 ffmpeg 滤镜支持' }
  return { mean, peak, samples }
}

// ---------------------------------------------------------------------------
// File helpers
// ---------------------------------------------------------------------------

async function fileStat(file) {
  try {
    const value = await stat(file)
    if (!value.isFile()) return { error: '所选路径不是普通文件，需人工重新选择' }
    return { stat: value }
  } catch (error) {
    if (error?.code === 'ENOENT') return { error: '素材文件不存在，需人工重新选择' }
    if (error?.code === 'EACCES' || error?.code === 'EPERM') return { error: '无权读取素材文件，需人工检查权限' }
    return { error: '无法读取素材文件状态，需人工检查文件是否可访问' }
  }
}

async function ensureDir(dir) {
  try {
    await mkdir(dir, { recursive: true })
    return {}
  } catch (error) {
    const code = error?.code
    if (code === 'EEXIST' || code === 'ENOTDIR') return { error: `输出目录 ${REPAIR_DIR}/ 无法创建，请人工整理同目录下的同名文件后重试` }
    if (code === 'EACCES' || code === 'EPERM') return { error: `输出目录 ${REPAIR_DIR}/ 没有写入权限，请人工调整权限后重试` }
    return { error: `无法创建输出目录 ${REPAIR_DIR}/，请人工确认同目录是否可写` }
  }
}

async function uniquePath(dir, base, ext) {
  for (let index = 1; index <= 99; index++) {
    const name = index === 1 ? `${base}-${REPAIR_DIR}.${ext}` : `${base}-${REPAIR_DIR}-${index}.${ext}`
    const candidate = join(dir, name)
    try { await stat(candidate) } catch { return candidate }
  }
  return undefined
}

async function discard(file) {
  try { await rm(file, { force: true }) } catch { /* Nothing to clean up. */ }
}

const unchanged = (before, after) => Boolean(after?.stat) && after.stat.size === before.stat.size && after.stat.mtimeMs === before.stat.mtimeMs

function ratioTarget(report, assetIndex) {
  const check = report.checks.find(item => item && typeof item === 'object' && item.assetIndex === assetIndex &&
    item.status === 'failed' && categoryOf(suffixOf(item, assetIndex)) === 'ratio')
  return check && parseRatioDetail(check.detail)
}

const outputExtension = file => {
  const ext = extname(file).slice(1).toLowerCase()
  return OUTPUT_EXTENSIONS.has(ext) ? ext : 'mp4'
}

// ---------------------------------------------------------------------------
// Repairs
// ---------------------------------------------------------------------------

async function repairCover(packet, report, assetIndex, { signal, deadline }) {
  const asset = packet.assets[assetIndex]
  if (!asset || typeof asset.path !== 'string' || !asset.path || asset.path.includes('\0')) return { status: 'failed', detail: '素材缺少有效的本地文件路径，需人工重新选择' }
  const file = resolve(asset.path)
  const before = await fileStat(file)
  if (before.error) return { status: 'failed', detail: before.error }
  const target = ratioTarget(report, assetIndex)
  if (!target) return { status: 'failed', detail: '质检报告未给出可用的实测尺寸和目标比例，需人工裁切' }
  const probed = await probeInfo(file, { signal, deadline })
  if (probed.error) return { status: 'failed', detail: probed.error }
  const { video } = mainStreams(probed.info)
  if (!video || !(video.width > 0) || !(video.height > 0)) return { status: 'failed', detail: '未发现具有有效尺寸的画面流，无法裁切，需人工重新导出' }
  const rotation = number(video.side_data_list?.find(data => data.rotation !== undefined)?.rotation) ?? 0
  const rotated = Math.abs(rotation % 180) === 90
  const width = rotated ? video.height : video.width
  const height = rotated ? video.width : video.height
  if (width * target.rh === height * target.rw) {
    return { status: 'manual', detail: `封面实测 ${width}×${height}，已精确符合目标 ${target.rw}:${target.rh}，无需修复` }
  }
  const size = targetPixels({ width, height, rw: target.rw, rh: target.rh })
  const dir = join(dirname(file), REPAIR_DIR)
  const created = await ensureDir(dir)
  if (created.error) return { status: 'failed', detail: created.error }
  const out = await uniquePath(dir, basename(file, extname(file)), 'png')
  if (!out) return { status: 'failed', detail: `${REPAIR_DIR}/ 目录中同名文件过多，请人工整理后再修复` }
  const filter = `scale=${size.width}:${size.height}:force_original_aspect_ratio=increase:flags=lanczos,crop=${size.width}:${size.height},setsar=1`
  const encoded = await runTool('ffmpeg', [
    '-hide_banner', '-nostdin', '-v', 'error', '-threads', '1', '-protocol_whitelist', 'file,pipe',
    '-i', file, '-map', `0:${video.index}`, '-vf', filter, '-frames:v', '1', '-an', '-c:v', 'png', '-f', 'image2', '-n', out,
  ], { signal, deadline, timeout: ENCODE_MS })
  if (encoded.reason || encoded.code !== 0) return { status: 'failed', detail: `封面裁切未完成：${processCause(encoded, 'ffmpeg')}` }
  const written = await fileStat(out)
  if (written.error) return { status: 'failed', detail: '封面输出文件未生成，请检查输出目录权限' }
  const verifiedProbe = await probeInfo(out, { signal, deadline })
  if (verifiedProbe.error) { await discard(out); return { status: 'failed', detail: `封面输出无法复测：${verifiedProbe.error}` } }
  const output = mainStreams(verifiedProbe.info).video
  const outWidth = output?.width, outHeight = output?.height
  if (outWidth !== size.width || outHeight !== size.height || outWidth * target.rh !== outHeight * target.rw) {
    await discard(out)
    return { status: 'failed', detail: `封面复测不符（实测 ${outWidth ?? '未知'}×${outHeight ?? '未知'}，目标 ${target.rw}:${target.rh}），已删除未通过复测的输出` }
  }
  const after = await fileStat(file)
  if (!unchanged(before, after)) {
    await discard(out)
    return { status: 'failed', detail: '修复期间原文件发生变化，已删除输出；请重新质检后再修复' }
  }
  return {
    status: 'fixed',
    detail: `封面已裁切并缩放到 ${size.width}×${size.height} 像素，原文件未改动`,
    output: { path: out, size: written.stat.size, mtimeMs: written.stat.mtimeMs },
    verified: `复测输出 ${outWidth}×${outHeight} 像素，比例精确 ${target.rw}:${target.rh}（${outWidth * target.rh} = ${outHeight * target.rw}）`,
  }
}

async function repairLoudness(packet, report, assetIndex, { signal, deadline }) {
  const asset = packet.assets[assetIndex]
  if (!asset || typeof asset.path !== 'string' || !asset.path || asset.path.includes('\0')) return { status: 'failed', detail: '素材缺少有效的本地文件路径，需人工重新选择' }
  const file = resolve(asset.path)
  const before = await fileStat(file)
  if (before.error) return { status: 'failed', detail: before.error }
  const probed = await probeInfo(file, { signal, deadline })
  if (probed.error) return { status: 'failed', detail: probed.error }
  const { video, audio } = mainStreams(probed.info)
  if (!video) return { status: 'failed', detail: '未发现有效画面流，无法在保留视频流的前提下修复音量，需人工重新导出' }
  if (!audio) return { status: 'manual', detail: '未发现可用音轨，增益无法修复，需人工补配音或重新混音' }
  const input = await measureVolume(file, `0:${audio.index}`, { signal, deadline })
  if (input.error) return { status: 'failed', detail: `主音轨音量测量未完成：${input.error}` }
  if (input.peak !== undefined && input.peak <= SILENT_PEAK_DB) return { status: 'manual', detail: `主音轨峰值 ${db(input.peak)} dB，接近静音，增益无法修复，需人工补配音或重新混音` }
  if (!(input.mean < LOW_MEAN_DB)) return { status: 'manual', detail: `主音轨实测平均音量 ${db(input.mean)} dB，未低于 ${LOW_MEAN_DB} dB，无需修复` }
  const ext = outputExtension(file)
  const dir = join(dirname(file), REPAIR_DIR)
  const created = await ensureDir(dir)
  if (created.error) return { status: 'failed', detail: created.error }
  const out = await uniquePath(dir, basename(file, extname(file)), ext)
  if (!out) return { status: 'failed', detail: `${REPAIR_DIR}/ 目录中同名文件过多，请人工整理后再修复` }
  const encode = (inputPath, videoSelector, audioSelector, filter, target) => [
    '-hide_banner', '-nostdin', '-v', 'error', '-threads', '2', '-protocol_whitelist', 'file,pipe',
    '-i', inputPath, '-map', videoSelector, '-map', audioSelector,
    '-c:v', 'copy', '-c:a', 'aac', '-b:a', '192k', '-af', filter, '-n', target,
  ]
  let temp
  try {
    temp = await mkdtemp(join(tmpdir(), 'desk-media-repair-'))
    const normalized = join(temp, `loudnorm.${ext}`)
    const first = await runTool('ffmpeg', encode(file, `0:${video.index}`, `0:${audio.index}`, `loudnorm=I=${TARGET_LUFS}:TP=-1.5:LRA=11`, normalized), { signal, deadline, timeout: ENCODE_MS })
    if (first.reason || first.code !== 0) return { status: 'failed', detail: `音量归一未完成：${processCause(first, 'ffmpeg')}` }
    const normalizedVolume = await measureVolume(normalized, '0:a:0', { signal, deadline })
    if (normalizedVolume.error) return { status: 'failed', detail: `归一后音量无法复测：${normalizedVolume.error}` }
    if (Math.abs(normalizedVolume.mean - TARGET_LUFS) <= LOUDNESS_TOLERANCE) {
      try {
        await copyFile(normalized, out, fsConstants.COPYFILE_EXCL)
      } catch (error) {
        if (error?.code === 'EEXIST') return { status: 'failed', detail: `输出文件已存在，未覆盖；请人工整理 ${REPAIR_DIR}/ 目录后重试` }
        return { status: 'failed', detail: `无法写入输出文件，请人工检查 ${REPAIR_DIR}/ 目录权限` }
      }
    } else {
      const gain = Math.max(-24, Math.min(24, TARGET_LUFS - normalizedVolume.mean))
      const corrected = await runTool('ffmpeg', encode(normalized, '0:v:0', '0:a:0', `volume=${gain.toFixed(2)}dB`, out), { signal, deadline, timeout: ENCODE_MS })
      if (corrected.reason || corrected.code !== 0) return { status: 'failed', detail: `音量校正未完成：${processCause(corrected, 'ffmpeg')}` }
    }
    const written = await fileStat(out)
    if (written.error) return { status: 'failed', detail: '音量修复输出文件未生成，请检查输出目录权限' }
    const verifiedProbe = await probeInfo(out, { signal, deadline })
    if (verifiedProbe.error) { await discard(out); return { status: 'failed', detail: `音量输出无法复测：${verifiedProbe.error}` } }
    const outputStreams = mainStreams(verifiedProbe.info)
    if (!outputStreams.video || !outputStreams.audio) { await discard(out); return { status: 'failed', detail: '复测未发现完整的画面流与音轨，已删除输出' } }
    const finalVolume = await measureVolume(out, '0:a:0', { signal, deadline })
    if (finalVolume.error) { await discard(out); return { status: 'failed', detail: `输出音量复测未完成：${finalVolume.error}` } }
    if (!(Math.abs(finalVolume.mean - TARGET_LUFS) <= LOUDNESS_TOLERANCE)) {
      await discard(out)
      return { status: 'failed', detail: `复测平均音量 ${db(finalVolume.mean)} dB，未落在目标 ${TARGET_LUFS} dB ±${LOUDNESS_TOLERANCE} dB 内，已删除输出` }
    }
    const inputDuration = streamDuration(video, probed.info)
    const outputDuration = streamDuration(outputStreams.video, verifiedProbe.info)
    if (!Number.isFinite(inputDuration) || !Number.isFinite(outputDuration) || Math.abs(outputDuration - inputDuration) > 0.1) {
      await discard(out)
      return { status: 'failed', detail: `复测视频流时长 ${seconds(outputDuration)} 秒与原片 ${seconds(inputDuration)} 秒不一致，已删除输出` }
    }
    const after = await fileStat(file)
    if (!unchanged(before, after)) {
      await discard(out)
      return { status: 'failed', detail: '修复期间原文件发生变化，已删除输出；请重新质检后再修复' }
    }
    return {
      status: 'fixed',
      detail: `主音轨平均音量由 ${db(input.mean)} dB 提升到 ${db(finalVolume.mean)} dB（目标 ${TARGET_LUFS} LUFS），视频流复制、只重编码音频，原文件未改动`,
      output: { path: out, size: written.stat.size, mtimeMs: written.stat.mtimeMs },
      verified: `复测平均音量 ${db(finalVolume.mean)} dB（目标 ${TARGET_LUFS}±${LOUDNESS_TOLERANCE} dB），视频流时长 ${seconds(outputDuration)} 秒与原片一致`,
    }
  } finally {
    if (temp) { try { await rm(temp, { recursive: true, force: true }) } catch { /* Temp cleanup is best effort. */ } }
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

const repairReport = (summary, items) => ({ type: 'media-repair', version: 1, summary, items })

/** Run the deterministic repairs, returning only verified results. */
export async function runRepairs(packet, report, { signal } = {}) {
  try {
    const invalid = invalidReason(packet, report)
    if (invalid) return repairReport(`修复输入无效：${invalid}`, [])
    const plan = repairPlan(packet, report)
    const items = []
    const globalDeadline = Date.now() + RUN_MS
    let attempts = 0
    for (const planned of plan.items) {
      const base = { assetIndex: planned.assetIndex, kind: planned.kind }
      if (planned.kind === 'manual') {
        items.push({ ...base, status: 'manual', detail: clip(planned.reason, MAX_DETAIL) || '需人工处理' })
        continue
      }
      if (signal?.aborted) { items.push({ ...base, status: 'failed', detail: '修复已取消，未执行该素材；原文件未改动' }); continue }
      if (attempts >= MAX_ASSETS) { items.push({ ...base, status: 'failed', detail: `单轮最多修复 ${MAX_ASSETS} 个素材，请分批处理` }); continue }
      if (Date.now() >= globalDeadline) { items.push({ ...base, status: 'failed', detail: `本轮修复已达到 ${RUN_MS / 1000} 秒整体上限，未执行该素材` }); continue }
      attempts++
      const deadline = Math.min(Date.now() + ASSET_MS, globalDeadline)
      let result
      try {
        result = planned.kind === 'cover-ratio'
          ? await repairCover(packet, report, planned.assetIndex, { signal, deadline })
          : await repairLoudness(packet, report, planned.assetIndex, { signal, deadline })
      } catch {
        result = { status: 'failed', detail: '修复过程出错，原文件未改动；请人工处理该素材' }
      }
      items.push({ ...base, ...result })
    }
    const count = status => items.filter(item => item.status === status).length
    return repairReport(`已修复 ${count('fixed')} 项，需人工 ${count('manual')} 项，失败 ${count('failed')} 项`, items)
  } catch {
    return repairReport('修复输入无效：无法读取素材包或质检报告', [])
  }
}
