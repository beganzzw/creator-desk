import { Worker } from 'node:worker_threads'

// Catalog input is a snapshot. Only the worker touches the content tree, including
// synchronous metadata calls, SHA-256 streams and bounded local ffprobe runs.
export async function discover({ root, catalog, signal, onProgress, projectIds }) {
  signal?.throwIfAborted()
  if (projectIds !== undefined && !Array.isArray(projectIds)) throw new TypeError('工程编号必须是数组')
  if (projectIds?.length === 0) return []
  const { data, assets, projectMappings = data.projectMappings, references = data.references } = catalog
  const worker = new Worker(new URL('./discovery-worker.mjs', import.meta.url), {
    workerData: { root, works: data.works, assets, projectMappings, references, projectIds }, execArgv: [],
  })
  return new Promise((resolve, reject) => {
    const abort = () => { reject(signal.reason); void worker.terminate() }
    signal?.addEventListener('abort', abort, { once: true })
    worker.once('exit', code => {
      signal?.removeEventListener('abort', abort)
      reject(new Error(`工程扫描进程中断 (${code})`))
    })
    worker.once('error', reject)
    worker.on('message', message => {
      if (signal?.aborted) return
      if (message.rows) resolve(message.rows)
      else {
        try { onProgress?.(message.progress) }
        catch (error) { reject(error); void worker.terminate() }
      }
    })
  })
}
