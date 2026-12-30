// The shared worker owns the profile, account checks and login handoff.
import { collectNativeList, readNativeList } from './sync-native-list.mjs'
import { accountEntries } from './browser-account-session.mjs'

function wechatJob(job) {
  if (!['wechat','channels'].includes(job?.platform)) throw Error('invalid_input')
  return job
}
export async function collectWechatList(job, runtime) { return collectNativeList(wechatJob(job),runtime) }
export async function readWechatList(job) { return readNativeList(wechatJob(job)) }

export async function readWechatPage(page, {platform,name:first}, checkSpace) {
  const home = accountEntries[platform]
  if (platform === 'channels') {
    await checkSpace()
    await page.goto(`${home}/post/list`, { timeout: 15000 })
  }
  let view, expanded=false
  for (let n = 0; n < 24; n++) {
    try {
      view = await page.evaluate(readView, { platform, name: first, expanded })
    } catch (error) {
      // Wujie interrupts evaluation during iframe mounting. Retry only this read, in the same owned page.
      if (platform !== 'channels' || n >= 12 || !error.message?.includes('iframe主动中断主应用代码在子应用运行')) throw error
      await page.waitForTimeout(300)
      await checkSpace()
      continue
    }
    if (view?.expanding) { expanded=true;await page.waitForTimeout(350);continue }
    if (view?.error === 'unverified_result' && n < 12) { await page.waitForTimeout(300); continue }
    if (view && (!view.loading || n >= 5)) break
    await page.waitForTimeout(300)
  }
  return view
}

