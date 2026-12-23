// Existing video keys stay stable. Native account and browser adapters always use the base ID.
export function basePlatform(key) {
  return typeof key === 'string' ? key.replace(/__(?:image_set|article)$/, '') : key
}
export function contentKind(key) {
  return key?.endsWith('__image_set') ? 'image_set' : key?.endsWith('__article') ? 'article' : 'video'
}
export const isWritten = kind => kind === 'image_set' || kind === 'article'

// Move only rows carrying explicit type evidence. A newly discovered image package never reclassifies a video.
export function migrateContentKeys(db) {
  db.exec('BEGIN IMMEDIATE')
  try {
    db.exec(`UPDATE plans SET platform='wechat__image_set', payload=json_set(payload,'$.platform','wechat__image_set')
      WHERE platform='wechat' AND json_valid(payload) AND json_extract(payload,'$.contentType')='image_set';
      UPDATE agent_tasks SET platform='wechat__image_set' WHERE platform='wechat' AND json_valid(result_json)
      AND json_extract(result_json,'$.contentType')='image_set'`)
    db.exec('COMMIT')
  } catch (error) { db.exec('ROLLBACK'); throw error }
}

// Logical channels supported by the independent publication checker.
export const publicationPlatforms = Object.freeze({
  xhs:'小红书', wechat:'微信公众号', channels:'微信视频号', douyin:'抖音',
  bilibili:'B站', youtube:'YouTube', zhihu:'知乎', kuaishou:'快手',
})
export function canSyncPublication(key) {
  return typeof key==='string' && (Object.hasOwn(publicationPlatforms,key) ||
    ['wechat__image_set','wechat__article','douyin__image_set','zhihu__article'].includes(key))
}
