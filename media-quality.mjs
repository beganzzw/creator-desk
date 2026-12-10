import { spawn } from 'node:child_process'
import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { StringDecoder } from 'node:string_decoder'

const MAX_VIDEOS = 4
const MAX_COVERS = 12
const MAX_DURATION = 30 * 60
const RUN_MS = 80_000
const PROBE_MS = 12_000
const DECODE_MS = 60_000
const OUTPUT_BYTES = 1024 * 1024
const MAX_SILENCES = 20

const number = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : undefined
const seconds = value => `${value.toFixed(3).replace(/\.?0+$/, '')} 秒`
const toolPath = name => process.env[`CREATOR_DESK_${name.toUpperCase()}`] || name

// Keep only recognized causes, never paths, metadata, or arbitrary stderr text.
function diagnostic(line) {
  if (/moov atom not found/i.test(line)) return 'MP4 缺少 moov 索引，文件可能被截断；请重新导出成片'
  if (/permission denied|access is denied/i.test(line)) return '工具无权读取文件；请检查文件权限和占用情况'
  if (/no such file or directory|error opening input file/i.test(line)) return '工具无法打开输入文件；请检查文件是否仍然存在且可读'
  if (/no such filter|filter not found|unrecognized option|option not found|decoder .*not found|unknown decoder/i.test(line)) return '工具缺少所需的解码器、滤镜或参数支持；请安装完整版本的 ffmpeg/ffprobe'
  if (/protocol .*not on whitelist/i.test(line)) return '输入需要外部协议；请改用独立的本地媒体文件'
  if (/invalid data found|invalid input|could not find codec parameters/i.test(line)) return '输入媒体数据无效或编解码参数损坏；请重新导出或替换文件'
}

function mediaError(line) {
  if (/\b0 decoding errors?\b/i.test(line)) return false
  return /\[(?:error|fatal|panic)\]|\b(?:error while decoding|error submitting|error decoding|corrupt(?:ed|ion)?|invalid (?:data|nal|packet)|decode_slice_header error|missing reference picture|concealing \d+|failed to decode|header damaged)\b/i.test(line)
}

function explicitTime(line, startTime) {
  // Progress timestamps and macroblock/packet numbers do not locate an error.
  const match = /\b(?:at time|pts_time)[:= ]+(-?\d+(?::\d{2}:\d{2})?(?:\.\d+)?)/i.exec(line)
  if (!match) return undefined
  const parts = match[1].split(':').map(Number)
  const time = parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0]
  const relative = /pts_time/i.test(match[0]) ? time - (startTime ?? NaN) : time
  return Number.isFinite(relative) && relative >= 0 ? relative : undefined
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
      // Do not retain or match an arbitrarily long, unterminated log line.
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
    case 'cancelled': return '检测已取消；本次进程已终止，可重新运行检测'
    case 'budget': return '本轮检测已达到 80 秒时间上限；请减少本轮素材后重试'
    case 'timeout': return `${name} 超时并已终止；请检查文件或使用较短的片段后重试`
    case 'output': return `${name} 输出超过安全上限，进程已终止；请检查文件是否损坏或工具是否正常`
    case 'spawn': {
      const cause = result.spawnCode === 'ENOENT' ? '未找到可执行文件' : result.spawnCode === 'EACCES' || result.spawnCode === 'EPERM' ? '可执行文件权限被拒绝' : '无法启动可执行文件'
      return `${name} ${cause}；请安装工具到 PATH 或配置 ${setting} 为可直接执行的程序路径`
    }
    default: return `${name} 退出码 ${Number.isInteger(result.code) ? result.code : '未知'}；${result.causes[0] || '工具未正常完成，请用完整版本的工具检查所选文件'}`
  }
}

function sameFile(a, b) {
  return ['size', 'mtimeMs', 'ctimeMs', 'ino', 'dev'].every(key => a[key] === b[key])
}

