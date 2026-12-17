// Keep the logical key on every observation. Only metric definitions are shared across formats.
import { basePlatform, contentKind } from './content-key.mjs'

export function writtenComparison(row, catalog, parseTime) {
  const { platform, work, snap } = row
  const metric = platformMetrics[basePlatform(platform)]?.[0]
  const channel = work?.channels?.[platform]
  const value = snap?.metrics?.[metric]
  const age = parseTime(snap?.capturedAt) - parseTime(channel?.publishedAt)
  const valid = (item, target) => item?.platform === platform && target && item.account && item.account === snap?.account &&
    (!item.contentType || item.contentType === contentKind(platform)) && (!target.contentType || target.contentType === contentKind(platform)) &&
    (!target.account || [item.account, item.sourceAccount].includes(target.account)) &&
    (!target.platformWorkId || !item.platformWorkId || target.platformWorkId === item.platformWorkId) &&
    Number.isFinite(item.metrics?.[metric]) && !item.approximateMetrics?.includes(metric)
  const peers = new Map()
  if (work?.series && age > 0 && valid(snap, channel)) {
    const works = new Map(catalog.works.map(w => [w.id, w]))
    for (const item of catalog.snapshots) {
      const peer = works.get(item.workId), target = peer?.channels?.[platform]
      if (peer?.series !== work.series || peer.id === work.id || !valid(item, target) || item.window !== snap.window ||
          item.units?.[metric] !== snap.units?.[metric] || parseTime(target.publishedAt) >= parseTime(channel.publishedAt)) continue
      const id = item.platformWorkId || target.platformWorkId
      if (!id || id === (snap.platformWorkId || channel.platformWorkId)) continue
      const distance = Math.abs(parseTime(item.capturedAt) - parseTime(target.publishedAt) - age)
      if (distance <= age * 0.2 && distance < (peers.get(id)?.distance ?? Infinity)) peers.set(id, { distance, value: item.metrics[metric] })
    }
  }
  const values = [...peers.values()].map(peer => peer.value).sort((a, b) => a - b)
  const mid = Math.floor(values.length / 2)
  const median = values.length < 3 ? null : (values[mid] + values[Math.floor((values.length - 1) / 2)]) / 2
  return { metric, value, median, count: values.length }
}

// Work-level counters available from each creator platform. Labels retain the platform's unit of observation.
export const platformMetrics = {
  douyin: ['播放次数', '点赞数', '评论数', '收藏数', '分享数'],
  xhs: ['观看数', '点赞数', '评论数', '收藏数', '分享数'],
  channels: ['播放次数', '点赞数', '评论数', '推荐数', '分享数'],
  wechat: ['阅读人数', '点赞人数', '推荐人数', '分享人数', '留言条数', '划线人数'],
  stickers: ['累计发送', '累计下载'],
  bilibili: ['播放次数', '点赞数', '评论数', '收藏数', '分享数', '投币数', '弹幕数'],
  kuaishou: ['播放量', '点赞数', '评论数', '分享数'],
  youtube: ['观看次数', '评论数', '点赞数', '点赞比'],
  zhihu: ['播放总量', '喜欢总量', '赞同总数', '评论总量', '收藏总量', '转发总数', '分享总量'],
}

// Detail panels report their own update times and sample thresholds.
export const analysisMetrics = {
  douyin: ['完播率', '平均播放时长', '2秒跳出率', '5秒完播率', '平均播放占比'],
  xhs: ['曝光数', '封面点击率', '平均观看时长', '完播率', '2秒退出率', '涨粉数', '5秒完播率'],
}

export const metricUnits = {
  阅读人数: '人', 点赞人数: '人', 分享人数: '人', 推荐人数: '人', 划线人数: '人', 转发人数: '人', 涨粉数: '人',
  留言条数: '条', 评论数: '条', 弹幕数: '条', 评论总量: '条',
  累计下载: '次', 累计发送: '次', 播放次数: '次', 播放量: '次', 观看次数: '次', 观看数: '次',
  点赞数: '次', 分享数: '次', 收藏数: '次', 阅读量: '次', 赞同: '次', 赞同数: '次', 喜欢数: '次',
  推荐数: '次', 投币数: '枚', 播放总量: '次', 赞同总数: '次', 收藏总量: '次', 转发总数: '次', 喜欢总量: '次', 分享总量: '次',
  点赞比: '%', 平均播放时长: '秒', '2秒跳出率': '%', 平均播放占比: '%',
  曝光数: '次', 封面点击率: '%', 平均观看时长: '秒', 完播率: '%', '2秒退出率': '%', '5秒完播率': '%',
}
