import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const worker = fileURLToPath(new URL('./cache_files.py', import.meta.url));

// One isolated worker per project. It holds the directory handles while JS checks
// the lock and records each removal. EOF never authorizes another deletion.
async function run(request, { signal, beforeEach, onRetry, onRemoved } = {}) {
  signal?.throwIfAborted();
  const input = JSON.stringify(request);
  const child = spawn('python', ['-I', '-B', '-X', 'utf8', worker], { windowsHide: true, signal });
  let stderr = '', failure;
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-4096); });
  child.stdin.on('error', error => { failure ??= error; });
  child.on('error', error => { failure ??= error; });
  const closed = new Promise(resolve => child.once('close', resolve));
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  try {
    child.stdin.write(input + '\n');
    let manifest, count = 0;
    for await (const line of lines) {
      const message = JSON.parse(line);
      if (message.error) throw new Error(message.error);
      if (message.manifest) {
        manifest = message.manifest;
        if (request.remove) {
          for (const file of manifest.files) Object.freeze(file);
          if (manifest.files.length) await beforeEach(manifest.files[0]);
          child.stdin.write('ok\n');
        }
      } else if (request.remove && request.cacheKind === 'project' && message.retry === count + 1 && manifest?.files[count]) {
        await onRetry?.(manifest.files[count]);
        child.stdin.write('ok\n');
      } else if (request.remove && message.removed === count + 1) {
        await onRemoved(manifest.files[count++]);
        if (count < manifest.files.length) await beforeEach(manifest.files[count]);
        child.stdin.write('ok\n');
      } else if (message.done && count === manifest?.files.length) {
        return;
      } else throw new Error('缓存清理进度异常');
    }
    const code = await closed;
    signal?.throwIfAborted();
    if (failure) throw failure;
    if (code || request.remove || !manifest) throw new Error(stderr || '缓存文件检查进程中断');
    return manifest;
  } finally {
    child.stdin.end();
    await closed;
  }
}

export async function inspectCache({ root, relativePath, cacheKind, removal, category, totalFrames, remaining, signal }) {
  try {
    if (!['webpack','deep','project'].includes(cacheKind) && (!Number.isSafeInteger(totalFrames) || totalFrames <= 0)) throw new Error('剪辑表帧数无效');
    return await run({ root, relativePath, cacheKind, removal, category, totalFrames, remaining }, { signal });
  } catch (error) {
    signal?.throwIfAborted();
    return { files: [], bytes: 0, directoryId: '', reason: error.message };
  }
}

export async function removeCache({ root, relativePath, cacheKind, removal, category, manifest, beforeEach, onRetry, onRemoved }) {
  if (typeof beforeEach !== 'function' || typeof onRemoved !== 'function') throw new Error('缺少清理检查或记录回调');
  if (!Array.isArray(manifest?.files) || (!manifest.files.length && cacheKind !== 'project') || manifest.reason !== '') throw new Error('清理清单无效');
  await run({ root, relativePath, cacheKind, removal, category, remaining: manifest, remove: true }, { beforeEach, onRetry, onRemoved });
}

export function archiveEvidence({ root, relativePath, removal, manifest }) {
  return run({ root, relativePath, cacheKind: 'project', removal: { ...removal, archiveOnly: true }, remaining: manifest });
}
