// Chrome serializes this function without its module scope. origin is the creator site's origin.
export async function fillExtraFields({ origin, platform, account, title, fields }) {
  const routes = {
    douyin: ['creator.douyin.com', /^\/creator-micro\/content\/(upload|publish|post\/video)\/?$/],
    xhs: ['creator.xiaohongshu.com', /^\/publish\/publish\/?$/],
    channels: ['channels.weixin.qq.com', /^\/platform\/post\/create\/?$/],
    bilibili: ['member.bilibili.com', /^\/platform\/upload\/video\/frame\/?$/],
    kuaishou: ['cp.kuaishou.com', /^\/article\/publish\/video\/?$/],
    zhihu: ['www.zhihu.com', /^\/upload-video\/?$/],
    youtube: ['studio.youtube.com', /^\/channel\/[\w-]+(?:\/videos\/(upload|short))?\/?$/],
    wechat: ['mp.weixin.qq.com', /^\/cgi-bin\/appmsg$/],
  }
  const names = {
    collection: /^(?:选择|添加到|加入|所属)?合集$|^(?:collection|playlist)$/i,
    category: /^(?:选择|作品|视频)?(?:分类|分区)$|^(?:category|partition)$/i,
    visibility: /^(?:可见范围|谁可以看|谁能看|可见性|visibility)$/i,
    declaration: /^(?:AI(?:生成|合成|生成内容|辅助)?声明|人工智能生成声明|ai[-_ ]?declaration|内容由AI生成|含有AI生成内容|AI生成内容)$/i,
    shortTitle: /^(?:(?:请输入|填写)?短标题|short[-_ ]?title)$/i,
    topics: /^(?:(?:添加|输入|请输入)?话题|topics?|hashtags?|标签|tags?)$/i,
  }
  const clean = s => typeof s === 'string' ? s.trim() : ''
  const requested = Object.keys(names).filter(k => clean(fields?.[k]))
  const id = typeof platform === 'string' ? platform : platform?.id
  const url = location.href
  const shown = el => el.isConnected && el.getClientRects().length &&
    el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
    !el.closest('[hidden],[inert],[aria-hidden=true]')
  const find = (root, selector) => [...root.querySelectorAll(selector)].filter(shown)
  const require = (ok, reason) => { if (!ok) throw new Error(reason) }
  const forbidden = /原创|版权|著作权|权利声明|授权|协议|条款|承诺|同意|确认|提交|发布|copyright|original|licen[cs]e|terms|agreement|consent|confirm|submit|publish/i
  const ai = /\bAI\b|人工智能/i
  function labels(el) {
    const refs = clean(el.getAttribute('aria-labelledby')).split(/\s+/).filter(Boolean)
    return [el.name, el.id, el.placeholder, el.getAttribute('aria-label'), el.getAttribute('data-field'),
      ...[...(el.labels || [])].map(l => l.innerText.replace(el.tagName === 'SELECT' ? el.innerText : '', '')),
      ...refs.map(ref => document.getElementById(ref)?.innerText), el.querySelector(':scope > legend')?.innerText]
      .map(clean).filter(Boolean).map(s => s.replace(/[：:*\s]+$/, ''))
  }
  const textInput = 'input:not([type]),input[type=text],textarea'
  let verifiedAccount = ''
  if (id === 'channels' && typeof self !== 'undefined' && self.location?.origin === origin && origin === `https://${routes.channels[0]}`) {
    try {
      const response = await fetch(`${origin}/cgi-bin/mmfinderassistant-bin/auth/auth_data`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: '{}', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000),
      })
      if (response.ok) {
        const payload = await response.json()
        const user = payload?.errCode === 0 ? payload.data?.finderUser : null
        const nickname = clean(user?.nickname)
        const uniqId = clean(user?.uniqId)
        if (nickname && /^[A-Za-z0-9_-]{1,128}$/.test(uniqId)) verifiedAccount = nickname
      }
    } catch { /* verified below */ }
  }
  function editorRoots() {
    const roots = [document]
    if (id === 'channels') {
      for (const app of find(document, 'wujie-app')) if (app.shadowRoot) roots.push(app.shadowRoot)
    }
    return roots
  }
  function editor() {
    require(self === top && location.href === url && Object.hasOwn(routes, id) &&
      origin === location.origin && origin === `https://${routes[id][0]}` && routes[id][1].test(location.pathname), '无法核对编辑页')
    if (id === 'wechat') {
      const q = new URLSearchParams(location.search)
      require(q.get('action') === 'edit' && q.get('t') === 'media/appmsg_edit_v2' && q.get('isNew') === '1' &&
        !q.has('appmsgid') && !q.has('appmsg_id'), '无法核对新建页面')
    }
    const roots = editorRoots()
    require(!roots.some(root => find(root, 'dialog[open],[role=dialog][aria-modal=true],[role=alertdialog],.weui-desktop-dialog').length), '存在未处理的弹窗')
    const accounts = find(document, '[data-current-account],[data-account-name],[data-account],.account-name,header .user-name,header .nickname,.creator-name,.weui-desktop-account__nickname,.finder-nickname,.finder-ui-desktop-menu__footer .account-info .name')
      .filter(el => !el.closest('[contenteditable=true],article'))
    const domNames = [...new Set(accounts.map(el => clean(el.dataset.currentAccount || el.dataset.accountName || el.dataset.account || el.innerText)).filter(Boolean))]
    if (id === 'channels' && typeof self !== 'undefined' && self.location?.origin === origin && origin === `https://${routes.channels[0]}`) {
      require(clean(account) && verifiedAccount && verifiedAccount === clean(account) &&
        (!domNames.length || (domNames.length === 1 && domNames[0] === verifiedAccount)), '无法唯一核对账号')
    } else {
      require(clean(account) && accounts.length === 1 && domNames.length === 1 && domNames[0] === clean(account), '无法唯一核对账号')
    }
    const titles = roots.flatMap(root => find(root, `${textInput},[contenteditable=true]`)).filter(el => {
      if (id === 'channels' && el.matches('input[placeholder*="短标题"]')) return true
      const hints = labels(el)
      return !hints.some(s => names.shortTitle.test(s) || /短标题/.test(s)) &&
        hints.some(s => /^(?:标题|作品标题|视频标题|文章标题|title|js_title|请输入标题|填写标题会有更多赞哦|填写作品标题，为作品获得更多流量)$/i.test(s))
    })
    require(clean(title) && titles.length === 1 && clean(titles[0].isContentEditable ? titles[0].innerText : titles[0].value) === clean(title), '无法唯一核对作品标题')
    const root = titles[0].closest('form,[data-editor-type],[role=tabpanel],ytcp-uploads-dialog') ||
      (id === 'channels' ? titles[0].getRootNode() : null)
    require(root && !titles[0].matches(':disabled') && !titles[0].closest('[role=dialog],dialog'), '无法核对编辑区域')
    return { root, titleEl:titles[0] }
  }
  function locate(key, value) {
    const { root, titleEl } = editor()
    const controls = find(root, `${textInput},select,input[type=radio],input[type=checkbox]`)
    const matches = []
    for (const el of controls) {
      const group = el.closest('fieldset,[role=radiogroup]')
      const own = labels(el)
      const context = []
      for (let parent = group; parent; parent = parent.parentElement?.closest('fieldset,[role=radiogroup]')) {
        context.push(...labels(parent))
      }
      const hints = el.type === 'radio' ? [...own, ...context] : own
      const keys = Object.keys(names).filter(k => hints.some(s => names[k].test(s)))
      if (!keys.includes(key)) continue
      require(keys.length === 1 && el !== titleEl && ![...own, ...context, el.getAttribute('value'), el.getAttribute('title')].some(s => forbidden.test(s)) &&
        !el.closest('a,button,[role=button],[contenteditable=true],[role=dialog],dialog') && (!el.form || el.form.contains(el)), '控件语义不明确')
      matches.push(el)
    }
    require(matches.length, '未找到安全的原生控件')
    const first = matches[0]
    const radio = first.type === 'radio'
    if (radio) {
      const peers = [...document.querySelectorAll('input[type=radio]')].filter(el => el.form === first.form && el.name === first.name)
      require(first.name && peers.length === matches.length && peers.every(el => matches.includes(el)), '单选组不唯一或不完整')
    } else require(matches.length === 1, '控件不唯一')
    require(matches.every(el => !el.matches(':disabled,[readonly]') && !el.closest('[aria-disabled=true],[aria-readonly=true]')), '控件不可编辑')
    const check = first.type === 'checkbox'
    const select = first.tagName === 'SELECT'
    if (key === 'declaration') {
      require(!forbidden.test(value) && (ai.test(value) || /^(是|否|yes|no|true|false)$/i.test(value)), '缺少明确的 AI 声明')
    }
    if (check) {
      require(key === 'declaration' && !first.indeterminate &&
        /^(是|yes|true|AI生成|AI生成内容|内容由AI生成|含有AI生成内容|使用AI生成)$/i.test(value) &&
        labels(first).some(s => names.declaration.test(s) && /生成|合成/.test(s)) &&
        !labels(first).some(s => /非|无|未|不|否|禁止|not|without/i.test(s)), '无法核对声明含义')
      return { el:first, prop:'checked', target:true, done:first.checked }
    }
    if (radio || select) {
      require(!first.multiple, '不处理多选列表')
      const options = radio ? matches : [...first.options]
      const optionLabels = el => radio ? [...el.labels].map(l => clean(l.innerText)).concat(clean(el.getAttribute('aria-label'))) : [clean(el.label)]
      const choices = options.filter(el => optionLabels(el).includes(value))
      require(choices.length === 1 && !choices[0].matches(':disabled,[hidden],optgroup[disabled] *,optgroup[hidden] *') &&
        !forbidden.test(value) && !forbidden.test(choices[0].value) && (key !== 'declaration' ||
          !options.some(o => [...optionLabels(o), o.value, o.title, o.textContent].some(s => forbidden.test(s)))), '选项缺失、受限或不唯一')
      const choice = choices[0]
      const current = radio ? matches.find(el => el.checked) : first.selectedOptions[0]
      require(!current || current === choice || (select && !current.value && /^(?:请选择(?:合集|分区|分类|可见范围)?|Select…?)?$/i.test(clean(current.label))), '已有不同选项')
      return { el:radio ? choice : first, prop:radio ? 'checked' : 'selectedIndex', target:radio ? true : choice.index, done:current === choice }
    }
    require(['shortTitle','topics'].includes(key) && !first.list && !first.matches('[role=combobox],[aria-autocomplete]') &&
      !labels(first).some(s => /回车|Enter|搜索|正文|描述|简介/i.test(s)), '需要手动编辑')
    require(!/[\r\n]/.test(value) || first.tagName === 'TEXTAREA', '控件不支持换行')
    require(!first.value || first.value === value, '已有不同内容')
    require(first.maxLength < 0 || value.length <= first.maxLength, '内容超长')
    return { el:first, prop:'value', target:value, done:first.value === value }
  }
  const results = []
  for (const key of requested) {
    const value = clean(fields[key])
    try {
      const { el, prop, target, done } = locate(key, value)
      if (!done) {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), prop).set.call(el, target)
        for (const type of ['input','change']) {
          const current = locate(key, value)
          require(current.el === el && current.done, '回读不一致')
          el.dispatchEvent(new Event(type, { bubbles:true }))
        }
        await new Promise(resolve => setTimeout(resolve, 80))
      }
      require(locate(key, value).done, '回读不一致')
      results.push({ key, state:'done', text:done ? '已有值一致' : '已补填并回读' })
    } catch (error) {
      results.push({ key, state:'warn', text:error.message || '无法安全补填' })
    }
  }
  for (const item of results) {
    if (item.state !== 'done') continue
    try { require(locate(item.key, clean(fields[item.key])).done, '最终回读不一致') }
    catch { Object.assign(item, { state:'warn', text:'最终回读未通过' }) }
  }
  return results
}
