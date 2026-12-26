import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, linkSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import sharp from 'sharp'
import { inspectMaterial, registerMaterial, materialLabels } from '../material-files.mjs'
import { emptyMaterialPaths, materialKinds, migratePlatformMaterials } from '../platform-materials.mjs'
import { verifyDelivery } from '../storage/project-delivery.mjs'

const digest = value => createHash('sha256').update(value).digest('hex')
const material = (paths, links = {}) => ({ video: null, cover: null, copy: null, ...links, paths: { ...emptyMaterialPaths, ...paths } })

function loadPlatformMaterials(db, root, catalog, platforms) {
  const works = new Map(catalog.data.works.map(work => [work.id, work]))
  const names = new Map(platforms.filter(p => p.id !== 'stickers').map(p => [p.id, p.name]))
  for (const work of works.values()) work.platformMaterials = {}
  for (const { work_id, platform, paths } of db.prepare('SELECT work_id, platform, paths FROM work_platform_materials').all()) {
    const work = works.get(work_id)
    if (!work || !names.has(platform)) continue
    const record = material(JSON.parse(paths))
    if (!materialKinds.some(kind => record.paths[kind])) continue
    for (const kind of materialKinds) {
      const checked = inspectMaterial(root, record.paths[kind], kind)
      if (checked) record[kind] = registerMaterial(catalog.assets, checked.path, kind, names.get(platform) + materialLabels[kind])
    }
    work.platformMaterials[platform] = record
  }
}

async function fixture(t) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'desk-delivery-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const file = name => join(root, name)
  const assets = new Map(), works = []
  const row = { workIds: ['国内', '海外'], removal: { roots: ['工程/work', '工程/assets'], keep: ['国内', '海外'] } }
  const catalog = { assets, data: { works } }
  function link(name) {
    const id = Buffer.from(name).toString('base64url')
    assets.set(id, file(name))
    return { href: '/asset/' + id }
  }
  for (const dir of [...row.removal.roots, ...row.removal.keep, '国内/附录']) mkdirSync(file(dir), { recursive: true })
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=blue:s=64x64:d=0.3', '-c:v', 'mpeg4', file('国内/v.mp4')])
  await sharp({ create: { width: 10, height: 10, channels: 3, background: 'blue' } }).png().toFile(file('国内/c.png'))
  for (const id of row.workIds) {
    if (id === '海外') for (const name of ['v.mp4', 'c.png']) copyFileSync(file(`国内/${name}`), file(`海外/${name}`))
    const copyText = '标题：发布标题\n正文：公开正文'
    writeFileSync(file(`${id}/文案.md`), copyText)
    works.push({ id, title: id, video: link(`${id}/v.mp4`), cover: link(`${id}/c.png`), copy: link(`${id}/文案.md`),
      platformMaterials: {}, channels: { [id === '国内' ? 'douyin' : 'youtube']: { status: 'prepared', copyText } } })
  }
  writeFileSync(file('国内/附录/记录'), '甲')
  return { root, file, link, works, row, assets, catalog, verify: () => verifyDelivery({ root, row, catalog }) }
}

test('无独立封面仅匹配已核实的历史成片、渠道、回执和哈希，不能掩盖缺档', async t => {
  const { file, works, row, catalog, verify, link } = await fixture(t)
  const original = await verify()
  const work = works[0], channel = work.channels.douyin
  row.relativePath = '工程'
  work.cover = null
  channel.status = 'published'
  channel.url = 'https://www.douyin.com/video/123'
  await assert.rejects(verify, /缺少封面/)
  const record = { video: '国内/v.mp4', sha256: original.keepHashes['国内/v.mp4'], platform: 'douyin', url: channel.url }
  catalog.coverlessDeliveries = { 国内: record }
  const result = await verify()
  assert.deepEqual(result.keepHashes, original.keepHashes)
  assert.notEqual(result.signature, original.signature)
  for (const [field, value] of [['video','海外/v.mp4'],['platform','youtube'],['url','other'],['sha256','0'.repeat(64)]]) {
    const saved = record[field]; record[field] = value
    await assert.rejects(verify, /缺少封面|哈希不符/)
    record[field] = saved
  }
  channel.status = 'prepared'
  await assert.rejects(verify, /缺少封面/)
  channel.status = 'published'
  work.platformMaterials.douyin = material({ cover: '国内/lost.png' })
  await assert.rejects(verify, /缺失.*lost.png/)
  work.platformMaterials.douyin = material({ cover: '国内/c.png' }, { cover: link('国内/c.png') })
  await assert.rejects(verify, /缺少封面/)
  delete work.platformMaterials.douyin
  mkdirSync(file('工程/封面'))
  await assert.rejects(verify, /缺少封面/)
})

