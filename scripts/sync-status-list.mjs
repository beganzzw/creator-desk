// Only pass native status fields and exact badge text here. The caller verifies
// identity, visibility, publication evidence and the time for the selected event.
export function statusEvidence(labels, { strict = false } = {}) {
  const events = new Set(), reviews = new Set()
  let uploaded = false
  for (const label of labels) {
    if (!label) continue
    if (typeof label !== 'string') return null
    if (/^(已发布|已发表|发布成功|published)$/i.test(label)) events.add('published')
    else if (/^(已预约|预约发布|定时发布|已定时|待定时发布|定时中|已安排发布|已排程|待发布（定时）|scheduled)$/i.test(label)) events.add('scheduled')
    else if (/^(审核中|正在审核|待审核|笔记审核中|under review|in review|reviewing)$/i.test(label)) reviews.add('reviewing')
    else if (/^(审核通过|已通过审核|审核已通过|通过审核|笔记审核通过|review approved)$/i.test(label)) reviews.add('approved')
    else if (/^(审核未通过|审核不通过|未通过审核|笔记未通过审核|审核失败|审核被拒|review rejected|review failed)$/i.test(label)) reviews.add('failed')
    else if (/^(发布失败|发表失败|定时发布失败)$/.test(label)) events.add('failed')
    else if (/^(定时发布已取消|已取消定时发布|预约已取消|已取消预约|定时已取消|已取消定时)$/.test(label)) events.add('cancelled')
    else if (/^(已上传|(?:视频)?上传成功|(?:视频)?上传完成|upload complete|uploaded)$/i.test(label)) uploaded = true
    else if (strict && !/^(公开|所有人可见|public)$/i.test(label)) return null
  }
  if (reviews.size > 1) return null
  const [reviewStatus] = reviews
  if (reviewStatus === 'failed') events.add('failed')
  if (reviewStatus === 'reviewing' && !events.has('scheduled')) events.add('reviewing')
  if (events.size > 1) return null
  const [status] = events
  return { status, ...(reviewStatus && { reviewStatus }), ...(uploaded && { uploadStatus: 'uploaded' }) }
}
