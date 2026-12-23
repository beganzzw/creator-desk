import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { after, test } from 'node:test'
import sharp from 'sharp'
import { imageVisual } from '../scripts/wechat-image-receipt.mjs'
import { publishMaterial, wechatImageCopy } from '../publish-material.mjs'
import { avMp4 } from './fixtures/media.mjs'

const workspace = mkdtempSync(join(tmpdir(), 'wechat-images-'))
after(() => rmSync(workspace, { recursive: true, force: true }))
const previous = process.env.CREATOR_DESK_WORKSPACE
process.env.CREATOR_DESK_WORKSPACE = workspace
const { loadCatalog } = await import('../catalog.mjs')
if (previous === undefined) delete process.env.CREATOR_DESK_WORKSPACE
else process.env.CREATOR_DESK_WORKSPACE = previous
const delivery = join(workspace, '系列', '交付', '第15期_键值缓存')
const pack = join(delivery, '发布包')
const base = join(delivery, '公众号纯图片')
const originals = join(base, '独立原图')
const six = join(base, '六张图')
const draft = join(base, '发布.md')
const put = (file, data) => { mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, data) }
put(join(workspace, '自媒体工作台/data/catalog-legacy.json'), JSON.stringify({ ai: { directory: '系列', series: '系列' } }))
const id = 'ai-15-cd9eaabba1df2d40'
function scan(plan, platform = 'wechat__image_set') {
  const { data, assets } = loadCatalog(plan ? [{ workId: id, platform, ...plan }] : [])
  assert.equal(data.works.length, 1)
  const [work] = data.works
  assert.equal(work.id, id)
  return { work, channel: work.channels[platform], assets }
}
const png = i => sharp({ create: { width: 40, height: 50, channels: 3, background: { r: i * 20, g: 30, b: 10 } } }).png().toBuffer()
const file = i => join(originals, `0${i}-原图.png`)
const copy = '## 微信公众号\n标题：图片标题\n\n正文：第一段 AI 123\n\n第二段'
async function setup(count = 5, video = false) {
  rmSync(delivery, { recursive: true, force: true })
  if (video) {
    put(join(pack, '第15期_成片.mp4'), avMp4)
    put(join(pack, '发布.md'), '## 微信公众号\n标题：视频标题\n\n视频正文\n## 视频号\n视频号正文')
  }
  if (!count) return
  put(draft, copy)
  for (let i = count; i; i--) put(file(i), await png(i))
}

const real = resolve(import.meta.dirname, '../../ai知识大赏/交付')
const fixture = join(real, '策划/洞察公众号纯图片需求/第15期预期结果.json')
test('第 15 期专用文案、顺序、原图链接、指纹与回执采样', { skip: !existsSync(fixture) }, async () => {
  await setup(0, true)
  const expected = JSON.parse(readFileSync(fixture, 'utf8').replace(/^\uFEFF/, ''))
  const source = join(real, basename(delivery))
  for (const path of [expected.copyPath, ...expected.images.map(image => image.path)]) put(join(delivery, path), readFileSync(join(source, path)))
  // Exercise the current revised copy and the archived version against the same six originals.
  const current = scan().channel
  if (current.title !== expected.title) {
    assert.equal(current.title, 'AI 数到 12，还得从头算吗？')
    assert.equal(current.body, '两次都让 AI 接着数，写出来的内容一模一样。留意图里那一小列黄色格子。第二次往下写时，只有这一列需要新算。那前面的紫色格子还有用吗？')
    put(draft, `## 微信公众号\n标题：${expected.title}\n\n${expected.body}`)
    assert.notEqual(current.materialKey, scan().channel.materialKey)
  }
  const { work, channel, assets } = scan()
  assert.equal(work.id, expected.workId)
  assert.equal(channel.status, 'prepared')
  assert.deepEqual(channel.assetErrors, [])
  for (const field of ['title', 'body', 'contentType']) assert.equal(channel[field], expected[field])
  assert.equal(channel.images.length, expected.images.length)
  for (const [i, image] of channel.images.entries()) {
    assert.match(image.href, /^\/asset\/cover\./)
    const path = assets.get(image.href.slice('/asset/'.length))
    assert.ok(isAbsolute(path))
    const bytes = readFileSync(path)
    assert.equal(image.name, basename(path))
    assert.equal(image.sha256, createHash('sha256').update(bytes).digest('hex'))
    assert.equal(image.visual, await imageVisual(bytes))
    const { order, width, height, sha256 } = image
    assert.deepEqual({ order, width, height, sha256, path: relative(delivery, path).replaceAll('\\', '/') }, expected.images[i])
  }
})

