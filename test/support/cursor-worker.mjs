import { registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'

// Exercise the real IPC worker with a deterministic, offline SDK.
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '@cursor/sdk')
      return { url: new URL('./cursor-sdk.mjs', import.meta.url).href, shortCircuit: true }
    return next(specifier, context)
  },
})
await import(
  process.argv[2]
    ? pathToFileURL(process.argv[2]).href
    : '../../src/main/agents/adapters/cursor/worker.ts'
)
