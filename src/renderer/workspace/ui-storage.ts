import { errorMessage } from '../../shared/contracts'
import { emptyWorkspaceView, parseWorkspaceView, type WorkspaceView } from '../../shared/tabs'

const UI_STORAGE_KEY = 'cohort:ui:v2'

export function loadWorkspaceUI(storage?: Pick<Storage, 'getItem'>): {
  state: WorkspaceView
  error: string | null
} {
  try {
    const source = storage ?? localStorage
    const content = source.getItem(UI_STORAGE_KEY)
    return {
      state: content ? parseWorkspaceView(content) : emptyWorkspaceView(),
      error: null,
    }
  } catch (failure) {
    return {
      state: emptyWorkspaceView(),
      error: `Saved view state could not be restored: ${errorMessage(failure)}. Histories are retained; navigation starts fresh.`,
    }
  }
}

export function saveWorkspaceUI(
  ui: WorkspaceView,
  storage: Pick<Storage, 'setItem'> = localStorage,
): void {
  storage.setItem(UI_STORAGE_KEY, JSON.stringify(ui))
}
