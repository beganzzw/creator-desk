import { useMemo } from 'react'
import { useStorageRead } from './useStorage'
import { Action } from './FormControls'

export function size(bytes) {
  if (!Number.isFinite(bytes)) return '—'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  const scale = Math.min(4, Math.floor(Math.log2(Math.max(1, Math.abs(bytes))) / 10))
  return `${(bytes / 1024 ** scale).toLocaleString('zh-CN', { maximumFractionDigits: 2 })} ${units[scale]}`
}

export function indexProjects(projects) {
  const index = new Map()
  for (const project of projects) {
    for (const id of new Set(project.workIds)) index.set(id, index.has(id) ? null : project)
  }
  return index
}

// Only the server can associate a delivery with a production project.
const storageRunning = data => data.scan?.status === 'running' || data.job?.status === 'running'

export function useWorkStorage(request) {
  const { data } = useStorageRead(request, request && 'projects', 0, storageRunning)
  return useMemo(() => indexProjects(data?.projects ?? []), [data])
}

export function WorkStorage({ work, project }) {
  return <div className="work-storage">
    <span>{project ? `工程 ${size(project.projectBytes)}　交付包 ${size(project.deliveryBytes)}` : project === null ? '工程关联冲突' : '工程占用 —'}</span>
    <Action data-storage-work={work.id}>存储管理</Action>
  </div>
}