// Serialized into the page. Keep analytics links, session parameters and previews inside it.
function readView({ platform, name, expanded }) {
  const wx = platform === 'wechat'
  const origin = wx ? 'https://mp.weixin.qq.com' : 'https://channels.weixin.qq.com'
  const path = location.pathname.replace(/\/$/, '')
  const shown = (root, selector) => [...root.querySelectorAll(selector)].filter(el =>
    !el.closest('[hidden],[inert],[aria-hidden="true"]') && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
  const text = el => (el?.innerText || '').replace(/\u00a0/g, ' ').trim()
  const one = (root, selector) => {
    const nodes = shown(root, selector)
    return nodes.length === 1 ? nodes[0] : null
  }
  const urlOf = el => { try { return new URL(el.href) } catch { return null } }
  const clean = url => url && !url.username && !url.password && !url.hash
  const now = Date.now()
  const beijing = ms => new Date(ms + 28800000).toISOString().slice(0, 16).replace('T', ' ')
  const day = offset => beijing(now + offset * 86400000).slice(0, 10)
  const matchesClock = (clock, ms) => {
    const time = beijing(ms), minute = time.slice(11)
    const weekday = '星期' + '日一二三四五六'[new Date(ms + 28800000).getUTCDay()]
    return clock === time || (now - ms < 7 * 86400000 && clock === `${weekday} ${minute}`) ||
      (time.startsWith(day(0)) && clock === `今天 ${minute}`) ||
      (time.startsWith(day(-1)) && clock === `昨天 ${minute}`)
  }
  const rows = []
  let complete = false, loading = false
  const invalid = { error: 'unverified_result' }
  // This function runs in the browser. Only status nodes can supply these labels.
  const classify = labels => {
    const events = new Set(), reviews = new Set(), fields = {}
    for (const label of labels.flatMap(s => s.split(/\n+/).map(t => t.trim()))) {
      if (/^(已发布|已发表)$/.test(label)) events.add('published')
      else if (/^(定时发布|预约发布|已定时|待发布（定时）)$/.test(label)) events.add('scheduled')
      else if (/^(审核中|正在审核|待审核)$/.test(label)) reviews.add('reviewing')
      else if (/^(审核通过|已通过审核|审核已通过)$/.test(label)) reviews.add('approved')
      else if (/^(审核未通过|审核不通过|审核失败|未通过审核)$/.test(label)) reviews.add('failed')
      else if (/^(发布失败|发表失败|定时发布失败)$/.test(label)) events.add('failed')
      else if (/^(已取消预约|预约已取消|定时发布已取消|已取消定时发布|已取消定时发表)$/.test(label)) events.add('cancelled')
      else if (/^(已上传|上传成功|上传完成)$/.test(label)) fields.uploadStatus = 'uploaded'
      else return null
    }
    if (reviews.size > 1) return null
    if (reviews.size) fields.reviewStatus = [...reviews][0]
    if (fields.reviewStatus === 'failed') events.add('failed')
    if (fields.reviewStatus === 'reviewing' && !events.has('scheduled')) events.add('reviewing')
    return events.size === 1 ? { ...fields, status:[...events][0] } : null
  }
  if (location.origin !== origin) return { error: 'creator_page_unverified' }
  if (/\/login$/.test(path) || shown(document, '.login-qrcode-wrap').length) return { error: 'login_required' }
  if (wx ? path !== '/cgi-bin/home' : !/^\/(?:platform|micro\/content)\/post\/list$/.test(path)) return { error: 'creator_page_unverified' }
  if (wx) {
    if (text(one(document, '.mp_account_box .acount_box-nickname')) !== name ||
      shown(document, '.weui-desktop-person_info .weui-desktop_name').some(el => text(el) !== name)) return { error: 'account_unverified' }
    const cards = shown(document, '.publish_hover_content')
    const more = shown(document, '.weui-desktop-timer__list + .js_show_all.weui-desktop-timer__more > button.weui-desktop-timer__more-btn')
      .filter(el => text(el) === '显示全部' && !el.closest('form') && !el.querySelector('button,input'))
    if (!expanded && more.length === 1 && more[0].parentElement.previousElementSibling.querySelector('.publish_hover_content')) {
      more[0].click()
      return { expanding:true }
    }
    if (!cards.length && !/暂无发表记录/.test(document.body?.innerText || '')) return null
    for (const card of cards) {
      const clock = text(one(card, '.weui-desktop-mass__time'))
      const states = shown(card, '.weui-desktop-mass__status_text')
      const items = shown(card, '.weui-desktop-mass-media')
      const timer = card.closest('.weui-desktop-timer__list')
      const cancel = shown(card, 'a.global_link_opr').filter(a => text(a) === '取消发表')
      if (card.closest('form,.draft-item,[data-draft="true"]') || shown(card, '.publish_hover_content').length) continue
      for (const item of items) {
        if (item.matches('.weui-desktop-mass-media_del') || item.parentElement.closest('.weui-desktop-mass-media') ||
          shown(item, '.weui-desktop-mass-media').length) continue
        const kinds = new Set()
        if (item.matches('.weui-desktop-mass-video')) kinds.add('video')
        if (item.matches('.weui-desktop-mass-img')) kinds.add('image_set')
        if (item.matches('.weui-desktop-mass-article') || (!kinds.size && item.matches('.weui-desktop-mass-appmsg') && !item.matches('.weui-desktop-mass-audio,.weui-desktop-mass-text,.weui-desktop-mass-voice'))) kinds.add('article')
        if (item.dataset?.contentType != null) kinds.add(item.dataset.contentType)
        const [contentType] = kinds
        if (kinds.size !== 1 || !['video','image_set','article'].includes(contentType)) continue
        const link = one(item, 'a.weui-desktop-mass-appmsg__title')
        const title = link && text(one(link, ':scope > span:first-child'))
        const url = urlOf(link)
        if (!title || !url || url.username || url.password || url.host !== location.host ||
          /已删除|已撤回|已下架|未发表|草稿|私密/.test(text(card).replace(text(link), ''))) continue
        const native = shown(item, 'a[href*="send_time="]')
        const preview = /^https?:$/.test(url.protocol) && url.pathname === '/s' &&
          url.searchParams.getAll('tempkey').length === 1 && !!url.searchParams.get('tempkey')
        const notice = one(card, '.weui-desktop-mass__status')
        const labels = states.map(text).flatMap(s => s.split(/\n+/).map(t => t.trim()))
          .filter(s => !/^(已(?:开启|关闭)群发通知|贴图无需开启群发通知)$/.test(s))
        const evidence = classify(labels)
        if (['failed','cancelled'].includes(evidence?.status) && items.length === 1 && !native.length && !cancel.length &&
            (preview || clean(url) && url.origin === origin && !url.search && /^\/s\/[\w-]{1,128}$/.test(url.pathname))) {
          rows.push({ id:'', contentType, title, ...evidence })
          continue
        }
        if (!clock) continue
        if (!timer && evidence?.status === 'reviewing' && preview && items.length === 1 && !native.length && !cancel.length) {
          const submitted = /^(?:提交时间|送审时间|提交于)\s*[:：]?\s*(20\d\d-\d\d-\d\d \d\d:\d\d)$/.exec(clock)?.[1]
          if (!submitted) continue
          const ms = Date.parse(submitted.replace(' ', 'T') + '+08:00')
          if (ms <= now && beijing(ms) === submitted) rows.push({ id:'', contentType, title, time:submitted, ...evidence })
          continue
        }
        if (timer) {
          const scheduled = classify([...labels,'定时发布'])
          if (!scheduled || /已取消|失败|未通过|不通过/.test(text(card).replace(text(link), ''))) continue
          const pattern = contentType === 'image_set' ? /^贴图无需开启群发通知$/ : /^已(?:开启|关闭)群发通知$/
          const match = /^(今天|明天|后天)\s+((?:[01]\d|2[0-3]):[0-5]\d)$/.exec(clock)
          const notices = text(notice).split(/\n+/).map(s => s.trim()).filter(s => !labels.includes(s))
          if (!match || !preview || items.length !== 1 || cancel.length !== 1 || native.length ||
              notices.length !== 1 || !pattern.test(notices[0])) continue
          const time = `${day(['今天','明天','后天'].indexOf(match[1]))} ${match[2]}`
          if (time > beijing(now)) rows.push({ id: '', contentType, title, time, ...scheduled })
          continue
        }
        if (cancel.length || evidence?.status !== 'published' || !labels.includes('已发表') || native.length !== 1 ||
          /已取消|审核中|待审核|失败|未通过|不通过/.test(text(card).replace(text(link), '')) ||
          !clean(url) || url.origin !== origin || url.search || !/^\/s\/[\w-]{1,128}$/.test(url.pathname)) continue
        const data = urlOf(native[0])
        if (!clean(data) || data.origin !== origin || data.pathname !== '/cgi-bin/mpunderline') continue
        const param = key => data.searchParams.getAll(key).length === 1 ? data.searchParams.get(key) : ''
        const msg = param('appmsg_id'), idx = param('item_idx'), seconds = param('send_time')
        if (!/^[1-9]\d{0,19}$/.test(msg) || !/^[1-9]\d{0,2}$/.test(idx) || !/^[1-9]\d{9}$/.test(seconds)) continue
        const ms = Number(seconds) * 1000
        if (ms > now) continue
        // 贴图的统计链接可能比同卡发表时间晚一分钟。保留卡片显示的发表分钟。
        let displayed = ms
        if (!matchesClock(clock, ms)) {
          if (contentType !== 'image_set' || !matchesClock(clock, ms - 60000)) continue
          displayed -= 60000
        }
        rows.push({ id: `${msg}:${idx}`, contentType, title, time: beijing(displayed), ...evidence, url: url.href })
      }
    }
  } else {
    const shadows = shown(document, 'wujie-app').map(el => el.shadowRoot).filter(r => r?.querySelector('.weui-desktop-tab__nav_current'))
    const frames = [...document.querySelectorAll('iframe')].map(f => f.contentDocument).filter(d =>
      d?.location.origin === origin && d.location.pathname === '/micro/content/post/list')
    if (shadows.length > 1 || frames.length > 1) return invalid
    const root = shadows[0] || frames[0] || document
    const tabs = shown(root, '.weui-desktop-tab__nav_current')
    if (!tabs.length) return null
    const tab = text(tabs[0]).replace(/\s*[（(]\d+[)）]$/, '')
    if (tabs.length !== 1 || (tab !== '视频' && !classify([tab]))) return invalid
    if (shown(document, '.finder-nickname, .finder-ui-desktop-menu__footer .account-info .name').some(el => text(el) !== name)) return { error: 'account_mismatch' }
    const total = /^视频\s*(?:\((\d+)\)|（(\d+)）)$/.exec(text(tabs[0]))
    const count = total ? Number(total[1] ?? total[2]) : null
    const cards = shown(root, '.post-list-body .post-feed-item')
    if (!cards.length && !shown(root, '.empty, .empty-tip').length && count !== 0) return null
    loading = count != null && cards.length < count
    for (const card of cards) {
      if (card.closest('form,.draft-item,.draft-list-body,[data-draft="true"]') || shown(card, '.post-feed-item').length) continue
      const post = card.__vue__?.$props?.post
      if (post?.visibleType != null && post.visibleType !== 1) continue
      const attrs = keys => keys.map(k => card.getAttribute(k)).filter(v => v != null)
      const fields = selector => shown(card, selector).map(text)
      const types = [...attrs(['data-content-type','data-type']), ...fields('.post-type,.content-type,[data-field="type"]')]
      if (types.some(t => !['video','视频'].includes(t)) || (tab !== '视频' && !types.length && !shown(card, 'video').length)) continue
      const nativeTitles = Array.isArray(post?.desc?.shortTitle)
        ? post.desc.shortTitle.map(item => typeof item?.shortTitle === 'string' ? item.shortTitle.trim() : '').filter(Boolean)
        : []
      const titles = [...new Set([...fields('.post-short-title, .short-title, .shortTitle'), ...nativeTitles])]
      const captions = shown(card, '.center-info .post-title, .post-description').map(el => el.innerText.trim())
      if (titles.length > 1 || captions.length > 1 || (!titles[0] && !captions[0])) continue
      const labels = [...fields('.post-status, .status-label, .feed-status'), ...fields('.review-status,.upload-status'), ...attrs(['data-status','data-publish-status','data-review-status','data-upload-status'])]
      if (tab !== '视频') labels.push(tab)
      const other = text(card).replace((captions[0] || '').replace(/\u00a0/g, ' '), '').replace(titles[0] || '', '')
      if (/已删除|已撤回|已下架|违规|异常|仅自己可见|私密|草稿|未发布|发布中/.test(other)) continue
      // Only visible management controls and an identified play counter qualify. Never click a feed-ID control.
      const actions = fields('.opr, .opr *').flatMap(s => s.split(/\s+/))
      const postedAt = text(one(card, '.posted-info .time-label'))
      const hasPlayMetric = shown(card, '.post-data .data-item').some(metric =>
        (metric.querySelector('.weui-icon-outlined-eyes-on') || /播放(?:次数|量)/.test(text(metric))) &&
        /^(?:\d+|\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?[万亿])$/.test(text(one(metric, '.count'))))
      const effectiveEl = one(card, '.effective-time')
      const effectiveMatch = effectiveEl && /^将于\s*(20\d\d)年(\d{1,2})月(\d{1,2})日\s+([01]\d|2[0-3]):([0-5]\d)\s*发表$/.exec(text(effectiveEl))
      const effectiveMinute = effectiveMatch ? `${effectiveMatch[1]}-${effectiveMatch[2].padStart(2,'0')}-${effectiveMatch[3].padStart(2,'0')} ${effectiveMatch[4]}:${effectiveMatch[5]}` : ''
      const nativeScheduled = tab === '视频' && Boolean(effectiveMinute) && !postedAt && !hasPlayMetric &&
        post?.status === 1 && post.mediaType === 4 && (post.visibleType == null || post.visibleType === 1) &&
        Number.isSafeInteger(post.effectiveTime) && post.effectiveTime % 60 === 0 &&
        post.effectiveTime * 1000 > now && beijing(post.effectiveTime * 1000) === effectiveMinute &&
        typeof post.objectId === 'string' && /^export\/[\w-]{20,120}$/.test(post.objectId)
      if ((effectiveEl || post?.effectiveTime) && !nativeScheduled) continue
      const management = tab === '视频' && !nativeScheduled && !!captions[0] && !/审核|定时|待发布|预约/.test(other) &&
        text(one(card, '.center-info .post-title')) === captions[0].replace(/\u00a0/g, ' ') &&
        !!postedAt && actions.includes('评论管理') && actions.includes('分享') && hasPlayMetric
      if (nativeScheduled) labels.push('定时发布')
      else if (!labels.length && management) labels.push('已发布')
      const evidence = classify(labels)
      if (!evidence) continue
      const { status } = evidence
      const terminal = status === 'failed' || status === 'cancelled'
      if ((!terminal && /已取消|未通过|不通过|失败/.test(other)) ||
          (status === 'published' && /审核中|待审核|定时|待发布|预约/.test(other))) continue
      const scheduled = status === 'scheduled'
      const schedules = [...attrs(['data-scheduled-at']), ...fields('.scheduled-at,.schedule-time'), ...(nativeScheduled ? [effectiveMinute] : [])]
      const published = [...attrs(['data-published-at']), ...fields('.published-at,.publish-time')]
      const submitted = [...attrs(['data-submitted-at']), ...fields('.submitted-at,.submit-time')]
      if ((!scheduled && schedules.length) || (status !== 'published' && published.length) || (status !== 'reviewing' && !scheduled && !terminal && submitted.length)) continue
      const times = [...fields('.time-label,.post-time'), ...attrs(['data-time']), ...schedules, ...published, ...(scheduled ? [] : submitted)].filter(Boolean)
      if (postedAt) times.push(postedAt)
      const stamps = times.map(value => {
        const prefix = scheduled ? /^(?:定时发布时间|预约时间|定时发布)/ : status === 'published' ? /^(?:发布时间|发布于)/ : /^(?:提交时间|提交于)/
        const raw = value.replace(prefix, '').replace(/^\s*[:：]?\s*/, '').replace(/^(20\d\d)年(\d{1,2})月(\d{1,2})日\s*/,
          (_, y, m, d) => `${y}-${m.padStart(2,'0')}-${d.padStart(2,'0')} `).replace('T',' ')
        if (!/^20\d\d-\d\d-\d\d \d\d:\d\d(?::[0-5]\d)?$/.test(raw)) return null
        const ms = Date.parse(raw.replace(' ', 'T') + '+08:00')
        if (!Number.isFinite(ms) || beijing(ms) !== raw.slice(0,16) || (scheduled ? ms <= now || ms % 60000 : ms > now)) return null
        return raw
      })
      if ((!terminal && !stamps.length) || stamps.includes(null) || new Set(stamps.map(t => t.slice(0,16))).size > 1 ||
        new Set(stamps.filter(t => t.length === 19)).size > 1) continue
      const ids = new Set(attrs(['data-feed-id','data-object-id']))
      // The visible management card owns this object. Its timestamp corroborates
      // the displayed minute, but never establishes publication by itself.
      if (nativeScheduled) {
        ids.add(post.objectId)
      } else if (status === 'published' && management && post?.objectId) {
        if (post.status !== 1 || post.mediaType !== 4 || !Number.isSafeInteger(post.createTime) ||
            post.createTime*1000 > now || beijing(post.createTime*1000) !== stamps[0].slice(0,16) ||
            typeof post.objectId !== 'string' || !/^export\/[\w-]{20,120}$/.test(post.objectId)) continue
        ids.add(post.objectId)
      }
      const urls = new Set()
      for (const anchor of shown(card, 'a[href]')) {
        const u = urlOf(anchor)
        if (!clean(u) || u.origin !== origin || u.search) continue
        const feed = /^\/(?:web\/)?feed\/([\w-]{1,128})\/?$/.exec(u.pathname)
        if (feed) { ids.add(feed[1]); urls.add(u.href) }
      }
      const [id = ''] = ids, [url] = urls
      if (ids.size > 1 || urls.size > 1 || (ids.size && (!/^(?:export\/)?[\w-]{1,128}$/.test(id) || /^(?:0+|null|undefined)$/i.test(id))) ||
        (!id && status === 'published' && !management)) continue
      rows.push({ id, contentType: 'video', title: titles[0] || '', ...(captions[0] && { body: captions[0] }),
        ...(stamps.length && { time: stamps[0].slice(0,16) }), ...evidence, ...(url && status === 'published' && { url }),
        ...(!id && status === 'published' && { managementProof: true }) })
    }
    const keys = rows.map(r => r.id || JSON.stringify([r.body, r.title, r.time]))
    complete = count === cards.length && count === rows.length && new Set(keys).size === count
  }
  const seen = new Set(), repeated = new Set()
  for (const { id } of rows) if (id) {
    if (seen.has(id)) repeated.add(id)
    seen.add(id)
  }
  return { rows: rows.filter(row => !repeated.has(row.id)), complete, loading }
}
