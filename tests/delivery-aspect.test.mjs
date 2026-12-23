import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { scanDeliveryFolders } from '../delivery-catalog.mjs'

function scan(t, mapping, portrait = true, manifest) {
  const root = mkdtempSync(join(tmpdir(), 'delivery-aspect-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join('动画', '交付', '第一集')
  const pack = join(dir, '发布包')
  mkdirSync(join(root, pack), { recursive: true })
  const put = (name, value = 'fixture') => writeFileSync(join(root, pack, name), value)
  if (manifest) writeFileSync(join(root, dir, '交付版本.json'), manifest)
  put('成片.mp4')
  if (portrait) put('成片_9x16.mp4')
  if (mapping !== undefined) put('平台画幅.json', mapping)
  const platforms = [{ id: 'youtube', name: 'YouTube' }, { id: 'douyin', name: '抖音' }]
  for (const p of platforms) put(`${p.name}发布文案.md`)
  const works = []
  scanDeliveryFolders({ root, platforms, directories: p => !p ? ['动画'] : p === dir ? [pack] : [dir],
    read: p => existsSync(join(root, p)) ? readFileSync(join(root, p), 'utf8') : '',
    link: p => existsSync(join(root, p)) ? { href: basename(p) } : null, save: w => works.push(w) })
  assert.equal(works.length, 1)
  return works[0]
}

test('legacy default and stable work ID with two explicitly assigned videos', t => {
  const legacy = scan(t, undefined, false)
  assert.equal(legacy.channels.douyin.video, undefined)
  const w = scan(t, '{"youtube":"16:9","douyin":"9:16"}')
  assert.equal(w.id, legacy.id)
  assert.equal(w.video.href, '成片.mp4')
  assert.equal(w.channels.youtube.video.href, '成片.mp4')
  assert.equal(w.channels.douyin.video.href, '成片_9x16.mp4')
})

test('only a matching delivery manifest can change the display title without changing assets or identity', t => {
  const mapping = '{"youtube":"16:9","douyin":"9:16"}'
  const original = scan(t, mapping)
  const plan = { workId: original.id, series: original.series, title: '新片名' }
  const withPlan = value => scan(t, mapping, true, value)
  assert.deepEqual(withPlan(JSON.stringify(plan)), { ...original, title: plan.title })
  for (const override of [{ workId: 'other' }, { series: 'other' }, { title: ' ' }, { title: 1 }]) {
    assert.deepEqual(withPlan(JSON.stringify({ ...plan, ...override })), original)
  }
  assert.deepEqual(withPlan('{'), original)
})

test('invalid, unregistered, incomplete or missing variants surface publish errors', t => {
  for (const json of ['{', '{"shorts":"9:16"}', '{}', '{"douyin":"../x"}', '{"douyin":"9:16"}']) {
    assert.ok(scan(t, json, false).channels.douyin.assetErrors.length)
  }
})
