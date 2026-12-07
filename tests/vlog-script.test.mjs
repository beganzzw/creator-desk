import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { publishMaterial } from '../publish-material.mjs'
import { discoverVlogs } from '../series-deliveries.mjs'

const script = [
  '# 分期脚本', '## 二、分镜脚本', '内部剪辑提示', '## 四、抖音发布文案',
  '**主推标题**（6 字）　第一次去洗澡', '**备选标题**　另一条标题',
  '**正文（发布时使用）**', '', '```text', '第一次去洗澡。', '#小狗 #日常', '```',
  '**置顶首评**　这是首评', '## 五、核验', '仅供内部查看',
].join('\r\n')

function scan(t, markdown, dedicated, extraFile) {
  const root = mkdtempSync(join(tmpdir(), 'vlog-copy-test-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const dir = join('系列', 'Day10')
  function write(relativePath, contents) {
    const path = join(root, dir, relativePath)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, contents)
  }
  write('成片/单集.mp4', '')
  write('脚本/脚本.md', markdown)
  if (dedicated) write('发布/抖音发布文案.txt', dedicated)
  if (extraFile) write(extraFile, '')
  const works = []
  discoverVlogs({ root, directories: () => [dir], json: () => null,
    read: path => path === '台账.md' ? '| **Day 10** | `Day10/成片/单集.mp4` |' : readFileSync(join(root, path), 'utf8'),
    link: (path, title) => existsSync(join(root, path)) ? { href: path, title } : null, save: work => works.push(work),
  }, { directory: '系列', series: '系列', dayPrefix: 'Day', ledgerFile: '台账.md', groupFolderPattern: '^组', groupVideoPattern: '_\\d+' })
  assert.equal(works.length, 1)
  return works[0]
}

test('episode script supplies public title, body and topics from the selected section', t => {
  const work = scan(t, script)
  const channel = work.channels.douyin
  assert.equal(work.id, 'vlog-day10')
  assert.equal(channel.status, 'prepared')
  assert.equal(channel.copyFile.href, join('系列', 'Day10', '脚本', '脚本.md'))
  const { title, body, topics } = publishMaterial(work, channel)
  assert.deepEqual([title, body, topics], ['第一次去洗澡', '第一次去洗澡。', '#小狗 #日常'])
})

test('dedicated copy retains priority over embedded copy', t => {
  const work = scan(t, script, '标题：已选定的标题\n正文：已修订的正文')
  assert.equal(publishMaterial(work, work.channels.douyin).body, '已修订的正文')
})

test('ambiguous versions, duplicate captions, and placeholders leave the work discoverable', t => {
  for (const input of [script.replace('第一次去洗澡。', '待填写'), script.replace('第一次去洗澡。', ''), script + '\n' + script,
    script.replace('**置顶首评**', '```text\n另一版正文\n```\n**置顶首评**')]) {
    assert.deepEqual(scan(t, input).channels, {})
  }
  assert.deepEqual(scan(t, script, undefined, '成片/另一版.mp4').channels, {})
})
