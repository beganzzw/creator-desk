import React from 'react'

// One glyph per bot role. Shapes stay geometric and monochrome so they read at 20px,
// and the tile tint carries the role color used elsewhere in the workbench.
const glyphs = {
  // 发布 Bot: a page being sent to a platform.
  'pi-local': <><path d="M5 4.5h9.5l4 4V19a.5.5 0 0 1-.5.5H5a.5.5 0 0 1-.5-.5V5a.5.5 0 0 1 .5-.5Z" /><path d="M14 4.5V9h4" /><path d="M8 13.5h7M8 16.5h4.5" /></>,
  // 素材质检 Bot: a frame under a magnifier.
  'local-quality': <><rect x="3.5" y="4.5" width="10" height="9" rx="1.2" /><path d="M6.5 17.5h4" /><circle cx="15" cy="13.5" r="3.6" /><path d="m17.7 16.2 2.8 2.8" /></>,
  // 修复 Bot: a wrench over a repaired edge.
  'local-repair': <><path d="M14.8 4.6a4.2 4.2 0 0 0-5.3 5.3L4.6 14.8a1.6 1.6 0 0 0 0 2.3l2.3 2.3a1.6 1.6 0 0 0 2.3 0l4.9-4.9a4.2 4.2 0 0 0 5.3-5.3l-2.6 2.6-2.7-2.7Z" /></>,
  'local-review': <><path d="M4 4v16h16M8 16v-4m4 4V8m4 8v-6" /><path d="m7 8 5-4 5 2" /></>,
  // 交接/外部 Bot: a generic agent head.
  agent: <><rect x="4.5" y="7.5" width="15" height="11" rx="2.4" /><path d="M12 4v3.5M8.5 12h.01M15.5 12h.01M9 15.2h6" /></>,
}

const tints = {
  'pi-local': { fg: '#0071e3', bg: 'rgba(0, 113, 227, .1)' },
  'local-quality': { fg: '#1f9d4c', bg: 'rgba(31, 157, 76, .1)' },
  'local-repair': { fg: '#c76a00', bg: 'rgba(199, 106, 0, .1)' },
  'local-review': { fg: '#7756b8', bg: 'rgba(119, 86, 184, .1)' },
  agent: { fg: '#6e6e73', bg: 'rgba(0, 0, 0, .05)' },
}

export function botRole(id) {
  if (Object.hasOwn(glyphs, id)) return id
  return 'agent'
}

export default function BotAvatar({ id, size = 28, label }) {
  const role = botRole(id)
  const tint = tints[role]
  return <span className={`bot-avatar bot-avatar-${role}`} aria-hidden={label ? undefined : 'true'}
    role={label ? 'img' : undefined} aria-label={label} style={{ width: size, height: size }}>
    <svg viewBox="0 0 24 24" width={Math.round(size * 0.64)} height={Math.round(size * 0.64)}
      fill="none" stroke={tint.fg} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      {glyphs[role]}
    </svg>
  </span>
}
