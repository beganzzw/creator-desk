import { basePlatform, contentKind } from './content-key.mjs'

const field = /^(?:#{1,6}[ \t]+)?(主推标题|主用标题|短标题|标题|备选标题|摘要|正文|简介|话题|标签|置顶评论|置顶首评|参考来源|互动问题|内部说明|发布说明|发布提示|平台标注建议|发布时随文提供)[ \t]*(?:[：:][ \t]*|$)/gm
const openingFields = ['主推标题', '主用标题', '短标题', '标题', '摘要', '正文', '简介']
const closingFields = ['话题', '标签', '置顶评论', '置顶首评', '内部说明', '发布说明', '发布提示', '平台标注建议', '发布时随文提供']
const trailingHashtags = /(?<!\S)((?:[#＃][\p{L}\p{M}\p{N}_]+\s+)+[#＃][\p{L}\p{M}\p{N}_]+)$/u

function splitTopics(body, labeledTopics = '') {
  // Current plain drafts end in a group of whitespace-separated hashtags. An
  // attached hash (such as a URL fragment) or a lone hashtag is ambiguous.
  const tail = body.match(trailingHashtags)
  const hashtags = tail?.[1].replace(/\s+/g, ' ') ?? ''
  if (tail && (!labeledTopics || hashtags === labeledTopics.replace(/\s+/g, ' '))) {
    return { body: body.slice(0, tail.index).trimEnd(), topics: labeledTopics || hashtags }
  }
  return { body, topics: labeledTopics }
}

function parseDraft(text) {
  const fields = [...text.matchAll(field)]
  const first = fields[0]
  const hasOpening = first?.index === 0 && openingFields.includes(first[1])
  const hasLabeledTail = first?.index > 0 && closingFields.includes(first[1]) && /[：:]/.test(first[0])
  if (!hasOpening && !hasLabeledTail) return splitTopics(text)

  let title = ''
  const publicSections = [text.slice(0, first.index).trimEnd()]
  const topicSections = []
  const referenceLinks = []

  for (const [index, marker] of fields.entries()) {
    const label = marker[1]
    const end = fields[index + 1]?.index ?? text.length
    const value = text.slice(marker.index + marker[0].length, end).trim()
    if (!value) continue

    switch (label) {
      case '主推标题':
      case '主用标题':
      case '短标题':
      case '标题': {
        // Some Vlog drafts start the caption right after the title line.
        const line = value.match(/^[^\r\n]+/)[0]
        title ||= line
        publicSections.push(value.slice(line.length).trim())
        break
      }
      case '话题':
      case '标签':
        topicSections.push(value)
        break
      case '正文':
      case '简介':
        publicSections.push(value)
        break
      case '摘要':
      case '参考来源':
      case '互动问题':
        publicSections.push(text.slice(marker.index, end).trim())
        break
      case '发布时随文提供': {
        // The Colab draft puts its public reference links after the upload note.
        const lastParagraph = value.split(/\r?\n[ \t]*\r?\n/).at(-1)
        if (/^\[[^\]\n]+\]\(https?:\/\/[^\s)]+\)/.test(lastParagraph)) referenceLinks.push(lastParagraph)
        break
      }
    }
  }

  const { body, topics } = splitTopics(publicSections.filter(Boolean).join('\n\n'), topicSections.join('\n'))
  return { title, body: [body, ...referenceLinks].filter(Boolean).join('\n\n'), topics }
}

const platformHeadings = new Map(Object.entries({ 小红书: 'xhs', xiaohongshu: 'xhs', 抖音: 'douyin', 视频号: 'channels', 微信视频号: 'channels', wechatchannels: 'channels',
  微信公众号: 'wechat', 公众号: 'wechat', 公众号视频消息: 'wechat', 微信表情开放平台: 'stickers', B站: 'bilibili', 哔哩哔哩: 'bilibili', 快手: 'kuaishou', 知乎: 'zhihu', YouTube: 'youtube' }).map(([name, id]) => [name.toLowerCase(), id]))
for (const id of [...platformHeadings.values()]) platformHeadings.set(id, id)

const cleanSectionText = text => text
  .replace(/<!--[^]*?(?:-->|$)/g, '')
  .replace(/^\*\*(主推标题|主用标题|短标题|标题|摘要|正文|简介|话题|标签)[:：]?\*\*[ \t　：:]*/gm, '$1：')
  .trim()

export function listPlatformSections(text) {
  if (typeof text !== 'string' || !text.trim()) return []
  const headings = [...text.matchAll(/^##[ \t]+([^\r\n]+)[ \t]*\r?$/gm)]
  const sections = headings.map((match, i) => {
    const name = match[1].replace(/\s/g, '').replace(/[（(].*?[）)]$/, '').replace(/(?:发布文案|文案|正文)$/, '').toLowerCase()
    return { id: platformHeadings.get(name), text: text.slice(match.index + match[0].length, headings[i + 1]?.index) }
  })
  if (sections.some(section => section.id)) {
    const counts = new Map()
    for (const section of sections) if (section.id) counts.set(section.id, (counts.get(section.id) ?? 0) + 1)
    const out = []
    for (const section of sections) {
      if (!section.id || counts.get(section.id) !== 1) continue
      const cleaned = cleanSectionText(section.text)
      if (cleaned) out.push({ id: section.id, text: cleaned })
    }
    return out
  }
  const cleaned = cleanSectionText(text)
  return cleaned ? [{ id: '__generic__', text: cleaned }] : []
}

// A copy file may contain one plain caption or one level-two section per platform.
export function copyForPlatform(text, platform, requireSection = false) {
  const headings = [...text.matchAll(/^##[ \t]+([^\r\n]+)[ \t]*\r?$/gm)]
  const sections = headings.map((match, i) => {
    const name = match[1].replace(/\s/g, '').replace(/[（(].*?[）)]$/, '').replace(/(?:发布文案|文案|正文)$/, '').toLowerCase()
    return { id: platformHeadings.get(name), text: text.slice(match.index + match[0].length, headings[i + 1]?.index) }
  })
  if (requireSection || sections.some(section => section.id)) {
    const matches = sections.filter(section => section.id === platform)
    if (matches.length !== 1) return ''
    text = matches[0].text
  }
  return cleanSectionText(text)
}

// Image drafts must come from the dedicated section. Do not infer either
// public field from the work title, a receipt or the video caption.
export function wechatImageCopy(markdown) {
  const sections = markdown.replace(/<!--[^]*?(?:-->|$)/g, '').replace(/\r\n?/g, '\n')
    .split(/^##[ \t]+/m).slice(1).filter(section => /^微信公众号[ \t]*\n/.test(section))
  const end = /^[ \t]*(?:#{1,6}\s|---\s*$|(?:[-*]\s+)?(?:\*\*)?(?:素材(?:路径|清单|目录|说明)?|文件路径|原图(?:路径|目录)?|图片(?:路径|目录)?|制作(?:备注|说明|信息)?|备注|内部(?:说明|备注)|发布(?:说明|提示|备注)|声明(?:说明)?|平台标注建议|平台声明|(?:平台独立\s*)?AI\s*(?:声明|标注|生成说明|生成声明)|话题|标签|备选标题|摘要)(?:\*\*)?[ \t]*(?:[:：]|$))/im
  const text = sections.length === 1 ? sections[0].slice(sections[0].indexOf('\n') + 1)
    .replace(/^[ \t]*(?:#{3,6}[ \t]+)?\*\*(标题|正文|主用标题)[:：]?\*\*[ \t　：:]*/gm, '$1：')
    .replace(/^#{3,6}[ \t]+(标题|正文|主用标题)[ \t]*$/gm, '$1：')
    .split(end)[0].trim() : ''
  const match = text.match(/^(?:主用标题|标题)[ \t]*(?:[：:]|\n)\s*([^\n]+)(?:\n([\s\S]*))?$/)
  const safe = value => /<\/?[a-z!][^>]*>|(?:file:\/\/|[a-z]:[\\/]|\.\.[\\/]|公众号纯图片[\\/]|独立原图[\\/]|六张图[\\/])|\.(?:png|jpe?g|webp|mp4|zip|html?)\b|^(?:标题|主用标题|正文)[：:]/im.test(value) ? '' : value
  const title = safe(match?.[1]?.trim() ?? '')
  const body = safe((match?.[2] ?? '').trim().replace(/^正文[ \t]*(?:[：:]|\n|$)\s*/, ''))
  return { title, body, copyText: title && body ? `标题：${title}\n\n${body}` : '' }
}

export function publishMaterial(work, channel) {
  if (channel?.contentType === 'image_set') {
    return { title: channel.title ?? '', body: channel.body ?? '', topics: '', sourceText: channel.copyText ?? '' }
  }
  const explicitBody = channel?.body ?? ''
  const copyText = channel?.copyText ?? ''
  const sourceText = copyText.trim() ? copyText : explicitBody
  const source = parseDraft(sourceText.trim())
  const draft = explicitBody.trim() && explicitBody !== sourceText ? parseDraft(explicitBody.trim()) : source

  // channel.label is a platform setting, separate from the public paste fields.
  return {
    title: draft.title || source.title || work?.title || '',
    body: draft.body,
    topics: draft.topics || source.topics,
    sourceText,
  }
}

const copyAffinity = {
  xhs: ['douyin', 'channels', 'wechat', 'bilibili', 'zhihu', 'kuaishou', 'youtube'],
  douyin: ['kuaishou', 'channels', 'xhs', 'bilibili', 'wechat', 'zhihu', 'youtube'],
  channels: ['douyin', 'xhs', 'wechat', 'bilibili', 'kuaishou', 'zhihu', 'youtube'],
  wechat: ['channels', 'xhs', 'douyin', 'zhihu', 'bilibili', 'kuaishou', 'youtube'],
  bilibili: ['douyin', 'zhihu', 'xhs', 'channels', 'wechat', 'kuaishou', 'youtube'],
  zhihu: ['wechat', 'bilibili', 'xhs', 'douyin', 'channels', 'kuaishou', 'youtube'],
  kuaishou: ['douyin', 'channels', 'xhs', 'bilibili', 'wechat', 'zhihu', 'youtube'],
  youtube: ['bilibili', 'douyin', 'xhs', 'channels', 'wechat', 'zhihu', 'kuaishou'],
}

export function collectWorkCopySources(work, kind, { extraTexts = [] } = {}) {
  const sources = []
  const seen = new Set()
  if (kind === 'video') {
    for (const [id, channel] of Object.entries(work?.channels ?? {})) {
      if (id === 'stickers' || contentKind(id) !== 'video' || (channel?.contentType && channel.contentType !== 'video') || channel?.reusedFrom) continue
      const hasRaw = Boolean(channel?.copyText?.trim() || channel?.body?.trim())
      if (!hasRaw) continue
      const parsed = publishMaterial(work, channel)
      if (!parsed.body?.trim() && !parsed.topics?.trim() && !(channel.copyText?.trim() && parsed.title?.trim())) continue
      sources.push({
        id, platform: id, kind: 'video',
        title: parsed.title, body: parsed.body, topics: parsed.topics, sourceText: parsed.sourceText,
        copyFile: channel.copyFile ?? null,
      })
      seen.add(id)
    }
    for (const item of extraTexts) {
      if (!item?.text?.trim()) continue
      for (const { id, text } of listPlatformSections(item.text)) {
        if (id === 'stickers' || seen.has(id)) continue
        const parsed = publishMaterial(work, { copyText: text })
        if (!parsed.body?.trim() && !parsed.topics?.trim() && !parsed.title?.trim()) continue
        sources.push({
          id, platform: id === '__generic__' ? '' : id, kind: 'video',
          title: parsed.title, body: parsed.body, topics: parsed.topics, sourceText: parsed.sourceText,
          copyFile: item.copyFile ?? null,
        })
        seen.add(id)
      }
    }
    return sources
  }
  if (kind === 'image_set') {
    for (const [id, channel] of Object.entries(work?.channels ?? {})) {
      const isImg = contentKind(id) === 'image_set' || (id === 'wechat' && channel?.contentType === 'image_set')
      if (!isImg || channel?.reusedFrom || channel?.assetErrors?.length) continue
      const title = channel.diskTitle ?? channel.originalTitle ?? channel.title
      const body = channel.diskBody ?? channel.originalBody ?? channel.body
      const materialKey = channel.diskMaterialKey ?? channel.materialKey
      if (!materialKey || !title?.trim() || !body?.trim() || !channel?.images?.length) continue
      sources.push({
        id, platform: basePlatform(id), kind: 'image_set',
        title, body, topics: '',
        sourceText: channel.copyText ?? '', images: channel.images,
        cover: channel.cover ?? null, covers: channel.covers ?? [],
        copyFile: channel.copyFile ?? null, materialKey,
      })
    }
    return sources
  }
  if (kind === 'article') {
    for (const [id, channel] of Object.entries(work?.channels ?? {})) {
      if (contentKind(id) !== 'article' || channel?.reusedFrom || channel?.assetErrors?.length) continue
      const title = channel.diskTitle ?? channel.originalTitle ?? channel.title
      const body = channel.diskBody ?? channel.originalBody ?? channel.body
      const materialKey = channel.diskMaterialKey ?? channel.materialKey
      if (!materialKey || !title?.trim() || !body?.trim()) continue
      sources.push({
        id, platform: basePlatform(id), kind: 'article',
        title, body, topics: '',
        sourceText: channel.copyText ?? '', summary: channel.summary ?? '',
        images: channel.images ?? [], cover: channel.cover ?? null, covers: channel.covers ?? [],
        copyFile: channel.copyFile ?? null, materialKey,
      })
    }
    return sources
  }
  return sources
}

export function recommendedCopySource(sources, targetId) {
  const candidates = sources.filter(item => item.id !== targetId)
  if (!candidates.length) return null
  const generic = candidates.find(item => item.id === '__generic__')
  if (generic) return generic
  const order = copyAffinity[basePlatform(targetId)] ?? []
  const rank = item => {
    const idx = order.indexOf(basePlatform(item.id))
    return idx >= 0 ? idx : order.length
  }
  return [...candidates].sort((a, b) => rank(a) - rank(b))[0]
}

// An explicitly selected file must never fall back silently when it goes missing.
export function videoAssets(work, id, channel = work.channels?.[id]) {
  const selected = work.platformMaterials?.[id]
  const invalid = channel?.assetErrorFields
  const video = selected?.paths?.video ? selected.video : invalid?.video ? null : channel?.video ?? work.video
  const covers = selected?.paths?.cover ? [selected.cover] : invalid?.cover ? [] : channel?.cover ? [channel.cover] : [work.cover, ...(work.covers ?? [])]
  return { video, covers: covers.filter(Boolean) }
}

export function videoCopySources(work, id, extraTexts = []) {
  const sources = collectWorkCopySources(work, 'video', { extraTexts })
  const selected = work.platformMaterials?.[id]
  if (!selected?.paths?.copy) return sources
  const others = sources.filter(source => source.id !== id)
  if (!selected.copyText) return others
  const copy = publishMaterial(work, { copyText: selected.copyText })
  return [{ id, platform: id, kind: 'video', ...copy, copyFile: selected.copy }, ...others]
}

export function workCapabilities(work) {
  const entries = Object.entries(work?.channels ?? {})
  const hasNonVideo = entries.some(([id, channel]) => contentKind(id) !== 'video' || (id === 'wechat' && channel?.contentType === 'image_set'))
  const hasStickers = Boolean(work?.channels?.stickers)
  const hasExplicitVideo = Boolean(work?.video || Object.values(work?.platformMaterials ?? {}).some(m => m?.video) ||
    entries.some(([id, channel]) => contentKind(id) === 'video' && id !== 'stickers' && channel?.video))
  return {
    video: hasExplicitVideo || (!hasNonVideo && !hasStickers),
    image_set: collectWorkCopySources(work, 'image_set').length > 0,
    article: collectWorkCopySources(work, 'article').length > 0,
    stickers: hasStickers,
  }
}

export function resolveLocalCopy(work, platformId, platformName = id => id) {
  const kind = platformId === 'wechat' && !work?.channels?.wechat__image_set && work?.channels?.wechat?.contentType === 'image_set'
    ? 'image_set' : contentKind(platformId)
  const channel = work?.channels?.[platformId]
  const override = work?.copyOverrides?.[platformId] ?? null
  const sources = kind === 'video' ? videoCopySources(work, platformId) : collectWorkCopySources(work, kind)
  const labelFor = item => item.id === '__generic__' ? '通用文案' : `${platformName(item.id)}文案`
  const copySources = sources.map(item => ({
    id: item.id, platform: item.platform, label: labelFor(item),
    title: item.title, body: item.body, topics: item.topics ?? '',
    dedicated: item.id === platformId,
  }))
  const dedicated = sources.find(item => item.id === platformId)
  const requested = override?.sourcePlatform || ''
  let active = null
  let mode = 'fallback'
  if (requested === '__none__' && kind === 'video') {
    active = null
    mode = 'fallback'
  } else if (requested) {
    active = sources.find(item => item.id === requested) ?? null
    mode = active ? (active.id === platformId ? 'dedicated' : 'reused') : 'fallback'
  } else if (dedicated) {
    active = dedicated
    mode = 'dedicated'
  } else if (platformId !== 'stickers') {
    active = recommendedCopySource(sources, platformId)
    mode = active ? 'reused' : 'fallback'
  }
  const baseTitle = active ? active.title : (channel?.originalTitle ?? channel?.title ?? (kind === 'video' ? work?.title ?? '' : ''))
  const baseBody = active ? active.body : (channel?.body ?? '')
  const baseTopics = active ? (active.topics ?? '') : ''
  const title = override?.title != null && override.title !== '' ? override.title : baseTitle
  const body = override?.body != null ? override.body : baseBody
  const topics = override?.topics != null ? override.topics : baseTopics
  const copySource = {
    mode,
    platform: active?.id ?? '',
    label: mode === 'dedicated' ? '本平台专属文案' : mode === 'reused' && active ? labelFor(active) : '仅作品标题',
  }
  const adapted = Boolean(
    (override?.title != null && override.title !== '' && override.title !== baseTitle) ||
    (override?.body != null && override.body !== baseBody) ||
    (override?.topics != null && override.topics !== baseTopics)
  )
  return {
    kind, active, copySource, copySources, adapted,
    reusedFrom: mode === 'reused' ? active?.id ?? '' : '',
    originalTitle: baseTitle, originalBody: baseBody, originalTopics: baseTopics,
    materials: { title, body, topics, sourceText: active?.sourceText ?? channel?.copyText ?? '' },
    images: active?.images ?? channel?.images ?? [],
    cover: active?.cover ?? channel?.cover ?? null,
    summary: active?.summary ?? channel?.summary ?? '',
    materialKey: channel?.contentType === kind && channel?.materialKey ? channel.materialKey : (active?.materialKey ?? ''),
  }
}