test('双版本全备稿、回读、逐文件哈希和签名稳定性', async t => {
  const { file, row, works, verify } = await fixture(t)
  const first = await verify()
  assert.match(first.signature, /^[0-9a-f]{64}$/)
  assert.equal(Object.keys(first.keepHashes).length, 7)
  assert.equal(first.keepHashes['国内/附录/记录'], digest('甲'))
  for (const dir of row.removal.roots) rmSync(file(dir), { recursive: true })
  row.workIds.reverse()
  row.removal.keep.reverse()
  works.reverse()
  assert.deepEqual(await verify(), first)
  works[0].channels.youtube.status = 'published'
  const second = await verify()
  assert.notEqual(second.signature, first.signature)
  renameSync(file('国内/附录/记录'), file('旧文件'))
  writeFileSync(file('国内/附录/记录'), '甲')
  const third = await verify()
  assert.deepEqual(second.keepHashes, third.keepHashes)
  assert.notEqual(second.signature, third.signature)
  writeFileSync(file('国内/附录/记录'), '乙')
  const last = await verify()
  assert.equal(last.keepHashes['国内/附录/记录'], digest('乙'))
  assert.notEqual(last.signature, third.signature)
})

test('任一版本的作品、渠道、正文、封面和成片均须完整', async t => {
  const { file, works, verify } = await fixture(t)
  const work = works.pop()
  await assert.rejects(verify, /作品缺失/)
  works.push(work, work)
  await assert.rejects(verify, /编号重复/)
  works.pop()
  const channel = work.channels.youtube
  work.channels = {}
  await assert.rejects(verify, /缺少渠道/)
  work.channels.youtube = channel
  channel.status = 'pending'
  await assert.rejects(verify, /youtube.*pending/)
  channel.status = 'prepared'
  channel.copyText = '标题：有标题\n正文：\n话题：#没有正文'
  await assert.rejects(verify, /正文缺失/)
  delete channel.copyText
  await verify()
  const cover = work.cover
  work.cover = null
  await assert.rejects(verify, /缺少封面/)
  work.cover = cover
  writeFileSync(file('海外/c.png'), 'broken')
  await assert.rejects(verify, /图片损坏/)
  copyFileSync(file('国内/c.png'), file('海外/c.png'))
  writeFileSync(file('海外/v.mp4'), 'broken')
  await assert.rejects(verify, /ffprobe/)
})

test('两个版本不能共用成片或借用另一版本的封面', async t => {
  const { row, works, verify } = await fixture(t)
  const [first, second] = works
  const video = second.video
  second.video = first.video
  await assert.rejects(verify, /共用成片/)
  second.video = video
  row.versions = works.map(w => ({ workId: w.id, relativePath: w.id }))
  second.platformMaterials.xhs = material({ cover: '国内/c.png' }, { cover: first.cover })
  await assert.rejects(verify, /该版本保留交付目录/)
  delete second.platformMaterials.xhs
  second.cover = first.cover
  await assert.rejects(verify, /该版本保留交付目录/)
  second.cover = { href: '/asset/unknown' }
  await assert.rejects(verify, /素材无法解析/)
  second.cover = { href: '' }
  await assert.rejects(verify, /引用缺失/)
})

