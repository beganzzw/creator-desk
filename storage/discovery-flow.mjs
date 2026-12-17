import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { closeSync, lstatSync, openSync, readSync } from 'node:fs'
import { relative, resolve } from 'node:path'

// Audited implementations only. A changed Python program needs a new review
// before its declared inputs can be treated as sufficient. Never execute it.
const run = promisify(execFile)
const standard = new Set([
  '7dfe296892c72ec78cc4cc0ac275691c9a77e2def0c67482a3cbb606cdb9cbc2',
  'b77af0ca653adcfbcb702cfdd7a4a05a988762dbc59fd5ff6fb9f6e95f5ab5a5',
])
const repaired = '136a8fabec881388eb2cbd6c77e7f4d121d0ef4f624cdff7c23011756e61e1b7'
const retouch = 'e649ca0a1657cac1efa03fcf2eed6646e748ae19c6589cb91e10764dabab6fb7'
const check = (condition, message) => { if (!condition) throw new Error(message) }

async function probe(path, kind) {
  try {
    const { stdout, stderr } = await run('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-select_streams', kind + ':0',
      '-count_packets', '-show_entries', 'stream=duration,nb_frames,nb_read_packets,avg_frame_rate', '-of', 'json', path],
    { encoding: 'utf8', windowsHide: true, timeout: 15000 })
    const stream = JSON.parse(stdout).streams[0]
    if (!stderr && Number(stream.duration) > 0 && Number(stream.nb_read_packets) > 0) return stream
  } catch { /* report the offending file below */ }
  throw new Error(`ffprobe 无法读取 ${path}`)
}

