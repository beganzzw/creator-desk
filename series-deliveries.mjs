import { readdirSync } from 'node:fs'
import { basename, dirname, join, relative, resolve } from 'node:path'

// Scan only the immediate contents of known delivery locations.
const excluded = /旧版|历史|备份|草稿|初稿|失败|素材|参考|对标研究|样片|预览|测试|试剪|待确认|未采用|候选|备选|底片|废弃|作废|archive|backup|draft|test/i
function files(root, dir) {
  try {
    return readdirSync(resolve(root, dir), { withFileTypes: true })
      .filter(entry => entry.isFile() && !excluded.test(entry.name)).map(entry => entry.name).sort()
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error.code)) return []
    throw error
  }
}

function only(names) {
  return names.length === 1 ? names[0] : undefined
}

function coversFor({ root, link }, dir, stem) {
  const folder = join(dir, '封面')
  const images = files(root, folder).filter(name => /\.(?:jpg|jpeg|png)$/i.test(name))
  function pick(ratio, label) {
    const matching = images.filter(name => name.includes(ratio))
    const keyed = matching.filter(name => {
      const prefix = name.split(/_(?:横封面|竖封面|[34]x[34])/)[0]
      return stem.startsWith(prefix)
    }).sort((a, b) => b.length - a.length)
    const name = keyed[0] ?? only(matching)
    return name ? link(join(folder, name), label) : null
  }
  return { cover: pick('4x3', '横版封面 4:3'), covers: [pick('3x4', '竖版封面 3:4')].filter(Boolean) }
}

function vlogReceipts(ctx, dir, claimedSlots, { day, vlogId, account }) {
  const { root, json, read, link, parseColumn, normalizeStatus } = ctx
  const folder = join(dir, '发布')
  const result = join(folder, '发布结果.json')
  const data = json(result)
  const receipts = new Map()
  for (const item of Array.isArray(data?.items) ? data.items : []) {
    if (!item?.id || !item.title) continue
    const stem = item.name || basename(item.file || '', '.mp4')
    const slot = stem.match(/_(\d+)(?=\D|$)/)?.[1]
    if (slot) claimedSlots.add(slot)
    const video = item.file && link(resolve(root, folder, item.file), '视频成片')
    receipts.set(String(item.id), { id: vlogId(String(item.id), slot), title: item.title, episode: item.episode,
      channels: { douyin: { status: normalizeStatus(item.status), account: data.account, publishedAt: item.time, url: item.url, copyText: item.description } },
      ...coversFor(ctx, dir, stem), video: video || link(join(dir, '成片', `${stem}.mp4`), '视频成片'), source: link(result, '抖音发布记录') })
  }
  for (const name of files(root, folder).filter(name => /^发布记录_.*\.md$/.test(name))) {
    const path = join(folder, name)
    const contents = read(path)
    const url = parseColumn(contents, '公开链接')
    const id = url?.match(/douyin\.com\/video\/(\d+)/)?.[1]
    const title = parseColumn(contents, '标题')
    if (!id || !title || receipts.has(id)) continue
    const coverText = parseColumn(contents, '双封面') ?? ''
    const asset = (file, label) => file ? link(resolve(root, folder, file), label) : null
    const video = parseColumn(contents, '视频(?:文件)?')?.match(/`([^`]+)`/)?.[1]
    const slot = basename(video ?? '').match(/_(\d+)(?=\D|$)/)?.[1]
    if (slot) claimedSlots.add(slot)
    receipts.set(id, { id: vlogId(id, slot), title, episode: day,
      cover: asset(coverText.match(/`([^`]*横封面[^`]*)`/)?.[1], '横版封面'),
      covers: [asset(coverText.match(/`([^`]*竖封面[^`]*)`/)?.[1], '竖版封面 3:4')].filter(Boolean),
      video: asset(video, '视频成片'), source: link(path, '抖音发布记录'),
      channels: { douyin: { status: 'published', account, publishedAt: parseColumn(contents, '发布时间')?.match(ctx.date)?.[1], url,
        copyText: contents.match(/## (?:实际|最新)提交简介[^\r\n]*\r?\n\s*([^\r\n]+)/)?.[1] } } })
  }
  // Distinct receipts can identify multiple shorts in a single production directory.
  const works = [...receipts.values()]
  const ids = new Set(works.map(work => work.id))
  if (ids.size !== works.length) for (const [id, work] of receipts) work.id = `douyin-${id}`
  return works
}

function dayExport(root, directory, dir, ledgerRow) {
  const name = basename(dir)
  const referenced = [...ledgerRow.matchAll(/`([^`]+\.mp4)`/gi)].map(match => match[1].replaceAll('\\', '/'))
    .filter(path => path.startsWith(`${name}/成片/`) || path.startsWith(`${name}/out/`))
  if (referenced.length) {
    const path = only(referenced)
    if (!path || path.split('/').length !== 3) return null
    const folder = join(directory, dirname(path))
    return files(root, folder).includes(basename(path)) ? join(folder, basename(path)) : null
  }
  const folder = join(dir, '成片')
  const movies = files(root, folder).filter(name => /\.mp4$/i.test(name))
  const video = only(movies.filter(name => /(?:发布版|定稿|最终版)\.mp4$/i.test(name))) ?? only(movies)
  if (video) return join(folder, video)
  if (!movies.length && files(root, join(dir, 'out')).includes(`${name}.mp4`)) return join(dir, 'out', `${name}.mp4`)
  return null
}

