import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { migratePlatformMaterials, normalizedMaterialPaths } from '../platform-materials.mjs'
import { videoAssets, videoCopySources, workCapabilities } from '../publish-material.mjs'

function legacy(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`CREATE TABLE work_editions(work_id TEXT, edition TEXT, paths TEXT, PRIMARY KEY(work_id, edition));
           CREATE TABLE plans(work_id TEXT, platform TEXT, payload TEXT);
           INSERT INTO plans VALUES ('a','youtube','unchanged')`)
  return db
}
const has = (db, name) => Boolean(db.prepare('SELECT 1 FROM sqlite_master WHERE type=\'table\' AND name=?').get(name))
const rows = db => db.prepare('SELECT * FROM work_platform_materials ORDER BY work_id,platform').all()
const media = { video: '作品/成片.mp4', cover: '作品/封面.png', copy: '作品/发布.md' }

test('一次迁移准确保留相对路径和作品 ID，空设置不生成覆盖，重启后不重复', t => {
  const db = legacy(t)
  const add = db.prepare('INSERT INTO work_editions VALUES (?,?,?)')
  add.run('a', 'overseas', JSON.stringify(media))
  add.run('a', 'domestic', JSON.stringify({ video: '通用\\正片.mp4' }))
  add.run('b', 'domestic', JSON.stringify({ video: '', cover: '', copy: '' }))
  add.run('c', 'overseas', JSON.stringify({ copy: '专属文案.md' }))
  migratePlatformMaterials(db)
  assert.equal(has(db, 'work_editions'), false)
  const saved = rows(db)
  assert.deepEqual(saved.map(r => [r.work_id, r.platform]), [...['bilibili', 'channels', 'douyin', 'kuaishou', 'wechat', 'xhs', 'youtube', 'zhihu'].map(id => ['a',id]), ['c','youtube']])
  for (const row of saved) assert.deepEqual(JSON.parse(row.paths), row.work_id === 'c' ? { video:'', cover:'', copy:'专属文案.md' }
    : row.platform === 'youtube' ? media : { video:'通用/正片.mp4', cover:'', copy:'' })
  assert.equal(db.prepare('SELECT payload FROM plans').get().payload,'unchanged')
  db.exec("DELETE FROM work_platform_materials WHERE platform='xhs'")
  migratePlatformMaterials(db)
  assert.deepEqual(rows(db), saved.filter(row => row.platform !== 'xhs'))
})

test('无旧表时只建立按作品和平台唯一的素材表', t => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  migratePlatformMaterials(db)
  assert.equal(has(db, 'work_editions'),false)
  assert.deepEqual(rows(db), [])
  const add = db.prepare('INSERT INTO work_platform_materials VALUES (?,?,?)')
  add.run('a','youtube',JSON.stringify(media))
  assert.throws(() => add.run('a','youtube',JSON.stringify(media)), /UNIQUE/)
})

test('无法无损迁移就回滚，现有及旧记录都保留', t => {
  for (const value of ['{', '[]', '{"extra":"path"}', '{"video":2}', 'conflict']) {
    const db = legacy(t)
    const add = db.prepare('INSERT INTO work_editions VALUES (?,?,?)')
    add.run('first','overseas',JSON.stringify(media))
    add.run('second','overseas',value === 'conflict' ? JSON.stringify(media) : value)
    if (value === 'conflict') db.exec(`CREATE TABLE work_platform_materials(work_id TEXT,platform TEXT,paths TEXT,PRIMARY KEY(work_id,platform));
      INSERT INTO work_platform_materials VALUES ('second','youtube','{}')`)
    assert.throws(() => migratePlatformMaterials(db))
    assert.equal(db.prepare('SELECT count(*) n FROM work_editions').get().n, 2)
    if (value === 'conflict') assert.deepEqual(rows(db).map(r => r.paths), ['{}'])
    else assert.equal(has(db, 'work_platform_materials'), false)
  }
})

test('只设置成片或封面不影响专剪、其他平台和图文。失效的覆盖不能静默回退', () => {
  const channel = {video:{href:'cut'},cover:{href:'portrait'},copyText:'原文案'}
  const work = { title:'测试', video:{href:'base'}, cover:{href:'base-cover'}, channels:{xhs:channel, douyin:{}}, platformMaterials:{} }
  assert.deepEqual(videoAssets(work,'xhs'), {video:channel.video,covers:[channel.cover]})
  const missingCut = { assetErrorFields: { video: '成片缺失', cover: '封面缺失' } }
  assert.deepEqual(videoAssets(work,'xhs',missingCut), {video:null,covers:[]})
  const override = work.platformMaterials.xhs = {paths:{video:'',cover:media.cover,copy:media.copy},cover:{href:'new-cover'},copyText:'专属文案',copy:{href:'xhs-copy'}}
  assert.deepEqual(videoAssets(work,'xhs'), {video:channel.video,covers:[override.cover]})
  override.paths.video = media.video
  override.video = null
  assert.equal(videoAssets(work,'xhs').video,null)
  override.cover = null
  assert.deepEqual(videoAssets(work,'xhs').covers,[])
  assert.deepEqual(videoAssets(work,'douyin'),{video:work.video,covers:[work.cover]})
  assert.equal(videoCopySources(work,'xhs').find(s => s.id === 'xhs').body,'专属文案')
  assert.equal(videoCopySources(work,'douyin').find(s => s.id === 'xhs').body,'原文案')
  assert.equal(workCapabilities({channels:{wechat__article:{}}}).video,false)
  assert.deepEqual(normalizedMaterialPaths({video:' a\\b.mp4 ',cover:''}),{video:'a/b.mp4',cover:''})
  for (const bad of [null,[],{}, {cover:''}, {video:0,cover:''}, {...media,file:'other'}]) assert.equal(normalizedMaterialPaths(bad),null)
})
