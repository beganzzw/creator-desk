import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import sharp from 'sharp'
import { imageDetails, freezeImages, imageFilesProblem } from '../agent/image-set.mjs'
import { avMp4 } from './fixtures/media.mjs'

const root = mkdtempSync(join(tmpdir(), 'content-catalog-'))
after(() => rmSync(root, { recursive: true, force: true }))
const previous = process.env.CREATOR_DESK_WORKSPACE
process.env.CREATOR_DESK_WORKSPACE = root
const { loadCatalog, platforms } = await import('../catalog.mjs')
if (previous == null) delete process.env.CREATOR_DESK_WORKSPACE
else process.env.CREATOR_DESK_WORKSPACE = previous
const dir = join(root, '系列/交付/作品')
const put = (path, data) => {
  const file = join(dir, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, data)
}
const png = background => sharp({ create: { width: 40, height: 50, channels: 3, background } }).png().toBuffer()
const red = await png('red'), blue = await png('blue'), green = await png('green')
const imageIds = ['douyin', 'xhs', 'channels', 'wechat', 'bilibili', 'kuaishou', 'youtube', 'zhihu']
const articleIds = ['wechat', 'xhs', 'bilibili', 'zhihu']
const scan = (...plans) => {
  const { data, assets } = loadCatalog(plans)
  assert.equal(data.works.length, 1)
  const [work] = data.works
  return { work, channels: work.channels, assets, data }
}
beforeEach(() => rmSync(dir, { recursive: true, force: true }))

