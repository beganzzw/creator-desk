// Ego nodejs, after CLI checkpoint-page. Never open, claim, switch, close or hand off a tab.
import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, relative } from 'node:path'
import { basePlatform, contentKind } from '../content-key.mjs'
import { validAccountBinding } from '../account-bindings.mjs'
import { imageReadbackProblem } from '../agent/image-set.mjs'

const digest = value => createHash('sha256').update(value).digest('hex')
const attempts = new URL('../data/wechat-image-attempts/', import.meta.url)
const fileInput = '.image-selector .js_upload_btn_container input[type=file]'
const titleInput = '.title-editor__input .ProseMirror[contenteditable=true]'
const bodyInput = '.share-text__input .ProseMirror[contenteditable=true]'
const ai = '含AI生成内容'
class Stop extends Error {}
function check(ok, reason) { if (!ok) throw new Stop(reason) }

// Standalone Page.evaluate callback. Neither the settings URL nor its HTML leaves the page.
export async function inspectWechatEditor({ fileInput, titleInput, bodyInput }) {
  const query = new URLSearchParams(location.search)
  const fields = { t: 'media/appmsg_edit_v2', action: 'edit', type: '77' }
  if (location.origin !== 'https://mp.weixin.qq.com' || location.pathname !== '/cgi-bin/appmsg' ||
      Object.entries(fields).some(([k, v]) => query.getAll(k).length !== 1 || query.get(k) !== v)) return null
  const settings = [...document.links].find(a => {
    const u = new URL(a.href)
    return u.origin === location.origin && u.pathname === '/cgi-bin/settingpage' &&
      u.searchParams.get('action') === 'index' && u.searchParams.get('t') === 'setting/index'
  })
  const uin = String(window.wx?.uin)
  if (!settings || !/^[1-9]\d+$/.test(uin)) return null
  const response = await fetch(settings.href, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000) })
  if (!response.ok) return null
  const html = await response.text()
  const ids = [...html.matchAll(/\boriginal_username\s*:\s*['"](gh_[\w-]+)['"]/g)]
  const uins = [...html.matchAll(/\buin\s*:\s*['"](\d+)['"]/g)]
  if (ids.length !== 1 || !uins.length || uins.some(m => m[1] !== uin) || String(window.wx.uin) !== uin) return null
  const one = selector => {
    const nodes = document.querySelectorAll(selector)
    return nodes.length === 1 ? nodes[0] : null
  }
  const visible = node => node?.getClientRects().length && getComputedStyle(node).visibility === 'visible'
  const root = one('.image-selector'), vm = root?.__vue__
  const read = selector => {
    const el = one(selector), doc = el?.pmViewDesc?.node
    return visible(el) && doc ? doc.textBetween(0, doc.content.size, '\n', '\n') : null
  }
  const declaration = one('#js_claim_source_area .js_claim_source_selected')
  const empty = one('#js_claim_source_area .lbl_content_desc_default')
  if (!visible(root) || !declaration || vm?.modifyMode || vm?.isUploadError || !Array.isArray(vm?.innerList) ||
      [...document.querySelectorAll('.weui-desktop-dialog')].some(el => visible(el) && !el.innerText.includes('创作来源'))) return null
  const tiles = [...root.querySelectorAll('.image-selector__bottom-list-item')]
  const images = vm.innerList.map((item, index) => {
    const tile = tiles[index], saved = vm.list?.[index]
    const src = tile?.style.backgroundImage.match(/^url\(["']?(.+?)["']?\)$/)?.[1]
    if (!src || !visible(tile) || item.loading || item.deleted || item.modified || item.url !== src ||
        saved?.url !== src || String(saved.file_id) !== String(item.file_id)) return null
    const url = new URL(src, location.href)
    return { id: String(item.file_id), width: item.width, height: item.height, source: url.origin + url.pathname }
  })
  if (tiles.length !== images.length || vm.list?.length !== images.length || images.includes(null)) return null
  const input = one(fileInput)
  return {
    nativeId: ids[0][1], images, title: read(titleInput), body: read(bodyInput),
    fresh: query.get('isNew') === '1' && !query.get('appmsgid') && !query.get('appmsg_id'),
    available: vm.maxSelect, accepts: input && !input.disabled ? vm.uploadExtensions.split(',') : [], maxBytes: vm.uploadMaxSize,
    declaration: visible(declaration) ? declaration.innerText.trim() : visible(empty) && empty.innerText.trim() === '未添加' ? '' : null,
    aiOption: window.wx.cgiData?.claim_source_list?.list?.some(x => x.claim_source_type === 1 && x.claim_source === '含AI生成内容')
  }
}

async function currentTask(taskId, page) {
  const res = await fetch(`http://127.0.0.1:8789/api/agent/tasks/${encodeURIComponent(taskId)}`, {
    redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000)
  })
  check(res.ok, '无法读取工作台任务')
  const { task } = await res.json()
  const r = task?.result, d = task?.details, binding = r?.accountBinding, set = r?.imageSet
  check(task?.id === taskId && basePlatform(task.platform) === 'wechat' &&
    (task.platform === 'wechat' || contentKind(task.platform) === 'image_set') && (!d?.platform?.id || d.platform.id === 'wechat') && task.status === 'running' && !task.materialChanged &&
    d?.contentType === 'image_set' && r?.contentType === 'image_set' && !d.blocked && !d.materialError && !r.receipt && !r.manualPublished,
  '任务未运行、被阻止或不是公众号图片组')
  check(validAccountBinding(binding, 'wechat') && r.expectedAccount === binding.account && r.sessionVerifiedAt &&
    r.sessionIdentity?.nativeId === binding.nativeId && r.sessionIdentity.nativeType === binding.nativeType,
  '未绑定或未核实公众号原始身份')
  check(Number.isSafeInteger(r.taskSpaceId) && r.taskSpaceId > 0 && /^p\d+$/.test(r.pageLabel) &&
    r.pageCheckpoint?.taskSpaceId === r.taskSpaceId && r.pageCheckpoint.pageLabel === r.pageLabel &&
    page.spaceId === r.taskSpaceId && page.label === r.pageLabel, '须先 checkpoint-page 并沿用原空间原标签')
  const space = (await globalThis.listTaskSpaces()).find(s => s.id === page.spaceId)
  check(space?.ownership === 'agent' && space.profileId === binding.profileId &&
    (space.name === `风筝发布 ${taskId}` || space.name?.startsWith(`风筝发布 ${taskId} `) ||
     space.name === `洞察发布 ${taskId}` || space.name?.startsWith(`洞察发布 ${taskId} `)), '原空间归属、控制权或登录环境不符')
  check(Array.isArray(d.images) && d.images.length > 0 && d.images.length <= 20 && set?.images?.length === d.images.length &&
    typeof set.title === 'string' && set.title.trim() && set.title.length <= 20 && !/[\r\n]/.test(set.title) &&
    typeof set.body === 'string' && set.body.trim() && set.body.length <= 1000 &&
    set.title === d.materials?.title && set.body === d.materials.body, '图片数量或专用标题、描述不符')
  const hashes = new Set()
  for (const [i, image] of d.images.entries()) {
    check(image.order === i + 1 && /^[a-f0-9]{64}$/.test(image.sha256) && !hashes.has(image.sha256) &&
      ['order','name','href','width','height','sha256'].every(k => set.images[i]?.[k] === image[k]) &&
      [image.width, image.height].every(n => Number.isSafeInteger(n) && n > 0) && image.href?.startsWith('/asset/') &&
      isAbsolute(image.path) && basename(image.path) === image.name && /\.(png|jpe?g|webp)$/i.test(image.name) &&
      image.name.match(/^\d+/)?.[0] === String(i + 1).padStart(2, '0'), '原图重复、顺序或路径不符')
    hashes.add(image.sha256)
  }
  const key = digest(JSON.stringify(['image_set', set.title, set.body, d.images.map(x => [x.order, x.sha256])]))
  check(key === set.materialKey && key === d.materialKey && (!r.preparationKey || key === r.preparationKey), '素材指纹不符')
  return task
}

async function verifyFile(image, maxBytes) {
  const info = await stat(image.path)
  check(info.isFile() && !relative(image.path, await realpath(image.path)) && info.size > 0 && info.size <= maxBytes &&
    digest(await readFile(image.path)) === image.sha256, `第 ${image.order} 张原图已变更或超限`)
}

// Serialize selection. A completed native file ID is attributable only to the single
// original just selected, and only if every previously observed tile is unchanged.
function orderedHashes(rows, records) {
  check(rows.length === records.length && rows.every((row, i) => row.id === records[i].id &&
    digest(row.source) === records[i].source && row.width === records[i].width && row.height === records[i].height),
  '首图、顺序、数量或图片来源改变')
  return rows.map((_, i) => records[i].sha256)
}

async function declareAI(page, guard) {
  await page.click('#js_claim_source_area .js_claim_source_desc')
  await page.waitForFunction(() => [...document.querySelectorAll('.weui-desktop-dialog')].some(el =>
    el.getClientRects().length && el.innerText.includes('含AI生成内容')), undefined, { timeout: 5000 })
  // Only the source dialog may be confirmed. No generic page-level confirmation.
  for (const confirm of [false, true]) {
    await guard()
    const ok = await page.evaluate(confirm => {
      const dialogs = [...document.querySelectorAll('.weui-desktop-dialog')].filter(el => el.getClientRects().length)
      const dialog = dialogs[0]
      if (dialogs.length !== 1 || !/创作来源/.test(dialog.innerText) || /发表|发布|提交|保存为草稿/.test(dialog.innerText)) return false
      const options = [...dialog.querySelectorAll('label')].filter(el => el.innerText.trim() === '含AI生成内容')
      if (options.length !== 1) return false
      if (!confirm) { options[0].click(); return true }
      if (!options[0].querySelector('input:checked') || dialog.querySelectorAll('input:checked').length !== 1) return false
      const buttons = [...dialog.querySelectorAll('button')].filter(el => el.innerText.trim() === '确定' && !el.disabled && !el.form)
      if (buttons.length !== 1) return false
      buttons[0].click()
      return true
    }, confirm)
    check(ok, '无法安全确认创作来源')
  }
}

// resume defaults to read-only. The caller must explicitly authorize the first pass
// and supply the applicable declaration. Errors go to CLI await-login --reason images.
export async function fillWechatImages({ taskId, page, readbackPath, declaration, resume = true }) {
  try {
    check(typeof taskId === 'string' && /^[\w-]{1,80}$/.test(taskId) && page && typeof resume === 'boolean', '任务参数无效')
    check(!readbackPath || (isAbsolute(readbackPath) && /\.json$/i.test(readbackPath)), '回读文件须为绝对 JSON 路径')
    const task = await currentTask(taskId, page), { result: r, details: d } = task
    const binding = r.accountBinding, set = r.imageSet
    const recovery = x => Boolean(x.resumeAfterLogin || x.resumeFromPage || x.resumeFromCheckpoint || x.recoveryDraftOnly ||
      x.firstUploadAttempted || x.imageReadback || x.priorUploadEvidence || x.preparedMaterials)
    const readOnly = resume || recovery(r)
    const signature = t => digest(JSON.stringify([t.id, t.workId, t.result.accountBinding, t.result.pageCheckpoint,
      t.result.imageSet, t.details.images.map(x => x.path)]))
    const key = signature(task)
    const guard = async () => {
      const fresh = await currentTask(taskId, page)
      check(signature(fresh) === key && (readOnly || !recovery(fresh.result)), '任务或授权状态已变更')
      const state = await page.evaluate(inspectWechatEditor, { fileInput, titleInput, bodyInput })
      check(state && state.nativeId === binding.nativeId, '贴图入口、上传状态或公众号原始 ID 无法确认')
      return state
    }
    let state = await guard()
    for (const image of d.images) await verifyFile(image, Math.min(104857600, state.maxBytes))
    const marker = new URL(`${digest(taskId)}.json`, attempts)
    const ledger = new URL(`${digest(taskId)}.complete.json`, attempts)
    let records = []
    if (readOnly) {
      const saved = await readFile(ledger, 'utf8').then(JSON.parse).catch(() => null)
      check(saved?.key === key && saved.records.length === d.images.length, '缺少完整上传记录，恢复禁止追加')
      records = saved.records
    } else {
      check(state.fresh && !state.images.length && state.title === '' && state.body === '' && state.declaration === '' &&
        state.available >= d.images.length && state.aiOption && declaration === ai &&
        d.images.every(image => state.accepts.includes(image.name.split('.').pop().toLowerCase())), '表单非空、格式超限或创作来源未核实')
      // Exclusive and durable even on timeout/crash. Never clear this fence on error.
      await mkdir(attempts, { recursive: true })
      await writeFile(marker, JSON.stringify({ key }), { flag: 'wx', mode: 0o600 }).catch(() => { throw new Stop('任务已有上传尝试或无法独占记录') })
      for (const image of d.images) {
        state = await guard()
        orderedHashes(state.images, records)
        check(state.fresh && state.title === '' && state.body === '' && state.declaration === '' && state.available > 0 &&
          state.accepts.includes(image.name.split('.').pop().toLowerCase()), '上传期间表单改变')
        await verifyFile(image, state.maxBytes)
        const receipt = await page.setInputFiles(fileInput, [image.path])
        check(!receipt?.dialog && !receipt?.popups?.length, '上传遇到弹窗')
        await page.waitForFunction(count => {
          const v = document.querySelector('.image-selector')?.__vue__
          return !v || v.isUploadError || v.innerList.length > count || (v.innerList.length === count &&
            v.list?.length === count && v.innerList.every(i => !i.loading && i.url && i.file_id))
        }, image.order, { timeout: 90000 })
        state = await guard()
        await verifyFile(image, state.maxBytes)
        const row = state.images.at(-1)
        orderedHashes(state.images.slice(0, -1), records)
        check(row && /^[1-9]\d*$/.test(row.id) && row.width === image.width && row.height === image.height &&
          /^https:\/\/mmbiz(?:-[a-z0-9-]+)?\.qpic\.cn\/.+/.test(row.source) &&
          !records.some(x => x.id === row.id || x.source === digest(row.source)), '新图未完成、重复或尺寸不符')
        records.push({ ...row, source: digest(row.source), sha256: image.sha256 })
      }
      await writeFile(ledger, JSON.stringify({ key, records }), { flag: 'wx', mode: 0o600 })
      for (const [field, selector] of [['title', titleInput], ['body', bodyInput]]) {
        state = await guard()
        orderedHashes(state.images, records)
        check(state[field] === '' && state.declaration === '' && (field === 'title' ? state.body === '' : state.title === set.title), '文案发生变化')
        await page.fill(selector, set[field])
      }
      state = await guard()
      orderedHashes(state.images, records)
      check(state.title === set.title && state.body === set.body && state.declaration === '' && state.aiOption, '标题、描述或声明不符')
      await declareAI(page, async () => {
        const editor = await guard()
        orderedHashes(editor.images, records)
        check(editor.title === set.title && editor.body === set.body, '声明期间文案改变')
      })
    }
    for (const image of d.images) await verifyFile(image, state.maxBytes)
    state = await guard()
    check(state.declaration === ai && (!declaration || state.declaration === declaration), '创作来源未核实')
    const report = { materialKey: set.materialKey, title: state.title, body: state.body,
      orderedHashes: orderedHashes(state.images, records), declaration: state.declaration }
    const problem = imageReadbackProblem(r, report)
    check(!problem, problem)
    if (readbackPath) await writeFile(readbackPath, JSON.stringify(report), { flag: 'wx', mode: 0o600 })
    return report
  } catch (error) {
    // Ego exceptions can contain signed page URLs. Never propagate them into task notes.
    if (error instanceof Stop) throw error
    throw new Stop('公众号图片核验或读写失败，保留原页，禁止重试上传')
  }
}
