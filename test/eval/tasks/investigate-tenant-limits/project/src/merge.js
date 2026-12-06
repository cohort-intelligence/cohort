function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Merges `source` into `target` and returns the merged settings. Nested objects
 * are merged key by key; arrays and other values from `source` replace the target's.
 */
export function deepMerge(target, source) {
  for (const [key, value] of Object.entries(source)) {
    if (isPlainObject(value) && isPlainObject(target[key])) deepMerge(target[key], value)
    else target[key] = value
  }
  return target
}