test('原平台保持原样，图文和文章按支持范围追加，纯素材作品与后加的视频共用 ID', () => {
  put('图文/共享/发布.md', '标题：共享图组\n正文：图组正文')
  put('图文/共享/原图/02.png', blue)
  put('图文/共享/原图/01.png', red)
  put('文章/文章.md', '# 共享文章\n\n第一段\n\n## 小节\n\n最后一段')
  const { data, work, channels, assets } = scan()
  assert.deepEqual(data.platforms.slice(0, 9), platforms)
  assert.equal(data.platforms.length, 21)
  assert.equal(work.video, null)
  assert.equal(channels.wechat, undefined)
  assert.equal(Object.keys(channels).length, 12)
  for (const [type, ids] of [['image_set', imageIds], ['article', articleIds]]) {
    for (const basePlatform of ids) {
      const id = `${basePlatform}__${type}`
      const platform = data.platforms.find(item => item.id === id)
      assert.deepEqual(platform, { id, name: platform.name, basePlatform, contentType: type })
      const channel = channels[id]
      assert.equal(channel.contentType, type)
      assert.equal(channel.status, 'prepared')
      assert.match(channel.materialKey, /^[a-f0-9]{64}$/)
      if (type === 'article') {
        assert.match(channel.body, /## 小节\n\n最后一段$/)
        continue
      }
      const details = imageDetails({ work, channel, platform, assets, resolveFile: path => path })
      assert.equal(details.materialError, '')
      assert.equal(imageFilesProblem(details), '')
      assert.deepEqual(freezeImages(details).imageSet.images.map(image => image.name), ['01.png', '02.png'])
    }
  }
  put('发布包/成片.mp4', avMp4)
  put('微信公众号发布文案.md', '视频文案')
  const mixed = scan().work
  assert.equal(mixed.id, work.id)
  assert.equal(mixed.channels.wechat.copyText, '视频文案')
  assert.equal(mixed.channels.wechat__image_set.title, '共享图组')
  assert.equal(mixed.channels.wechat__article.title, '共享文章')
})

test('平台分节、专用文案和专用原图独立选择，坏稿与空目录不得回退', () => {
  put('图文/发布.md', '## 抖音\n标题：抖音\n正文：抖音正文\n## 小红书\n标题：小红书\n正文：小红书正文')
  put('图文/独立原图/01.png', red)
  put('图文/小红书/原图/01.png', blue)
  put('图文/YouTube.md', '# 社区\n社区正文')
  put('文章/知乎/文章.md', '# 专栏\n专栏正文')
  const { channels } = scan()
  assert.deepEqual(Object.keys(channels).sort(), ['douyin__image_set', 'xhs__image_set', 'youtube__image_set', 'zhihu__article'])
  assert.equal(channels.xhs__image_set.body, '小红书正文')
  assert.equal(channels.youtube__image_set.title, '社区')
  assert.equal(channels.zhihu__article.body, '专栏正文')
  assert.notEqual(channels.douyin__image_set.images[0].sha256, channels.xhs__image_set.images[0].sha256)
  put('图文/小红书/发布.md', '')
  put('图文/抖音/原图/03.png', blue)
  put('图文/YouTube/图片/预览.png', red)
  for (const id of ['douyin', 'xhs', 'youtube']) {
    const channel = scan().channels[`${id}__image_set`]
    assert.equal(channel.status, 'pending')
    assert.ok(channel.assetErrors.length)
    assert.equal(channel.materialKey, '')
  }
})

test('文章按引用顺序取图，缺失和越界阻断，提交指纹及计划与其他渠道隔离', () => {
  put('图文/xhs/发布.md', '标题：图片\n正文：正文')
  put('图文/xhs/01.png', red)
  put('文章/xhs/正文.md', '# 正文标题\n![蓝](蓝.png)\n![红](插图/红.png)')
  put('文章/xhs/蓝.png', blue)
  put('文章/xhs/插图/红.png', red)
  put('文章/xhs/01-预览.png', red)
  const { work, channels } = scan()
  const article = channels.xhs__article
  assert.equal(article.status, 'prepared')
  assert.deepEqual(article.images.map(item => item.name), ['蓝.png', '红.png'])
  const plan = { workId: work.id, platform: 'xhs__article', status: 'published', title: '旧标题', body: '旧稿', materialKey: article.materialKey, images: article.images, assetErrors: [] }
  put('文章/xhs/蓝.png', green)
  const updated = scan(plan).channels
  assert.notEqual(updated.xhs__article.materialKey, article.materialKey)
  assert.equal(updated.xhs__article.submittedMaterialKey, article.materialKey)
  assert.equal(updated.xhs__article.title, '正文标题')
  assert.equal(updated.xhs__image_set.status, 'prepared')
  for (const ref of ['缺失.png', '../../图文/xhs/01.png', 'https://example.org/a.png']) {
    put('文章/xhs/正文.md', `# 新标题\n![图](${ref})`)
    const invalid = scan({ ...plan, status: 'prepared' }).channels.xhs__article
    assert.equal(invalid.status, 'pending')
    assert.ok(invalid.assetErrors.length)
    assert.equal(invalid.materialKey, '')
  }
  rmSync(join(dir, '文章'), { recursive: true })
  const missing = scan(plan).channels.xhs__article
  assert.equal(missing.status, 'published')
  assert.equal(missing.contentType, 'article')
  assert.equal(missing.body, '')
  assert.deepEqual(missing.images, [])
  assert.match(missing.assetErrors.join(), /缺少/)
})

test('旧公众号专用稿优先于共享稿，其他平台可共用插图，残缺的专用插图不能混入共享版', () => {
  put('公众号纯图片/发布.md', '## 微信公众号\n标题：旧版贴图\n正文：专用原稿')
  put('公众号纯图片/六张图/01.png', red)
  put('图文/共享/发布.md', '# 通用图片\n通用说明')
  put('图文/共享/01.png', blue)
  put('公众号图文/图文.md', '# 公众号文章\n专用正文')
  put('文章/共享/文章.md', '# 通用文章\n![一](一.png)\n![二](二.png)')
  put('文章/共享/一.png', red)
  put('文章/共享/二.png', blue)
  put('文章/知乎/文章.md', '# 知乎稿\n![一](一.png)')
  put('文章/小红书/一.png', green)
  const { channels } = scan()
  assert.equal(channels.wechat__image_set.title, '旧版贴图')
  assert.equal(channels.wechat__article.title, '公众号文章')
  assert.equal(channels.zhihu__image_set.title, '通用图片')
  assert.equal(channels.zhihu__article.images.length, 1)
  assert.equal(channels.bilibili__article.images.length, 2)
  assert.equal(channels.xhs__article.status, 'pending')
  assert.equal(channels.xhs__article.materialKey, '')
})

test('纯文章：首图与通用候选独立于插图，旧计划不覆盖，备份和预览不收录', () => {
  put('公众号图文/图文.md', '# 一篇随笔\n![二](02.png)\n![一](01.png)')
  put('公众号图文/01.png', red)
  put('公众号图文/02.png', blue)
  for (const path of ['封面原图/封面.png','公众号图文/cover_16x9-preview.png','封面_联系表.png','封面拼板.png']) put(path, green)
  const original = scan().channels.wechat__article
  assert.equal(original.cover, null)
  put('cover_4x3.png', blue)
  put('封面.png', red)
  assert.equal(scan().work.cover.name, '封面.png')
  put('封面_900x383.png', green)
  const {work, channels, assets, data} = scan({workId:scan().work.id,platform:'wechat__article',status:'prepared',cover:{href:'stale'},covers:[]})
  const channel = channels.wechat__article
  assert.deepEqual(channel.covers.map(c=>c.name), ['封面_900x383.png','封面.png','cover_4x3.png'])
  assert.deepEqual(work.cover, channel.cover)
  assert.deepEqual(work.covers, channel.covers.slice(1))
  assert.equal(channel.materialKey, original.materialKey)
  assert.deepEqual(channel.images, original.images)
  const details = imageDetails({work,channel,platform:data.platforms.find(p=>p.id==='wechat__article'),assets,resolveFile:p=>p})
  assert.deepEqual(details.images.map(i=>i.name), ['02.png','01.png'])
  assert.deepEqual(details.assets.map(i=>i.role), ['image','image'])
  assert.equal(freezeImages(details).imageSet.images.length, 2)
  assert.equal(details.channel.cover.name, '封面_900x383.png')
})

test('专用目录优先共享、共享优先根；同名不同层允许，视频已有封面不变', async () => {
  put('文章/微信公众号/文章.md', '# 文章\n纯文本')
  put('封面_900x383.png', red)
  put('文章/共享/cover_235x100.webp', await sharp(blue).webp().toBuffer())
  put('文章/封面-3x4.png', red)
  assert.equal(scan().work.cover.name, 'cover_235x100.webp')
  put('文章/微信公众号/cover_4x3.jpeg', await sharp(green).jpeg().toBuffer())
  assert.equal(scan().work.cover.name, 'cover_4x3.jpeg')
  put('文章/微信公众号/cover_900x383.jpg', await sharp(red).jpeg().toBuffer())
  put('成片.mp4', avMp4)
  put('cover_16x9.png', blue)
  const {work,channels,assets}=scan()
  assert.equal(assets.get(work.cover.href.slice(7)),join(dir,'cover_16x9.png'))
  assert.equal(channels.wechat__article.cover.name,'cover_900x383.jpg')
  assert.deepEqual(channels.wechat__article.images,[])
})

test('公众号独立目录可回退共享封面，不因只有封面而产生其他渠道',()=>{
  put('微信公众号文章/文章.md','# 文章\n没有插图')
  put('文章/通用/封面-4x3.png',red)
  put('文章/共享/cover_16x9.png',blue)
  const {work,channels}=scan()
  assert.equal(work.cover.name,'cover_16x9.png')
  assert.deepEqual(Object.keys(channels),['wechat__article'])
})

test('损坏、越界封面报错，不注册危险资源，不污染正文',()=>{
  put('公众号图文/图文.md','# 标题\n正文')
  put('封面.png',red.subarray(0,28))
  const broken=scan().channels.wechat__article
  assert.equal(broken.status,'pending');assert.match(broken.assetErrors.join(),/封面/);assert.equal(broken.cover,null)
  rmSync(join(dir,'封面.png'))
  put('../../外部/cover.png',green)
  symlinkSync(join(root,'系列/外部'),join(dir,'文章'),process.platform==='win32'?'junction':'dir')
  const {work,channels,assets}=scan()
  assert.equal(work.cover,null);assert.match(channels.wechat__article.assetErrors.join(),/不安全/)
  assert.ok(![...assets.values()].some(path=>path.includes('外部')))
})

test('纯图组无独立封面时只用有序首图展示，有独立封面不改变图组',()=>{
  put('图文/小红书/发布.md','# 图组\n说明');put('图文/小红书/02.png',blue);put('图文/小红书/01.png',red)
  const a=scan().work,group=a.channels.xhs__image_set
  assert.equal(a.cover.href,group.images[0].href)
  put('封面.png',green)
  const b=scan().work
  assert.equal(b.cover.name,'封面.png');assert.deepEqual(b.channels.xhs__image_set,group)
})

const real = resolve(import.meta.dirname, '../../ai知识大赏/交付')
test('真实第 13、15 期兼容两套原图目录，第 15 期文章保留小节、引用及两张插图', { skip: !existsSync(join(real, '第15期_键值缓存/公众号图文/图文.md')) }, () => {
  put('../../../自媒体工作台/data/catalog-legacy.json', JSON.stringify({ ai: { directory: 'AI', series: 'AI' } }))
  for (const name of ['第13期_上下文学习', '第15期_键值缓存']) {
    const target = join(root, 'AI/交付', name)
    for (const folder of ['公众号纯图片', '公众号图文']) {
      const from = join(real, name, folder)
      if (existsSync(from)) cpSync(from, join(target, folder), { recursive: true, filter: path => !/\.(zip|html|py|mjs|cjs)$/.test(path) })
    }
  }
  const { data } = loadCatalog([])
  assert.equal(data.works.length, 2)
  for (const { episode, channels } of data.works) {
    assert.equal(channels.wechat, undefined)
    assert.equal(channels.wechat__image_set.images.length, episode === '13' ? 7 : 6)
    assert.equal(channels.wechat__image_set.status, 'prepared')
    if (episode === '13') assert.equal(channels.wechat__article, undefined)
    else {
      assert.equal(channels.wechat__article.status, 'prepared')
      assert.match(channels.wechat__article.body, /## 参考资料/)
      assert.deepEqual(channels.wechat__article.images.map(item => item.name), ['01-八次续写.png', '02-只新增一列.png'])
    }
  }
})