test('按平台读取有覆盖的记录，逐项核对链接、文件和平台文案，未覆盖项沿用原素材', async t => {
  const { root, file, works, catalog, verify } = await fixture(t)
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  migratePlatformMaterials(db)
  const [work, other] = works
  work.channels.xhs = { status: 'prepared', copyText: '标题：小红书标题\n正文：小红书正文' }
  const video = '国内/竖版.mp4', copy = '国内/抖音.md', cover = '国内/小红书.png'
  execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'color=red:s=64x96:d=0.3', '-f', 'lavfi', '-i', 'anullsrc',
    '-t', '0.3', '-c:v', 'mpeg4', '-c:a', 'aac', file(video)])
  copyFileSync(file('国内/c.png'), file(cover))
  const text = '## 抖音\n标题：抖音标题\n正文：抖音正文'
  writeFileSync(file(copy), text)
  const insert = db.prepare('INSERT INTO work_platform_materials VALUES (?, ?, ?)')
  insert.run(work.id, 'douyin', JSON.stringify({ ...emptyMaterialPaths, video, copy }))
  insert.run(work.id, 'xhs', JSON.stringify({ ...emptyMaterialPaths, cover }))
  loadPlatformMaterials(db, root, catalog, [{ id: 'douyin', name: '抖音' }, { id: 'xhs', name: '小红书' }, { id: 'youtube', name: 'YouTube' }])
  const { douyin, xhs } = work.platformMaterials
  assert.deepEqual(Object.keys(work.platformMaterials).sort(), ['douyin', 'xhs'])
  assert.deepEqual(other.platformMaterials, {})
  assert.ok(douyin.video && douyin.copy && xhs.cover)
  assert.deepEqual([douyin.cover, xhs.video, xhs.copy], [null, null, null])
  const first = await verify()
  assert.equal(first.keepHashes[copy], digest(text))
  assert.notEqual(first.keepHashes[video], first.keepHashes['国内/v.mp4'])
  work.platformMaterials = { douyin, bilibili: xhs }
  const moved = await verify()
  assert.deepEqual(moved.keepHashes, first.keepHashes)
  assert.notEqual(moved.signature, first.signature)
  work.platformMaterials = { douyin, xhs }
  for (const [record, field] of [[douyin, 'video'], [douyin, 'copy'], [xhs, 'cover']]) {
    const link = record[field]
    record[field] = work[field]
    await assert.rejects(verify, new RegExp(`平台素材无效 ${field}`))
    record[field] = link
  }
  writeFileSync(file(copy), '## 小红书\n正文：其他平台正文')
  await assert.rejects(verify, /douyin.*文案标题或正文缺失/)
  writeFileSync(file(copy), text)
  work.channels.xhs.copyText = '标题：没有正文'
  await assert.rejects(verify, /xhs.*文案标题或正文缺失/)
  delete work.channels.xhs.copyText
  await verify()
  writeFileSync(file(cover), 'broken')
  await assert.rejects(verify, /图片损坏.*小红书/)
  copyFileSync(file('国内/c.png'), file(cover))
  writeFileSync(file(video), 'broken')
  await assert.rejects(verify, /ffprobe.*竖版/)
})

test('检查字幕、图文原图、登记摘要以及失效的平台素材路径', async t => {
  const { file, works, link, verify } = await fixture(t)
  const work = works[0]
  work.subtitles = [link('国内/字幕.srt')]
  await assert.rejects(verify, /字幕.srt/)
  writeFileSync(file('国内/字幕.srt'), '   ')
  await assert.rejects(verify, /字幕为空/)
  writeFileSync(file('国内/字幕.srt'), '1\n00:00:00,000 --> 00:00:01,000\n字幕')
  const channel = work.channels.wechat__image_set = { status: 'prepared', contentType: 'image_set', title: '图文', body: '正文', images: [] }
  await assert.rejects(verify, /图片缺失/)
  channel.images.push({ ...work.cover, sha256: digest('wrong') })
  await assert.rejects(verify, /哈希不符/)
  delete channel.images[0].sha256
  await verify()
  channel.assetErrors = ['原图顺序错误']
  await assert.rejects(verify, /原图顺序错误/)
  delete channel.assetErrors
  work.platformMaterials.douyin = material({ video: '国内/v.mp4' })
  await assert.rejects(verify, /douyin 平台素材无效 video/)
})

test('全目录引用、同名前缀、路径越界、链接及硬链接', async t => {
  const { works, row, file, link, verify } = await fixture(t)
  works.push({ id: '其他', platformMaterials: { xhs: material({ copy: '工程\\WORK\\文案.md' }) } })
  await assert.rejects(verify, /platformMaterials\.xhs\.paths\.copy.*待删工程/)
  works[2].platformMaterials.xhs.paths.copy = '工程/work2/文案.md'
  await verify()
  works.pop()
  works.push({ id: '其他', source: link('工程/work2/记录.md') })
  await verify()
  row.removal.keep.push('工程/work/out')
  await assert.rejects(verify, /重叠/)
  row.removal.keep.pop()
  row.removal.roots.push('../外部')
  await assert.rejects(verify, /越界/)
  row.removal.roots.pop()
  linkSync(file('国内/v.mp4'), file('工程/work/v.mp4'))
  await assert.rejects(verify, /硬链接/)
  rmSync(file('工程/work/v.mp4'))
  symlinkSync(file('工程/work'), file('国内/跳转'), 'junction')
  await assert.rejects(verify, /链接/)
  rmSync(file('国内/跳转'), { recursive: true })
  works[2].source = link('工程/work/引用.md')
  await assert.rejects(verify, /待删工程/)
})

