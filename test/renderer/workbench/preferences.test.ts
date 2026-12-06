import { describe, expect, it, vi } from 'vitest'
import {
  addWorkbenchTab,
  emptyWorkbenchView,
  type WorkbenchPreferences,
} from '../../../src/shared/workbench'
import {
  loadWorkbenchPreferences,
  saveWorkbenchPreferences,
  updateWorkbenchDirectory,
  workbenchDimensions,
  WORKBENCH_STORAGE_KEY,
} from '../../../src/renderer/workbench/preferences'

describe('workbench display preferences', () => {
  it('switches at actual 711/710px and preserves a preferred width while clamping', () => {
    expect(workbenchDimensions(711, 460)).toEqual({ compact: false, maximum: 360, width: 360 })
    expect(workbenchDimensions(710, 460)).toEqual({ compact: true, maximum: 360, width: 360 })
    expect(workbenchDimensions(900, 1200).width).toBe(549)
    expect(workbenchDimensions(1400, 1200)).toEqual({
      compact: false,
      maximum: 1049,
      width: 1049,
    })
    expect(workbenchDimensions(2400, 1200).width).toBe(1200)
  })

  it('restores a validated display-only state and reports corrupt/unavailable storage', () => {
    const state: WorkbenchPreferences = {
      version: 2,
      directories: {
        root: {
          ...addWorkbenchTab(
            addWorkbenchTab(emptyWorkbenchView(), 'files', 'files-tab'),
            'terminal',
            'terminal-tab',
          ),
          width: 1200,
        },
      },
    }
    const setItem = vi.fn()
    saveWorkbenchPreferences(state, { setItem })
    expect(setItem).toHaveBeenCalledWith(WORKBENCH_STORAGE_KEY, JSON.stringify(state))
    expect(loadWorkbenchPreferences({ getItem: () => JSON.stringify(state) })).toEqual({
      state,
      error: null,
    })
    const broken = loadWorkbenchPreferences({ getItem: () => '{not json' })
    expect(broken.state.directories).toEqual({})
    expect(broken.error).toContain('Conversations are retained')
    const unavailable = loadWorkbenchPreferences({
      getItem: () => {
        throw new Error('Access denied')
      },
    })
    expect(unavailable.error).toContain('Access denied')
    expect(() =>
      saveWorkbenchPreferences(state, {
        setItem: () => {
          throw new Error('Full')
        },
      }),
    ).toThrow('Full')
  })

  it('keeps bounded LRU display state without evicting live-directory preferences', () => {
    let state: WorkbenchPreferences = { version: 2, directories: {} }
    for (let index = 0; index < 40; index++) {
      vi.spyOn(Date, 'now').mockReturnValue(index)
      const key = `directory-${index}`
      state = updateWorkbenchDirectory(
        state,
        key,
        addWorkbenchTab(emptyWorkbenchView(), 'files', `files-${index}`),
        ['directory-0'],
      )
    }
    vi.restoreAllMocks()
    expect(Object.keys(state.directories)).toHaveLength(32)
    expect(state.directories['directory-0']).toBeDefined()
    expect(state.directories['directory-39']).toBeDefined()
    expect(state.directories['directory-1']).toBeUndefined()
    expect(JSON.stringify(state)).not.toContain('pid')
    expect(JSON.stringify(state)).not.toContain('sourceId')
    expect(JSON.stringify(state)).not.toContain('content')
  })
})
