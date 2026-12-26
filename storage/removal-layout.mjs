import { basename } from 'node:path'

// A production tree can share its parent with published files. Only list known
// work directories, never infer a deletion target from file sizes or a client path.
export function removalLayout(row, extra, entries, all, verifiedFlow = false) {
  const base = row.relativePath
  if (!row.workIds.length || !row.projectBytes || row.reason) return
  const deliveries = row.versions.map(v => v.relativePath)
  const dirs = () => entries(base).filter(e=>e.isDirectory()).map(e=>e.name)
  let roots, keep
  if (/^调查视频\/projects\/[^/]+$/.test(base) && row.workIds.length===1) {
    if (!dirs().includes('work')) return
    roots = [base+'/work']
    keep = [base+'/outputs']
  } else if (/^海外历史悬疑\/\d+-[^/]+$/.test(base)) {
    // A unified package is eligible only after both audited outputs match.
    if (deliveries.length!==2 && !(verifiedFlow && deliveries.length===1 && row.workIds.length===1)) return
    if (new Set(deliveries).size!==deliveries.length || !deliveries.every(d=>/^海外历史悬疑\/交付\/[^/]+$/.test(d))) return
    roots = dirs().filter(d=>['assets','work'].includes(d)).map(d=>base+'/'+d)
    keep = deliveries
  } else if (/^ai知识大赏\/白板\/(episodes|build)\/\d+-[^/]+$/.test(base) && deliveries.length===1 && /^ai知识大赏\/交付\/[^/]+$/.test(deliveries[0])) {
    roots = [base,...(extra?[extra]:[])]
    keep = deliveries
  } else if (/^金子vlog\/金子day\d+$/.test(base) && row.workIds.length===1) {
    const name=basename(base), children=dirs()
    if (!children.includes('成片')) return
    roots = children.filter(d=>d===name || d.startsWith(name+'_') || ['草稿','素材','vo','colab-specs'].includes(d)).map(d=>base+'/'+d)
    keep = children.filter(d=>['成片','封面','发布','脚本','审查','out'].includes(d)).map(d=>base+'/'+d)
  }
  if (!roots?.length || !keep?.length) return
  const overlaps = (a,b) => a===b || a.startsWith(b+'/') || b.startsWith(a+'/')
  if (all.some(other=>other!==row && (other.projectId===row.projectId || other.workIds.some(id=>row.workIds.includes(id)) ||
      [other.relativePath,...other.versions.map(v=>v.relativePath)].some(path=>roots.some(r=>overlaps(r.toLowerCase(),path.toLowerCase())))))) return
  return {roots:roots.sort(),keep:keep.sort()}
}
