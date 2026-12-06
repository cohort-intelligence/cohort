import type { WorkspaceSnapshot } from '../../shared/contracts'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isArray(value: unknown): value is unknown[] {
  return Array.isArray(value)
}

function retainEqual<T>(previous: T, next: T): T {
  if (Object.is(previous, next)) return previous
  if (isArray(previous) && isArray(next)) {
    let unchanged = previous.length === next.length
    for (let index = 0; index < next.length; index++) {
      next[index] = retainEqual(previous[index], next[index])
      if (!Object.is(previous[index], next[index])) unchanged = false
    }
    return unchanged ? previous : next
  }
  if (isRecord(previous) && isRecord(next)) {
    const keys = Object.keys(next)
    let unchanged = Object.keys(previous).length === keys.length
    const target: Record<string, unknown> = next
    for (const key of keys) {
      target[key] = retainEqual(previous[key], next[key])
      if (!Object.hasOwn(previous, key) || !Object.is(previous[key], target[key])) unchanged = false
    }
    return unchanged ? previous : next
  }
  return next
}

export function reconcileSnapshot(
  previous: WorkspaceSnapshot | null,
  next: WorkspaceSnapshot,
): WorkspaceSnapshot {
  return previous ? retainEqual(previous, next) : next
}
