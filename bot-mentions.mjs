// Shared by the composer and server. Only these local roles can be invited.
export const mentionBots = [
  { id: 'pi-local', name: '发布 Bot', aliases: ['发布', 'publish'] },
  { id: 'local-quality', name: '素材质检 Bot', aliases: ['素材质检', '质检', 'quality'] },
  { id: 'local-repair', name: '修复 Bot', aliases: ['修复', 'repair'] },
  { id: 'local-review', name: '复盘 Bot', aliases: ['复盘', 'review'] },
]
const delegationActions = new Map([
  ['local-quality', [['quality', '质检']]],
  ['local-repair', [['repair', '修复并复检']]],
  ['local-review', [['review', '复盘'], ['reviewlater', '发布后复盘']]],
])

export function delegationChoices(task, ids) {
  const allowed = task?.allowedCollaborations
  if (!Array.isArray(ids) || ids.length !== 1 || !Array.isArray(allowed)) return []
  return (delegationActions.get(ids[0]) || []).filter(([tool]) => allowed.includes(tool))
}

export function taskReplyMode(task, ids, mode, hasItems, selected) {
  const auto = mode === 'auto' && !hasItems
  const choices = auto ? delegationChoices(task, ids) : []
  const delegated = choices.some(([tool]) => tool === selected)
  const fields = delegated ? { delegation: selected } : !auto || ids.length ? { mode: 'readonly' } : {}
  return { choices, fields }
}

export const mentionName = id => mentionBots.find(bot => bot.id === id)?.name
const aliases = new Map(mentionBots.flatMap(bot => [...bot.aliases, bot.id].map(alias => [alias, bot.id])))
const pattern = new RegExp(`(?<![a-z0-9._%+\\-@＠])[@＠](${[...aliases.keys()].sort((a,b) => b.length-a.length).join('|')})(?:[ \\t]*bot)?(?![a-z0-9_\\-]|\\.[a-z0-9])`, 'giu')

export function parseMentions(text) {
  const ids = new Set()
  const question = (typeof text === 'string' ? text : '').replace(pattern, (_, alias) => {
    ids.add(aliases.get(alias.toLowerCase()))
    return ' '
  }).trim()
  return { ids: [...ids], question }
}

export function validatedMentions(text, supplied) {
  const { ids, question } = parseMentions(text)
  if (supplied !== undefined && (!Array.isArray(supplied) || !supplied.length || supplied.length !== ids.length || supplied.some((id, i) => id !== ids[i]))) {
    return { error: '引用的 Bot 与消息内容不匹配。' }
  }
  if (ids.length && !/[\p{L}\p{N}\p{S}]/u.test(question)) return { error: '请填写要问 Bot 的问题。' }
  return { ids }
}