test('仅图片、仅视频、双素材与文案隔离', async () => {
  await setup(5)
  const { work, channel } = scan()
  assert.equal(work.video, null)
  assert.equal(work.channels.wechat, undefined)
  assert.equal(scan({ status: 'prepared' }, 'wechat').channel, undefined)
  assert.equal(channel.status, 'prepared')
  assert.equal(channel.images.length, 5)
  assert.deepEqual(publishMaterial(work, channel), { title: '图片标题', body: '第一段 AI 123\n\n第二段', topics: '', sourceText: channel.copyText })
  await setup(0, true)
  const video = scan().work
  assert.equal(video.channels.wechat.contentType, undefined)
  await setup(8, true)
  const mixed = scan().work
  assert.deepEqual(mixed.video, video.video)
  assert.deepEqual(mixed.channels.wechat, video.channels.wechat)
  assert.equal(mixed.wechatVideo, undefined)
  assert.deepEqual(mixed.channels.channels, video.channels.channels)
  assert.equal(mixed.channels.wechat__image_set.images.length, 8)
  assert.equal(mixed.channels.wechat__image_set.status, 'prepared')
})

test('变更检测、两目录相同只取一次，不同则阻止备稿', async () => {
  await setup()
  const key = scan().channel.materialKey
  assert.match(key, /^[a-f0-9]{64}$/)
  cpSync(originals, six, { recursive: true })
  renameSync(join(six, '01-原图.png'), join(six, '01-封面.png'))
  assert.equal(scan().channel.materialKey, key)
  assert.equal(scan().channel.images.length, 5)
  put(file(2), await png(9))
  assert.match(scan().channel.assetErrors.join(), /冲突/)
  rmSync(six, { recursive: true })
  const updated = scan().channel.materialKey
  assert.notEqual(updated, key)
  put(draft, copy + '变更')
  assert.notEqual(scan().channel.materialKey, updated)
  put(draft, copy)
  const first = readFileSync(file(1))
  put(file(1), readFileSync(file(2)))
  put(file(2), first)
  assert.notEqual(scan().channel.materialKey, updated)
})

test('缺号、重号、损坏、数量、专用文案与非正文文件', async () => {
  await setup(5, true)
  for (const name of ['预览.png', '06-预览拼板.jpg', '07-视频封面.png', '08-文章插图.png', '09-脚本.js', '10-压缩.zip', '子目录/06.png']) put(join(originals, name), 'ignore')
  assert.equal(scan().channel.status, 'prepared')
  const invalid = pattern => {
    const { work, channel } = scan({ status: 'prepared' })
    assert.equal(channel.status, 'pending')
    assert.equal(channel.contentType, 'image_set')
    assert.match(channel.assetErrors.join(), pattern)
    assert.equal(work.channels.channels.status, 'prepared')
  }
  put(draft, copy + '，翻完这 6 张图。')
  invalid(/6 张/)
  put(draft, copy + '，共六张图。')
  invalid(/6 张/)
  put(draft, copy + '，第 2 张图展示计算过程。')
  assert.equal(scan().channel.status, 'prepared')
  put(draft, copy)
  rmSync(file(3))
  invalid(/缺少编号 03/)
  put(file(3), (await png(3)).subarray(0, 45))
  invalid(/03-原图.png 无法解码/)
  put(file(3), await png(3))
  put(join(originals, '02-重复.png'), await png(9))
  invalid(/02 重复/)
  rmSync(join(originals, '02-重复.png'))
  rmSync(draft)
  invalid(/发布.md/)
  put(draft, '## 视频号\n标题：误用\n视频稿')
  invalid(/标题/)
  put(draft, '## 微信公众号\n标题：只有标题')
  invalid(/正文/)
  assert.equal(publishMaterial(scan().work, scan().channel).body, '')
})

