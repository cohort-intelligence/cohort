import { DEFAULTS } from './defaults.js'
import { deepMerge } from './merge.js'

/** Returns the effective settings for a tenant: the defaults with its overrides applied. */
export function loadConfig(overrides = {}) {
  return deepMerge(structuredClone(DEFAULTS), structuredClone(overrides))
}