function expectedRatio(asset, packet) {
  const selected = `${asset.role} ${asset.title || ''}`.toLowerCase()
  const ratios = [...selected.matchAll(/(?<!\d)(16|9|4|3|1)\s*[:：x×_/]\s*(16|9|4|3|1)(?!\d)/g)]
    .map(match => `${match[1]}:${match[2]}`).filter(ratio => ['16:9', '9:16', '3:4', '4:3', '1:1'].includes(ratio))
  const declared = [...new Set(ratios)]
  if (declared.length) return declared.length === 1 ? declared[0] : undefined
  const platform = String(packet.platform?.id || '').toLowerCase()
  const portrait = /竖版|竖屏|portrait|vertical/.test(selected)
  const landscape = /横版|横屏|landscape/.test(selected)
  if (portrait && landscape) return undefined
  if (platform === 'youtube' || platform === 'youtube-shorts' || platform === 'shorts') {
    const context = `${selected} ${packet.work?.title || ''} ${packet.platform?.name || ''}`
    if (landscape) return '16:9'
    if (platform === 'youtube-shorts' || platform === 'shorts' || /\bshorts\b|油管短视频/i.test(context) || portrait) return '9:16'
    return undefined
  }
  if (platform === 'channels' || platform === 'douyin') {
    if (/分享/.test(selected) || landscape) return '4:3'
    if (/主页/.test(selected) || portrait) return '3:4'
    return undefined
  }
  return { xhs: '3:4', bilibili: '16:9', zhihu: '16:9', wechat: '16:9' }[platform]
}

