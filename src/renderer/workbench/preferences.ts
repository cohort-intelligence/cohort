import { errorMessage } from '../../shared/contracts/errors'
import {
  WORKBENCH_LIMITS,
  workbenchPreferencesSchema,
  type WorkbenchPreferences,
  type WorkbenchView,
} from '../../shared/workbench'

export const WORKBENCH_STORAGE_KEY = 'cohort:workbench:v2'
const MAX_SAVED_BYTES = 1024 * 1024

export function loadWorkbenchPreferences(storage: Pick<Storage, 'getItem'> = localStorage): {
  state: WorkbenchPreferences
  error: string | null
} {
  try {
    const content = storage.getItem(WORKBENCH_STORAGE_KEY)
    if (content && new TextEncoder().encode(content).byteLength > MAX_SAVED_BYTES)
      throw new Error('Workbench preferences exceed 1 MiB.')
    return {
      state: content
        ? workbenchPreferencesSchema.parse(JSON.parse(content))
        : { version: 2, directories: {} },
      error: null,
    }
  } catch (error) {
    return {
      state: { version: 2, directories: {} },
      error: `Saved workbench state could not be restored: ${errorMessage(error)}. Conversations are retained; tools start fresh.`,
    }
  }
}

export function saveWorkbenchPreferences(
  preferences: WorkbenchPreferences,
  storage: Pick<Storage, 'setItem'> = localStorage,
): void {
  const content = JSON.stringify(preferences)
  if (new TextEncoder().encode(content).byteLength > MAX_SAVED_BYTES)
    throw new Error(
      'Workbench preferences exceed 1 MiB. Close unused tabs or reduce saved drafts and expanded folders, then try again.',
    )
  storage.setItem(WORKBENCH_STORAGE_KEY, content)
}

export function updateWorkbenchDirectory(
  preferences: WorkbenchPreferences,
  key: string,
  view: WorkbenchView,
  retained: readonly string[] = [],
): WorkbenchPreferences {
  const directories = { ...preferences.directories, [key]: { ...view, touched: Date.now() } }
  const protectedKeys = new Set([key, ...retained])
  const ordered = Object.entries(directories).sort(
    ([leftKey, left], [rightKey, right]) =>
      Number(protectedKeys.has(rightKey)) - Number(protectedKeys.has(leftKey)) ||
      right.touched - left.touched ||
      leftKey.localeCompare(rightKey),
  )
  return {
    version: 2,
    directories: Object.fromEntries(ordered.slice(0, WORKBENCH_LIMITS.savedDirectories)),
  }
}

export function workbenchDimensions(available: number, preferred: number) {
  const compact = available < WORKBENCH_LIMITS.split
  const maximum = Math.max(WORKBENCH_LIMITS.minimum, available - WORKBENCH_LIMITS.conversation - 1)
  return {
    compact,
    maximum,
    width: Math.min(maximum, Math.max(WORKBENCH_LIMITS.minimum, preferred)),
  }
}
