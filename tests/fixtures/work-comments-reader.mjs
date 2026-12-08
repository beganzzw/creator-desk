// Preload in the isolated HTTP test process. The test controls when the simulated
// platform read finishes, including after the original HTTP client disconnects.
import { registerHooks } from 'node:module'

registerHooks({ resolve(specifier, context, next) {
  if (specifier === './scripts/work-comment-reader.mjs') return { url: import.meta.url, shortCircuit: true }
  return next(specifier, context)
} })

export async function readComments(input) {
  const reply = new Promise(resolve => process.once('message', resolve))
  process.send(input)
  return reply
}
