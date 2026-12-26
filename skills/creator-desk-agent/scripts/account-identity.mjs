// Shared by the bundled CLI and the desk. Keep this module usable in a standalone skill.
const nativeTypes = {
  douyin: 'douyin.uid', bilibili: 'bilibili.mid', xhs: 'xhs.user', youtube: 'youtube.channel',
  channels: 'channels.finder', wechat: 'wechat.original', kuaishou: 'kuaishou.user', zhihu: 'zhihu.user',
}
const patterns = {
  douyin: /^[1-9]\d{0,19}$/, bilibili: /^[1-9]\d{0,19}$/, xhs: /^[a-f\d]{24}$/i,
  youtube: /^UC[\w-]{22}$/, wechat: /^gh_[\w-]{1,100}$/,
}
export const accountBindingPlatforms = Object.freeze(Object.keys(nativeTypes))
export const validAccountText = value => typeof value === 'string' && value.trim() === value &&
  value.length > 0 && value.length <= 128 && !/[\u0000-\u001f\u007f]/u.test(value)

export function validAccountIdentity(platform, identity) {
  return Object.hasOwn(nativeTypes, platform) && identity?.nativeType === nativeTypes[platform] &&
    validAccountText(identity.nativeId) && (!patterns[platform] || patterns[platform].test(identity.nativeId))
}

export function validAccountBinding(binding, platform) {
  return binding?.version === 1 && binding.platform === platform && validAccountIdentity(platform, binding) &&
    [binding.id, binding.account, binding.profileId, binding.profileName, binding.displayName, binding.verifiedAt].every(validAccountText) &&
    Number.isSafeInteger(binding.revision) && binding.revision > 0
}
