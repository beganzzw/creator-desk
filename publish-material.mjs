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

// A version file may contain one plain caption or one level-two section per platform.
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
  return text.replace(/<!--[^]*?(?:-->|$)/g, '').replace(/^\*\*(主推标题|主用标题|短标题|标题|摘要|正文|简介|话题|标签)[:：]?\*\*[ \t　：:]*/gm, '$1：').trim()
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