function embeddedVlogCopy(ctx, dir) {
  const path = join(dir, '脚本', '脚本.md')
  const sections = ctx.read(path).replace(/\r\n/g, '\n').split(/^#{1,2}[ \t]+/m).slice(1)
  const section = only(sections.filter(text => /^(?:[一二三四五六七八九十\d]+[、.．][ \t]*)?抖音发布文案[ \t]*\n/.test(text)))
  if (!section) return

  // The episode script uses one public caption block alongside alternative titles and production notes.
  const title = only([...section.matchAll(/^\*\*主推标题\*\*[ \t　]*(?:[（(]\d+[ \t]*字[）)][ \t　]*)?[：:]?[ \t　]*(\S[^\n]*)$/gm)])?.[1].trim()
  const block = only([...section.matchAll(/^```(?:text|txt)?[ \t]*\n([\s\S]*?)\n```[ \t]*$/gm)])
  if (!title || !block) return
  const before = section.slice(0, block.index).trimEnd()
  const lastField = [...before.matchAll(/^\*\*([^*\n]+)\*\*/gm)].at(-1)?.[1]
  if (!/^(?:正文(?:（.*）)?|主推标题|备选标题)$/.test(lastField ?? '')) return
  const body = block[1].trim()
  const prose = body.split('\n').map(line => line.trim()).filter(line => line && !/^[#＃]/u.test(line))
  if (/^.{0,40}\bday\s*\d+[\s\p{Emoji_Presentation}\uFE0F]*$/iu.test(prose[0] || '')) prose.shift()
  const placeholder = /^(?:待定|待完善|待确认|占位符)[。.…\s]*$/u
  if (!usableCopy(title) || placeholder.test(title) || !prose.length || prose.some(line => !usableCopy(line) || placeholder.test(line))) return
  return { status: 'prepared', copyText: `标题：${title}\n\n正文：\n${body}`, copyFile: ctx.link(path, '抖音发布文案（分期脚本）') }
}

function vlogCopy(ctx, dir, file, allowScript) {
  const stem = basename(file, '.mp4')
  let hasDedicatedCopy = false
  for (const folder of ['发布', 'out', '脚本']) {
    const names = files(ctx.root, join(dir, folder)).filter(name => /^抖音发布文案(?:_.+)?\.(?:md|txt)$/i.test(name))
    if (names.length) hasDedicatedCopy = true
    const name = only(names.filter(name => {
      const variant = name.match(/^抖音发布文案_(.+?)(?:版)?\.(?:txt|md)$/)?.[1]
      return variant ? stem.includes(variant) : true
    }))
    if (!name) continue
    const path = join(dir, folder, name)
    const text = ctx.read(path).trim()
    const description = text.match(/^## [^\n]*作品描述[^\n]*\n([\s\S]*?)(?=\n## |(?![\s\S]))/m)?.[1]
    const body = text.match(/【正文描述】\s*([\s\S]*?)(?=【|$)/)?.[1] ?? description?.split(/\r?\n---/)[0].replace(/```(?:text)?/g, '')
    const copyText = body?.trim() || (!/^# /m.test(text) || /^# (标题|正文)/.test(text) ? text : '')
    if (usableCopy(copyText)) return { status: 'prepared', copyText, copyFile: ctx.link(path, '抖音发布文案') }
  }
  if (allowScript && !hasDedicatedCopy && only(files(ctx.root, dirname(file)).filter(name => /\.mp4$/i.test(name)))) {
    return embeddedVlogCopy(ctx, dir)
  }
}

const platformNames = { 抖音: 'douyin', 快手: 'kuaishou', B站: 'bilibili', 视频号: 'channels', 微信视频号: 'channels', 小红书: 'xhs', YouTube: 'youtube', 知乎: 'zhihu', 公众号: 'wechat', 微信公众号: 'wechat' }

function usableCopy(text) {
  const body = text.match(/^(?:#{1,2}\s*)?(?:正文|简介)[ \t]*(?:[：:][ \t]*|\r?$)\n?([\s\S]*?)(?=\n(?:#{1,2} |(?:话题|标签|置顶首评|发布说明)[：:])|(?![\s\S]))/m)
  const lines = (body ? body[1] : text).trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean)
  const label = /^(?:#{1,6}\s|【[^】]+】$|(?:主推标题|备选标题|标题|话题|标签)[：:])/u
  const placeholder = /^(?:待补(?:充)?|待填写|待准备|暂无(?:可靠)?(?:稿件|文案)?|待写|跳过|本期跳过|TODO|TBD|占位)[。.…\s]*$/i
  return lines.some(line => !label.test(line) && !placeholder.test(line))
}

export function discoverInvestigations({ root, directories, read, link, save }, config) {
  for (const project of directories(join(config.directory, 'projects')).sort()) {
    if (excluded.test(basename(project))) continue
    const selected = config.projects?.[basename(project)]
    const outputs = directories(join(project, 'outputs')).filter(dir => !excluded.test(basename(dir)) && /^.+-完整交付(?:v\d+)?$/i.test(basename(dir)))
    const readme = read(join(project, 'README.md'))
    const linked = outputs.filter(dir => readme.includes(`](outputs/${basename(dir)}/`) || readme.includes(`](./outputs/${basename(dir)}/`))
    const dir = selected ? outputs.find(dir => basename(dir) === selected.delivery) : only(linked.length ? linked : outputs)
    if (!dir) continue
    const [, stem, version = ''] = basename(dir).match(/^(.+)-完整交付(v\d+)?$/i)
    const video = `${stem}-完整${version}.mp4`
    if (!files(root, dir).includes(video)) continue
    const pack = join(dir, version ? `发布包-${version}` : '发布包')
    const contents = files(root, pack)
    const channels = {}
    for (const file of contents) {
      const platform = platformNames[file.match(/^\d+-(.+)\.txt$/i)?.[1]]
      if (!platform) continue
      const path = join(pack, file)
      const copyText = read(path).trim()
      if (usableCopy(copyText)) channels[platform] = { status: 'prepared', copyText, copyFile: link(path, '分平台文案') }
    }
    const summary = only(contents.filter(name => /平台发布文案(?:-v\d+)?\.md$/i.test(name)))
    const source = join(pack, 'README.md')
    save({ id: selected?.id ?? `investigation-${basename(project)}`, series: config.series,
      title: read(source).match(/^# 《([^》]+)》发布包/m)?.[1] ?? stem, channels,
      video: link(join(dir, video), '视频成片'), source: link(source, '发布包说明') ?? link(join(dir, 'README.md'), '完整交付说明'),
      copy: summary ? link(join(pack, summary), '平台发布文案') : null, cover: link(join(pack, '封面-4x3.png'), '横版封面 4:3'),
      covers: [link(join(pack, '封面-3x4.png'), '竖版封面 3:4')].filter(Boolean) })
  }
}

function editionNumber(dir) {
  const number = basename(dir).match(/^第([一二三四五六七八九十\d]+)版(?:-|$)/)?.[1]
  if (!number) return 0
  if (/^\d+$/.test(number)) return Number(number)
  const [tens, units] = number.split('十')
  const digit = value => '一二三四五六七八九'.indexOf(value) + 1
  return units === undefined ? digit(tens) : (tens ? digit(tens) : 1) * 10 + (units ? digit(units) : 0)
}

function colabDelivery(ctx, folder, title) {
  const { root, read, link } = ctx
  const names = files(root, folder)
  const channels = {}
  for (const name of names.filter(name => /发布文案\.(?:md|txt)$/i.test(name))) {
    const path = join(folder, name)
    const text = read(path).trim()
    const platform = platformNames[name.match(/^(?:\d+-)?(.+?)发布文案\.(?:md|txt)$/)?.[1]]
    const sections = platform ? [[platform, text]] : [...text.matchAll(/^## ([^\r\n]+?)(?:文案|正文)[ \t]*\r?\n([\s\S]*?)(?=\n#{1,2} |(?![\s\S]))/gm)].map(match => [platformNames[match[1]], match[2].trim()])
    for (const [id, copyText] of sections) {
      if (id && usableCopy(copyText)) channels[id] = { status: 'prepared', copyText, copyFile: link(path, '分平台发布文案') }
    }
  }
  const videos = names.filter(name => /\.mp4$/i.test(name))
  const final = only(videos.filter(name => !/待配音|可配音|无字幕|实测/.test(name) && (/成片|发布版|最终版|首发/.test(name) || name === `${title}.mp4`)))
  if (!final && !Object.keys(channels).length) return null
  const preview = only(videos.filter(name => /^(?:01-.*待配音|.*可配音跟练版)\.mp4$/i.test(name)))
  const cover = only(names.filter(name => /封面\.(?:jpg|jpeg|png)$/i.test(name)))
  const copy = (channels.xhs ?? Object.values(channels)[0])?.copyFile
  if (preview && !final) for (const channel of Object.values(channels)) channel.note = '主视频待配音。'
  return { channels, video: final ? link(join(folder, final), '视频成片') : null, copy,
    source: !final && preview ? link(join(folder, preview), '待配音审片') : copy, cover: cover ? link(join(folder, cover), '封面') : null }
}

export function discoverColab(ctx, config) {
  const seen = new Set()
  for (const dir of ctx.directories(config.directory).sort()) {
    const match = basename(dir).match(/^(\d+)-(.+)$/)
    if (!match || excluded.test(match[2])) continue
    const episode = match[1].padStart(2, '0')
    if (seen.has(episode)) continue
    const folders = ctx.directories(dir).filter(path => editionNumber(path) && !excluded.test(basename(path))).sort((a, b) => editionNumber(b) - editionNumber(a))
    for (const folder of [...folders, dir]) {
      const delivery = colabDelivery(ctx, folder, match[2])
      if (!delivery) continue
      ctx.save({ id: `colab-${episode}`, series: config.series, title: match[2], episode, ...delivery })
      seen.add(episode)
      break
    }
  }
}

export function discoverVlogs(ctx, config) {
  const { root, directories, link, save } = ctx
  const { directory, series, ledgerFile, review, historicalExports = {} } = config
  const legacyIds = new Set([...Object.values(historicalExports), ...(config.additionalLegacyIds ?? [])])
  const dayPattern = new RegExp(`^${RegExp.escape(config.dayPrefix)}(\\d+)$`, 'i')
  const groupFolder = new RegExp(config.groupFolderPattern)
  const groupVideo = new RegExp(config.groupVideoPattern, 'i')
  const rows = new Map([...ctx.read(ledgerFile).matchAll(/^\|\s*\*\*Day\s*(\d+)\*\*[^\n]*/gim)].map(match => [match[1].padStart(2, '0'), match[0]]))
  const published = new Map((ctx.json(review)?.work_list?.aweme_list ?? []).filter(item => item.status?.private_status === 0 && !item.status.is_delete).map(item => [item.aweme_id, item]))
  for (const dir of directories(directory).sort()) {
    const folderName = basename(dir)
    if (excluded.test(folderName)) continue
    const day = folderName.match(dayPattern)?.[1].padStart(2, '0')
    function vlogId(receiptId, slot) {
      if (legacyIds.has(receiptId)) return `douyin-${receiptId}`
      if (day) return `vlog-day${day}`
      return slot ? `vlog-${folderName}-${slot}` : `douyin-${receiptId}`
    }
    const claimedSlots = new Set()
    const receipts = vlogReceipts(ctx, dir, claimedSlots, { day, vlogId, account: config.account })
    for (const work of receipts) save({ series, ...work })
    if (day && receipts.length) continue
    const row = rows.get(day) ?? ''
    const exports = []
    if (day) {
      const file = dayExport(root, directory, dir, row)
      if (file) exports.push({ file })
    } else if (groupFolder.test(folderName)) {
      const folder = join(dir, '成片')
      const groups = Map.groupBy(files(root, folder).filter(name => groupVideo.test(name)), name => name.match(/_(\d+)/)[1])
      for (const [slot, names] of groups) {
        const file = only(names)
        if (file && !claimedSlots.has(slot)) exports.push({ file: join(folder, file), slot })
      }
    }
    for (const { file, slot } of exports) {
      const stem = basename(file, '.mp4')
      const historicalId = historicalExports[relative(directory, file).replaceAll('\\', '/')]
      const entry = published.get(historicalId)
      const copy = vlogCopy(ctx, dir, file, Boolean(day && !entry))
      const channel = entry ? { ...copy, status: 'published', account: entry.author.nickname, publishedAt: new Date((entry.create_time + 8 * 3600) * 1000).toISOString().slice(0, 16).replace('T', ' '), url: `https://www.douyin.com/video/${entry.aweme_id}`, copyText: entry.desc } : copy
      save({ id: vlogId(historicalId, slot), title: entry?.item_title || stem, episode: day ?? slot, series,
        video: link(file, '视频成片'), ...coversFor(ctx, dir, stem), copy: copy?.copyFile, source: entry ? link(config.reviewSource, '抖音作品复盘') : row ? link(ledgerFile, '分期制作台账') : copy?.copyFile,
        channels: channel ? { douyin: channel } : {} })
    }
  }
}