/** Read-only inspection of the selected packet. All outcomes use report v1. */
export async function inspectQuality(packet, { signal } = {}) {
  const report = { type: 'media-quality', version: 1, summary: '', checks: [], issues: [] }
  const deadline = Date.now() + RUN_MS
  const check = (id, label, status, detail, assetIndex) => report.checks.push({ id, label, status, detail, ...(assetIndex === undefined ? {} : { assetIndex }) })
  const issue = (id, message, severity, assetIndex, time) => report.issues.push({ id, message, severity, ...(assetIndex === undefined ? {} : { assetIndex }), ...(Number.isFinite(time) && time >= 0 ? { time } : {}) })
  const complete = () => {
    check('visual-review', '画面视觉质量', 'unverified', '需要查看实际成片，核对黑屏、闪帧、模糊和构图；解码成功不能验证视觉质量')
    check('content-review', '内容与文案', 'unverified', '需要人工核对叙事、事实、公开文案和平台声明，本引擎未验证内容')
    check('caption-cropping', '字幕与裁切', 'unverified', '需要在目标平台预览中核对字幕、封面文字和安全区，尺寸与比例不能验证裁切')
    const counts = status => report.checks.filter(item => item.status === status).length
    report.summary = `检测结果：${counts('passed')} 项通过，${counts('failed')} 项失败，${counts('unverified')} 项未验证；视觉、内容和字幕裁切仍需人工核对`
    return report
  }
  if (!packet || packet.version !== 1 || !packet.work || !Array.isArray(packet.assets)) {
    check('packet', '检测输入', 'failed', '需要 version: 1、work 和 assets 数组；请重新准备检测素材')
    issue('packet-invalid', '检测输入格式无效，请重新准备素材包', 'error')
    return complete()
  }
  if (packet.assets.length > 64) {
    check('packet', '检测输入', 'unverified', '单轮最多接收 64 个素材，请缩小选择范围后重试')
    issue('packet-limit', '素材数量超过 64 个，本轮未启动媒体工具', 'warning')
    return complete()
  }
  let videos = 0, covers = 0, stopped
  const finalizers = []
  for (const [assetIndex, asset] of packet.assets.entries()) {
    const prefix = `asset-${assetIndex}`
    const add = (suffix, label, status, detail) => check(`${prefix}-${suffix}`, label, status, detail, assetIndex)
    const problem = (suffix, message, severity = 'error', time) => issue(`${prefix}-${suffix}`, message, severity, assetIndex, time)
    const role = asset?.role
    const isVideo = role === 'video'
    const isCover = typeof role === 'string' && /^cover(?:$|[-_:])/.test(role)
    if (isVideo) videos++
    if (isCover) covers++
    if (signal?.aborted || Date.now() >= deadline) {
      stopped = signal?.aborted ? 'cancelled' : 'budget'
      add('inspection', '素材检测', 'unverified', stopped === 'cancelled' ? '检测已取消，未完成该素材检测' : '本轮时间预算已用完，未完成该素材检测')
      continue
    }
    if ((isVideo && videos > MAX_VIDEOS) || (isCover && covers > MAX_COVERS)) {
      add('limit', '素材数量限制', 'unverified', `单轮最多检测 ${MAX_VIDEOS} 个视频、${MAX_COVERS} 张封面；请单独检测其余素材`)
      problem('limit', '素材超过本轮数量上限，尚未检测', 'warning')
      continue
    }
    if (!asset || typeof asset.path !== 'string' || !asset.path || asset.path.includes('\0')) {
      add('file', '素材文件', 'failed', '缺少有效的本地文件路径；请重新选择素材')
      problem('file', '素材路径无效，请重新选择文件')
      continue
    }
    const fingerprint = asset.fingerprint
    if (fingerprint !== undefined && (!fingerprint || !Number.isFinite(fingerprint.size) || fingerprint.size < 0 || !Number.isFinite(fingerprint.mtimeMs))) {
      add('file', '素材文件', 'failed', '文件指纹必须包含有效的 size 和 mtimeMs；请重新准备素材包')
      problem('fingerprint', '文件指纹无效，请重新准备素材包')
      continue
    }
    const file = resolve(asset.path)
    let baseline
    try {
      baseline = await stat(file)
      if (!baseline.isFile()) throw Object.assign(new Error(), { code: 'NOT_FILE' })
    } catch (error) {
      const detail = error.code === 'ENOENT' ? '文件不存在，请重新选择素材' : error.code === 'NOT_FILE' ? '所选路径不是普通文件，请选择媒体文件' : error.code === 'EACCES' || error.code === 'EPERM' ? '无权读取文件，请检查权限' : '无法读取文件状态，请检查文件是否可访问'
      add('file', '素材文件', 'failed', detail)
      problem('file', detail)
      continue
    }
    if (fingerprint && (baseline.size !== fingerprint.size || baseline.mtimeMs !== fingerprint.mtimeMs)) {
      add('file', '素材文件', 'failed', '文件大小或修改时间与素材包指纹不一致；请刷新素材包后重新检测')
      problem('changed', '素材已发生变化，请刷新素材包后重新检测')
      continue
    }
    add('file', '素材文件', 'passed', '文件存在，已记录本次检测的文件状态')
    const fileCheck = report.checks.at(-1)
    let invalidated = false
    const unchanged = async () => {
      if (invalidated) return false
      let current
      try { current = await stat(file) } catch { /* A removed file also invalidates the inspection. */ }
      if (current?.isFile() && sameFile(baseline, current)) return true
      invalidated = true
      for (const item of report.checks) {
        if (item.assetIndex === assetIndex && item !== fileCheck) {
          item.status = 'unverified'
          item.detail = '检测期间文件发生变化，本次测量结果失效；请刷新素材包后重试'
        }
      }
      report.issues = report.issues.filter(item => item.assetIndex !== assetIndex)
      fileCheck.status = 'failed'
      fileCheck.detail = '检测期间文件被修改、替换或移除；请刷新素材包后重新检测'
      problem('changed', fileCheck.detail)
      return false
    }
    finalizers.push(unchanged)
    if (!isVideo && !isCover) {
      add('scope', '素材内容', 'unverified', '该素材不是视频或封面；本引擎只检查文件状态，不验证其内容')
      await unchanged()
      continue
    }
    const probe = await runTool('ffprobe', [
      '-v', 'error', '-protocol_whitelist', 'file,pipe', '-show_entries',
      'format=format_name,duration,start_time:stream=index,codec_type,codec_name,width,height,duration,start_time,sample_aspect_ratio:stream_disposition=attached_pic,default:stream_side_data=rotation',
      '-of', 'json', '-i', file,
    ], { signal, deadline, timeout: PROBE_MS })
    if (!await unchanged()) continue
    if (probe.reason || probe.code !== 0) {
      const detail = processCause(probe, 'ffprobe')
      const status = probe.reason ? 'unverified' : 'failed'
      add('probe', '容器与媒体信息', status, detail)
      problem('probe', detail, status === 'failed' ? 'error' : 'warning')
      if (isVideo) {
        add('decode', '完整解码', 'unverified', '媒体信息尚未确认，未执行完整解码')
        add('audio-volume', '主音轨实际音量', 'unverified', '未完成音量测量，不能由音轨存在推断有声')
      }
      continue
    }
    let info
    try { info = JSON.parse(probe.stdout) } catch { /* Handled as an unusable tool response. */ }
    if (!info || !Array.isArray(info.streams) || info.streams.length > 64) {
      add('probe', '容器与媒体信息', 'unverified', 'ffprobe 未返回可用的 JSON 流信息；请检查工具版本和配置')
      problem('probe-json', '无法解析 ffprobe 的媒体信息，请检查工具配置', 'warning')
      continue
    }
    const validStream = stream => stream && Number.isInteger(stream.index) && stream.index >= 0
    const videoStreams = info.streams.filter(stream => validStream(stream) && stream.codec_type === 'video' && !stream.disposition?.attached_pic)
    const video = videoStreams.find(stream => stream.disposition?.default) || videoStreams[0]
    const audioStreams = info.streams.filter(stream => validStream(stream) && stream.codec_type === 'audio')
    const audio = audioStreams.find(stream => stream.disposition?.default) || audioStreams[0]
    if (!video || typeof video.codec_name !== 'string' || !video.codec_name || video.codec_name === 'unknown' || !Number.isInteger(video.width) || !Number.isInteger(video.height) || !(video.width > 0 && video.height > 0) || typeof info.format?.format_name !== 'string' || !info.format.format_name) {
      add('probe', isCover ? '封面有效性' : '容器与视频有效性', 'failed', '未发现具有有效编解码器和尺寸的画面流；请替换文件或重新导出')
      problem('video-missing', '未发现有效画面流，请替换文件或重新导出')
      continue
    }
    add('probe', isCover ? '封面媒体信息' : '容器与视频有效性', 'passed', `${info.format.format_name.replace(/[^a-zA-Z0-9_,]/g, '').slice(0, 80)}；${video.codec_name.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 40)}；${video.width}×${video.height}`)
    if (isCover) {
      const rotation = number(video.side_data_list?.find(data => data.rotation !== undefined)?.rotation) ?? 0
      const rotated = Math.abs(rotation % 180) === 90
      const width = rotated ? video.height : video.width, height = rotated ? video.width : video.height
      add('dimensions', '封面尺寸', 'passed', `实测 ${width}×${height} 像素${rotated ? '（按旋转信息显示）' : ''}`)
      const ratio = expectedRatio(asset, packet)
      if (!ratio || (video.sample_aspect_ratio && !['1:1', 'N/A', '0:1'].includes(video.sample_aspect_ratio)) || rotation % 90 !== 0) {
        add('ratio', '封面比例', 'unverified', `实测 ${width}×${height}；未能从所选用途明确目标显示比例，需要在平台预览中确认`)
      } else {
        const [w, h] = ratio.split(':').map(Number)
        const matches = Math.abs(width / height / (w / h) - 1) <= 0.02
        const detail = `实测 ${width}×${height}，目标 ${ratio}（比例误差容限 2%）；裁切和文字安全区需另行核对`
        add('ratio', '封面比例', matches ? 'passed' : 'failed', detail)
        if (!matches) problem('ratio', detail)
      }
      await unchanged()
      continue
    }
    const durations = [info.format.duration, ...videoStreams.map(stream => stream.duration), ...audioStreams.map(stream => stream.duration)].map(number).filter(value => value > 0)
    const duration = durations.length ? Math.max(...durations) : undefined
    const withinLimit = duration !== undefined && duration <= MAX_DURATION
    add('duration', '媒体时长', withinLimit ? 'passed' : 'unverified', duration === undefined ? '无法确认有效时长，未执行完整解码；请重新导出或检查媒体索引' : `实测 ${seconds(duration)}${withinLimit ? '' : '，超过单片 30 分钟检测上限；请分段检测'}`)
    add('audio-track', '音轨存在', audio ? 'passed' : 'failed', audio ? `发现 ${audioStreams.length} 条音轨，检测主音轨 #${audio.index}` : '视频没有音轨；请检查是否遗漏配音或混音后重新导出')
    if (!audio) problem('audio-missing', '视频没有音轨，请检查配音或混音后重新导出')
    if (videoStreams.length > 1 || audioStreams.length > 1) {
      add('other-streams', '其他媒体流', 'unverified', '完整解码仅检查默认或第一条主画面、主音轨；其他媒体流需要单独核对')
    }
    if (!withinLimit) {
      add('decode', '完整解码', 'unverified', '时长未知或超过 30 分钟上限，未执行完整解码')
      add('audio-volume', '主音轨实际音量', 'unverified', '未执行完整解码，实际音量尚未测量')
      problem('duration-limit', '时长未知或超过检测上限，请修复媒体信息或分段检测', 'warning')
      continue
    }
    let samples, peak, mean, pendingSilence, errorCount = 0, errorTime
    const silences = []
    const formatStart = number(info.format.start_time)
    const audioStart = number(audio?.start_time)
    const audioOffset = audioStart !== undefined && formatStart !== undefined && audioStart - formatStart >= -0.01 ? Math.max(0, audioStart - formatStart) : undefined
    const args = ['-hide_banner', '-nostdin', '-nostats', '-v', 'repeat+level+info', '-threads', '2', '-filter_threads', '1', '-copyts', '-start_at_zero', '-protocol_whitelist', 'file,pipe', '-i', file, '-map', `0:${video.index}`]
    if (audio) args.push('-map', `0:${audio.index}`, '-af', 'asetpts=PTS-STARTPTS,volumedetect,silencedetect=n=-50dB:d=2')
    args.push('-threads', '2', '-progress', 'pipe:1', '-f', 'null', '-')
    const decoded = await runTool('ffmpeg', args, {
      signal, deadline, timeout: DECODE_MS,
      onLine(line) {
        if (mediaError(line)) {
          errorCount++
          errorTime ??= explicitTime(line, formatStart)
        }
        // Only accept measurements actually emitted by the selected filters.
        if (/\[Parsed_volumedetect_\d+\s+@/.test(line)) {
          const count = /\bn_samples:\s*(\d+)/.exec(line)
          const max = /\bmax_volume:\s*(-?inf|-?\d+(?:\.\d+)?)\s*dB/.exec(line)
          const average = /\bmean_volume:\s*(-?inf|-?\d+(?:\.\d+)?)\s*dB/.exec(line)
          if (count) samples = Number(count[1])
          if (max) peak = max[1] === '-inf' ? -Infinity : number(max[1])
          if (average) mean = average[1] === '-inf' ? -Infinity : number(average[1])
        }
        if (/\[silencedetect\s+@|\[Parsed_silencedetect_\d+\s+@/.test(line)) {
          const start = /\bsilence_start:\s*(-?\d+(?:\.\d+)?)/.exec(line)
          const end = /\bsilence_end:\s*(-?\d+(?:\.\d+)?)/.exec(line)
          if (start) pendingSilence = Number(start[1])
          if (end && pendingSilence !== undefined) {
            if (pendingSilence >= -0.01 && Number(end[1]) - pendingSilence >= 1.99 && silences.length < MAX_SILENCES) silences.push({ start: Math.max(0, pendingSilence), end: Number(end[1]) })
            pendingSilence = undefined
          }
        }
      },
    })
    if (!await unchanged()) continue
    const frames = [...decoded.stdout.matchAll(/^frame=(\d+)\r?$/gm)].map(match => Number(match[1]))
    const finished = !decoded.reason && decoded.code === 0 && /^progress=end\r?$/m.test(decoded.stdout) && frames.some(count => count > 0)
    const decodeFailed = errorCount > 0 || (!decoded.reason && decoded.code !== 0)
    const decodeDetail = decodeFailed ? `${errorCount ? `发现 ${errorCount} 条解码损坏记录；` : ''}${decoded.code === 0 && !decoded.reason ? '工具虽正常退出，解码仍存在错误；请重新导出或替换成片' : processCause(decoded, 'ffmpeg')}` : finished ? '已完整解码主画面与主音轨，未发现解码错误' : decoded.reason ? processCause(decoded, 'ffmpeg') : '工具未给出完整解码结束标志或有效视频帧，不能确认完整解码；请检查工具和媒体文件'
    add('decode', '完整解码', decodeFailed ? 'failed' : finished ? 'passed' : 'unverified', decodeDetail)
    if (!finished || decodeFailed) problem('decode', decodeDetail, decodeFailed ? 'error' : 'warning', errorTime)
    if (!audio || !finished || decodeFailed || !(samples > 0) || peak === undefined || mean === undefined) {
      add('audio-volume', '主音轨实际音量', 'unverified', !audio ? '没有音轨，无法测量音量' : '完整解码或音量采样未完成，不能确认整片音量；请检查工具是否支持 volumedetect')
      add('silence', '主音轨静音区间', 'unverified', '未取得完整的音轨检测结果，无法确认静音区间')
      if (audio && finished && !decodeFailed) problem('volume-unavailable', '未取得 volumedetect 实际采样结果，请检查 ffmpeg 滤镜支持', 'warning')
      continue
    }
    const silent = peak <= -60
    const volumeDetail = `主音轨峰值 ${peak} dB，平均 ${mean} dB，实测 ${samples} 个采样${silent ? '；整条音轨峰值不高于 -60 dB，判为静音或接近静音' : ''}`
    add('audio-volume', '主音轨实际音量', silent ? 'failed' : 'passed', volumeDetail)
    if (silent) problem('audio-silent', volumeDetail + '；请检查配音、混音与导出音量', 'error', audioOffset)
    add('silence', '主音轨静音区间', silences.length ? 'unverified' : 'passed', silences.length ? `检测到 ${silences.length}${silences.length === MAX_SILENCES ? ' 个或更多' : ' 个'}低于 -50 dB 且持续至少 2 秒的区间；需要核对是否为有意留白` : 'silencedetect 未发现低于 -50 dB 且持续至少 2 秒的区间；较短静音未在此项范围内')
    if (!silent) for (const [index, interval] of silences.entries()) {
      const time = audioOffset === undefined ? undefined : audioOffset + interval.start
      const location = time === undefined ? `相对主音轨起点 ${seconds(interval.start)}` : `媒体 ${seconds(time)}`
      problem(`silence-${index}`, `${location}开始有 ${seconds(interval.end - interval.start)}的静音或低音量；请核对是否为有意留白`, 'warning', time)
    }
  }
  // A later asset may take time to decode while an earlier file is replaced.
  for (const verify of finalizers) await verify()
  if (signal?.aborted || stopped || Date.now() >= deadline) {
    const cancelled = signal?.aborted || stopped === 'cancelled'
    check('run', '检测完成状态', 'unverified', cancelled ? '检测已取消，部分项目可能尚未完成' : '本轮 80 秒时间预算已用完，部分项目可能尚未完成')
    issue('run-incomplete', cancelled ? '检测已取消，请重新运行以取得完整结果' : '检测达到时间上限，请减少素材后重试', 'warning')
  }
  if (!videos && !covers) {
    check('media-selection', '媒体选择', 'unverified', '未选择视频或封面，无法执行媒体质量检测')
    issue('media-selection', '请选择需要检测的视频或封面', 'warning')
  }
  return complete()
}