// Only read an explicitly supplied snapshot. All sticker setup stays in memory.
if (process.env.DESK_VERIFY_DELIVERY === '1') test('正式 catalog 快照只读复验', async t => {
  const { app, workspace: root } = await import('../runtime-paths.mjs')
  const { loadCatalog, platforms } = await import('../catalog.mjs')
  const { createStickerSync } = await import('../sticker-sync.mjs')
  const { removalLayout } = await import('../storage/removal-layout.mjs')
  const snapshot = process.env.DESK_BACKUP || process.env.CREATOR_DESK_DB
  assert.ok(snapshot, '请指定已有的只读快照 DESK_BACKUP 或隔离库 CREATOR_DESK_DB')
  const database = realpathSync.native(snapshot)
  for (const dir of [app, join(root, '自媒体工作台')]) {
    assert.notEqual(database.toLowerCase(), join(dir, 'data', 'desk.sqlite').toLowerCase(), '禁止使用正式数据库')
  }
  assert.equal(statSync(database).nlink, 1, '快照必须是独立文件')
  const db = new DatabaseSync(database, { readOnly: true })
  const memory = new DatabaseSync(':memory:')
  t.after(() => { db.close(); memory.close() })
  const { applySources } = createStickerSync({ db: memory })
  const insert = memory.prepare('INSERT INTO sticker_sync_sources VALUES (?, ?)')
  for (const r of db.prepare('SELECT work_id,payload FROM sticker_sync_sources').all()) insert.run(r.work_id, r.payload)
  const catalog = loadCatalog(db.prepare('SELECT payload FROM plans').all().map(r => JSON.parse(r.payload)),
    db.prepare('SELECT id,title,series FROM works').all(), applySources)
  const works = catalog.data.works
  loadPlatformMaterials(db, root, catalog, platforms)
  const entries = dir => readdirSync(join(root, dir), { withFileTypes: true })
  const parts = w => relative(root, catalog.assets.get(w.video.href.slice(7))).split(/[\\/]/)
  async function checkProject(base, versions, extra, blocked) {
    await t.test(base, async () => {
      assert.ok(versions.length)
      const row = { relativePath: base, projectBytes: 1, workIds: versions.map(w => w.id), versions: versions.map(w => ({
        workId: w.id, relativePath: parts(w)[1] === '交付' ? parts(w).slice(0, 3).join('/') : base,
      })) }
      row.removal = removalLayout(row, extra, entries, [])
      assert.ok(row.removal)
      const verify = () => verifyDelivery({ root, row, catalog })
      if (blocked) return assert.rejects(verify, blocked)
      const result = await verify()
      const count = Object.keys(result.keepHashes).length
      assert.ok(count > 0)
      if (base.startsWith('调查视频/')) assert.deepEqual(await verify(), result)
      t.diagnostic(`${base} ${count} 个文件 ${result.signature}`)
    })
  }
  const investigations = works.filter(w => w.series === '调查视频')
  assert.ok(investigations.length)
  for (const w of investigations) await checkProject(parts(w).slice(0, 3).join('/'), [w])
  for (const dir of entries('海外历史悬疑').filter(d => /^0[1-4]-/.test(d.name))) {
    const deliveries = works.filter(w => w.series === '海外历史悬疑' && w.video && parts(w)[1] === '交付' && parts(w)[2].startsWith(`第${dir.name.slice(0, 2)}期-`))
    await checkProject('海外历史悬疑/' + dir.name, deliveries)
  }
  const whiteboard = 'ai知识大赏/白板'
  for (const w of works.filter(w => w.series === 'AI 知识大赏' && w.video)) {
    const folders = entries(whiteboard + '/episodes').filter(d => d.name.startsWith(w.episode + '-'))
    const folder = folders.length === 1 ? folders[0] : folders.find(d => d.name.includes('幻觉') === parts(w)[2].includes('幻觉'))
    assert.ok(folder)
    await checkProject(`${whiteboard}/episodes/${folder.name}`, [w], `${whiteboard}/build/${folder.name}`,
      w.episode === '01' ? /待删工程|硬链接/ : null)
  }
  for (const w of works.filter(w => w.series === '金子 Vlog' && w.video && /^金子day\d+$/.test(parts(w)[1]) && parts(w)[2] === '成片')) {
    await checkProject(parts(w).slice(0, 2).join('/'), [w])
  }
})

test('无封面历史版本仍拦截进行中的任务和新增的历史登记', async t => {
  const { taskGuards } = await import('../storage/tasks.mjs')
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec('CREATE TABLE agent_tasks(id TEXT,work_id TEXT,status TEXT)')
  const guard = taskGuards(db, '.', () => [])
  const project = { workIds: ['old'], cacheKind: 'project', removal: { roots: ['制作'] } }
  const catalog = { coverlessDeliveries: { old: {} }, assets: new Map(), data: { works: [{id:'old',cover:null}] } }
  assert.ok(guard.snapshot(project, catalog).digest)
  db.exec("INSERT INTO agent_tasks VALUES('task','old','queued')")
  assert.match(guard.snapshot(project, catalog).reason, /任务尚未结束/)
  db.exec("UPDATE agent_tasks SET status='done'")
  assert.match(guard.snapshot(project, catalog).reason, /复核封面登记/)
})
