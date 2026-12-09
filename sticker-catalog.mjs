import { basename, join } from 'node:path'
import { readdirSync } from 'node:fs'

export function scanStickerAlbums({ root, read, directories, link, save, snapshot, normalizeStatus }, { directory, series, sourcePath, account }) {
  const notes = read(sourcePath)
  const source = link(sourcePath, '表情包运营复盘')
  const capturedAt = notes.match(/核对日期为 \*\*(\d{4}-\d{2}-\d{2})/)?.[1]
  const rows = new Map()
  for (const line of notes.split(/\r?\n/)) {
    const cells = line.split('|').slice(1, -1).map(cell => cell.trim())
    if (cells.length === 7 && /^[一二三四五六七八九十百零两\d]+期$/.test(cells[0])) rows.set(cells[0], cells)
  }
  const folders = new Map()
  for (const path of directories(directory)) {
    const match = /^([一二三四五六七八九十百零两\d]+期)表情包$/.exec(basename(path))
    if (match) folders.set(match[1], path)
  }
  const coverDirs = directories(join(directory, '辅助素材'))
  for (const episode of new Set([...rows.keys(), ...folders.keys()])) {
    const row = rows.get(episode)
    const folder = folders.get(episode)
    const files = folder ? readdirSync(join(root, folder), { withFileTypes: true }).filter(f => f.isFile()).map(f => f.name).sort() : []
    const gifs = files.filter(f => /^\d+[-_].+\.gif$/i.test(f))
    if (!row && !gifs.length) continue
    const [,, rawStatus, count, released, downloads, sends] = row || []
    const archiveTitle = files.find(f => /-\d+款.*\.zip$/i.test(f))?.split(/-\d+款/)[0]
    const title = row?.[1] && !/^待.*核对$/.test(row[1]) ? row[1] : archiveTitle || `${series} · ${episode}`
    const archiveIndex = ['一期', '二期', '三期', '四期'].indexOf(episode) + 1
    const coverDir = archiveIndex && coverDirs.find(path => basename(path).startsWith(`0${archiveIndex}_`))
    const cover = (folder && link(join(folder, '封面.png'), '专辑封面')) || (coverDir && link(join(coverDir, '专辑封面_240x240.png'), '专辑封面')) || null
    const assets = [...gifs, ...files.filter(f => /^(横幅|图标)\.(png|jpe?g)$/i.test(f))].map(f => link(join(folder, f), f)).filter(Boolean)
    const status = rawStatus?.startsWith('已上传') ? 'uploaded' : normalizeStatus(rawStatus, 'stickers')
    const id = `stickers-${episode}`
    const note = row ? [rawStatus, /^\d+$/.test(count) ? `${count} 款表情` : count].join(' · ') : `本地已生成 ${gifs.length} 款 GIF，平台状态待登记`
    save({ id, series, title, episode, cover, source: row ? source : assets[0], channels: { stickers: { status, ...(account ? { account, configuredAccount: account } : {}), publishedAt: status !== 'approved' && released && released !== '—' ? released : '', note, assets } } })
    if (/^\d+$/.test(downloads) && /^\d+$/.test(sends)) snapshot(id, 'stickers', { capturedAt, metrics: { 累计下载: Number(downloads), 累计发送: Number(sends) } }, source)
  }
}