test('拒绝原图目录跳转、文案和图片硬链接', async () => {
  await setup()
  const outside = join(workspace, '其他期')
  renameSync(originals, outside)
  symlinkSync(outside, originals, 'junction')
  assert.match(scan().channel.assetErrors.join(), /独立原图/)
  rmSync(originals)
  renameSync(outside, originals)
  linkSync(file(1), join(workspace, 'extra.png'))
  linkSync(draft, join(workspace, 'extra.md'))
  const { channel } = scan()
  assert.match(channel.assetErrors.join(), /01-原图/)
  assert.equal(channel.title, '')
  assert.ok(!channel.images.some(image => image.order === 1))
})

test('历史视频回执与本地覆盖保留，图片计划保持图片类型', async () => {
  await setup(5, true)
  for (const status of ['published', 'review', 'queued', 'uploaded']) {
    const { channel, work } = scan({ status, account: '测试', receiptEvidence: '视频证据' }, 'wechat')
    assert.equal(work.channels.wechat__image_set.status, 'prepared')
    assert.equal(work.channels.wechat__image_set.receiptEvidence, undefined)
    assert.equal(channel.status, status)
    assert.equal(channel.receiptEvidence, '视频证据')
    assert.match(channel.copyText, /视频正文/)
    assert.equal(channel.images, undefined)
    const imagePlan = scan({ status, contentType: 'image_set' })
    assert.equal(imagePlan.channel.images.length, 5)
    assert.equal(imagePlan.channel.status, status)
    assert.equal(imagePlan.work.channels.wechat.status, 'prepared')
  }
  const planned = scan({ status: 'planned', scheduledAt: '2027-01-02T12:00' }).channel
  assert.equal(planned.scheduledAt, '2027-01-02T12:00')
  assert.equal(planned.status, 'planned')
  for (const [label, status] of [['已发布', 'published'], ['审核中', 'review'], ['已提交', 'uploaded']]) {
    put(join(pack, '发布记录.json'), JSON.stringify({ title: '记录', platforms: { 微信公众号: { status: label, account: '原账户', body: '历史正文' } } }))
    const { channel, work } = scan(null, 'wechat')
    assert.equal(work.channels.wechat__image_set.status, 'prepared')
    assert.equal(channel.status, status)
    assert.equal(channel.body, '历史正文')
    assert.equal(channel.account, '原账户')
    assert.equal(channel.images, undefined)
  }
})

test('图片回执保存提交版本，不能掩盖原图变更或删除', async () => {
  await setup(5, true)
  const plan = { contentType: 'image_set', status: 'published', materialKey: scan().channel.materialKey }
  put(file(2), await png(8))
  const { channel } = scan(plan)
  assert.equal(channel.submittedMaterialKey, plan.materialKey)
  assert.notEqual(channel.materialKey, plan.materialKey)
  assert.equal(channel.status, 'published')
  rmSync(base, { recursive: true })
  const removed = scan(plan).channel
  assert.equal(removed.materialKey, '')
  assert.equal(removed.status, 'published')
  assert.equal(removed.copyText, '')
  assert.match(removed.assetErrors.join(), /缺少/)
})

test('专用文案剥离分节、标注和制作说明，拒绝 HTML、路径和歧义', () => {
  const markdown = '## 微信公众号\r\n**标题：** 测试\r\n**正文**：AI 123\r\n\r\n正文段落\r\n制作备注：不公开\r\n## 微信视频号\r\n视频稿'
  assert.equal(wechatImageCopy(markdown).body, 'AI 123\n\n正文段落')
  for (const value of ['<p>文章</p>', 'D:/原图/01.png', '独立原图/01.png']) assert.equal(wechatImageCopy(copy + value).body, '')
  assert.equal(wechatImageCopy(copy + '\n' + copy).body, '')
})

test('native gallery boundaries and duplicate cover bytes block preparation', async () => {
  await setup(5)
  put(file(5),readFileSync(file(1)))
  assert.match(scan().channel.assetErrors.join(),/原图内容重复/)
  put(file(5),await png(5))
  put(draft,`## 微信公众号\n标题：${'字'.repeat(21)}\n\n正文：${'图'.repeat(1001)}`)
  assert.match(scan().channel.assetErrors.join(),/20 字.*1000 字/)
  put(draft,copy)
  for(let i=6;i<=21;i++) put(join(originals,`${String(i).padStart(2,'0')}-原图.png`),await png(i%12))
  assert.match(scan().channel.assetErrors.join(),/最多 20 张/)
})