export async function verifyFlow({ root, row, versions, asset, files, bindings }) {
  const base = row.relativePath + '/', gen = base + 'assets/flow-generated/'
  const buffer = Buffer.allocUnsafe(1024 * 1024)
  function read(name, json = false) {
    const stat = files.get(name)
    check(stat?.size > 0n, `文件缺失或为空 ${name}`)
    if (bindings.has(name) && !json) return bindings.get(name).hash
    const hash = createHash('sha256'), chunks = []
    const path = resolve(root, name)
    const fd = openSync(path, 'r')
    try {
      let count
      while ((count = readSync(fd, buffer))) {
        hash.update(buffer.subarray(0, count))
        if (json) chunks.push(Buffer.from(buffer.subarray(0, count)))
      }
    } finally { closeSync(fd) }
    const after = lstatSync(path, { bigint: true })
    check(['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].every(k => stat[k] === after[k]), `校验期间文件变化 ${name}`)
    const record = { hash: hash.digest('hex'), id: `${stat.dev}:${stat.ino}`, size: Number(stat.size) }
    bindings.set(name, record)
    if (!json) return record.hash
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
    catch { throw new Error(`JSON 损坏 ${name}`) }
  }
  if (row.cacheKind === 'webpack') {
    check(versions.length === 1 && versions[0]?.series === '调查视频', '调查视频工程归属不明确')
    const renderer = base + 'work/production/renderer/'
    const pkg = read(renderer+'package.json', true)
    check(pkg.dependencies?.['@remotion/bundler'] === '4.0.508' && read(renderer+'node_modules/@remotion/bundler/package.json',true).version === '4.0.508', '未适配此编译缓存版本')
    for (const file of ['index.jsx','render.mjs','package-lock.json','timeline.json']) read(renderer+file)
    const work = versions[0]
    const video = asset(work.video)
    check(video, '未登记调查视频成片')
    const name = relative(root,resolve(root,video)).replaceAll('\\','/')
    check(name.startsWith(base+'outputs/') && name.endsWith('.mp4'), '成片未独立交付或工程归属冲突')
    read(name)
    await probe(resolve(root,name),'v')
    for (const path of files.keys()) if (path.startsWith(base+'outputs/') && files.get(path).size) read(path)
    return
  }
  const plan = read(gen + 'flow-edit.json', true)
  const { totalFrames, timelineFps, sourceFps, sources, cuts } = plan
  check(Number.isSafeInteger(totalFrames) && totalFrames > 0 && timelineFps === 30 && sourceFps === 24 &&
    (plan.duration == null || Math.abs(plan.duration * timelineFps - totalFrames) < 0.01), '剪辑表时长、帧率或帧数无效')
  row.totalFrames = totalFrames
  const script = read(base + 'prepare_flow_edit.py')
  check(standard.has(script) || script === repaired, '无法确认 prepare_flow_edit.py 重建方法')
  if (script === repaired) {
    check(read(base + 'retouch.py') === retouch, 'retouch.py 未通过校验')
    const marks = read(base + 'work/marks.json', true)
    check(['4', '5', '6', '10', '11'].every(key => Array.isArray(marks[key]) && marks[key].length &&
      marks[key].every(p => Array.isArray(p) && p.length === 3 && p.every(Number.isInteger) && p[2] > 0)), 'work/marks.json 无效')
  }
  const timings = read(base + 'work/timings.json', true)
  check(timings?.beats?.length && timings.duration > 0, 'work/timings.json 无效')
  read(base + 'work/mix.wav')
  const probes = [async () => {
    const stream = await probe(resolve(root, base + 'work/mix.wav'), 'a')
    check(Math.abs(stream.duration * timelineFps - totalFrames) <= 1, 'mix.wav 时长不一致')
  }]
  check(sources && !Array.isArray(sources) && Object.keys(sources).length && Array.isArray(cuts), '剪辑表 sources 或 cuts 缺失')
  const lengths = new Map()
  for (const [clip, sha] of Object.entries(sources)) {
    check(/^[^./\\:][^/\\:]*\.mp4$/i.test(clip), `源片路径无效 ${clip}`)
    check(read(gen + clip) === sha, `源片 SHA-256 不符 ${clip}`)
    probes.push(async () => {
      const stream = await probe(resolve(root, gen + clip), 'v')
      check(Number(stream.nb_frames) === Number(stream.nb_read_packets) && stream.avg_frame_rate === `${sourceFps}/1`, `源片帧数或帧率不符 ${clip}`)
      lengths.set(clip, Number(stream.nb_frames))
    })
  }
  for (const name of files.keys()) {
    if (name.startsWith(base) && /\.(?:py|js|html|json)$/i.test(name)) read(name)
  }
  check(versions.length === 2, '国内或海外交付版本缺失或多解')
  const checked = new Set()
  function movie(name) {
    const hash = read(name)
    probes.push(async () => {
      const stream = await probe(resolve(root, name), 'v')
      check(Number(stream.nb_frames) === totalFrames && Number(stream.nb_read_packets) === totalFrames &&
        Math.abs(stream.duration * timelineFps - totalFrames) < 0.5 && stream.avg_frame_rate === `${timelineFps}/1`, `成片时长或帧数不一致 ${name}`)
    })
    return hash
  }
  for (const [index, work] of versions.entries()) {
    const folder = row.versions[index].relativePath + '/'
    const overseas = /[（(](?:YouTube(?: Shorts|字幕)?|海外)版[）)]$/i.test(work.title)
    check(overseas || /[（(]国内(?:多平台)?版[）)]$/.test(work.title), `无法确认版本 ${work.title}`)
    check(!checked.has(overseas) && folder.startsWith(row.series + '/交付/'), '国内与海外版本映射冲突')
    checked.add(overseas)
    const final = base + (overseas ? `YouTube交付/${row.title}-YouTube上传版.mp4` : `${row.title}-国内双语字幕版.mp4`)
    function material(value, field) {
      const target = asset(value)
      check(target, `登记素材无法解析 ${field}`)
      const name = relative(root, resolve(root, target)).replaceAll('\\', '/')
      check(name.startsWith(folder), `交付素材不独立 ${name}`)
      read(name)
      bindings.set(`asset:${work.id}:${field}:${value.href ?? value}`, name)
      return name
    }
    const video = material(work.video, '视频')
    check(files.get(video).nlink === 1n, `交付视频不独立 ${video}`)
    check(movie(final) === movie(video), `成片与交付视频 SHA-256 不一致 ${video}`)
    function registered(record) {
      for (const field of ['cover', 'covers', 'copy', 'copyFile', 'subtitle', 'subtitles', 'captions', 'images', 'video']) {
        for (const value of [record?.[field] ?? []].flat()) {
          if (!value) continue
          const name = material(value, field)
          if (field === 'video' && name !== video) check(movie(name) === read(video), `版本视频不一致 ${name}`)
        }
      }
    }
    registered(work)
    for (const channel of Object.values(work.channels)) {
      registered(channel)
      check(channel.copyFile || work.copy, `平台文案缺失 ${work.title}`)
    }
    for (const edition of Object.values(work.editions ?? {})) {
      registered(edition)
      registered(edition.paths)
    }
    for (const name of files.keys()) if (name.startsWith(folder)) read(name)
  }
  // Limit concurrent decoders and drain the batch before advancing to another project.
  for (let i = 0; i < probes.length; i += 5) {
    const results = await Promise.allSettled(probes.slice(i, i + 5).map(runProbe => runProbe()))
    const failed = results.find(result => result.status === 'rejected')
    if (failed) throw failed.reason
  }
  let end = 0
  for (const cut of cuts) {
    check(cut.start === end && Number.isSafeInteger(cut.end) && cut.end > end && lengths.has(cut.clip) &&
      Array.isArray(cut.sourceFrames) && cut.sourceFrames.length === 2 &&
      cut.sourceFrames.every(frame => Number.isInteger(frame) && frame >= 0 && frame < lengths.get(cut.clip)), `剪辑区间无效 ${cut.clip}`)
    end = cut.end
  }
  check(end === totalFrames, '剪辑区间与总帧数不符')
  for (const [name, before] of files) {
    if (!bindings.has(name)) continue
    const after = lstatSync(resolve(root, name), { bigint: true })
    check(before.dev === after.dev && before.ino === after.ino && before.ctimeNs === after.ctimeNs &&
      before.mtimeNs === after.mtimeNs && before.size === after.size, `校验期间文件变化 ${name}`)
  }
}
