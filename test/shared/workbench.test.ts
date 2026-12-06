import { describe, expect, it } from 'vitest'
import { ipcArguments } from '../../src/shared/ipc'
import {
  WORKBENCH_LIMITS,
  addWorkbenchTab,
  emptyWorkbenchView,
  removeWorkbenchTab,
  sameWorkbenchScope,
  workbenchTabLabel,
  workbenchPreferencesSchema,
  type WorkbenchView,
} from '../../src/shared/workbench'
import { terminalSizeSchema } from '../../src/shared/terminal'

describe('workbench contracts', () => {
  it('derives the exact 711px split threshold from the two minimum columns and divider', () => {
    expect(WORKBENCH_LIMITS.split).toBe(
      WORKBENCH_LIMITS.conversation + WORKBENCH_LIMITS.minimum + 1,
    )
    expect(WORKBENCH_LIMITS.filesSplit).toBe(420)
  })

  it('bounds local preferences and never persists a process ID or transcript', () => {
    const value = { version: 2, directories: { canonical: emptyWorkbenchView() } }
    expect(workbenchPreferencesSchema.parse(value)).toEqual(value)
    expect(
      workbenchPreferencesSchema.safeParse({
        ...value,
        directories: { canonical: { ...emptyWorkbenchView(), pid: 1234 } },
      }).success,
    ).toBe(false)
    expect(
      workbenchPreferencesSchema.safeParse({
        ...value,
        directories: {
          canonical: {
            ...emptyWorkbenchView(),
            tabs: [
              { id: 'terminal', kind: 'terminal', ordinal: 1 },
              { id: 'terminal', kind: 'terminal', ordinal: 2 },
            ],
            active: 'terminal',
          },
        },
      }).success,
    ).toBe(false)
  })

  it('does not allow renderer-chosen executables, cwd, environment or terminal owner', () => {
    const scope = { projectId: 'project', directoryKey: 'canonical', sourceId: 'epoch' }
    expect(ipcArguments.terminalPrepare.parse([scope, 'terminal-tab'])).toEqual([
      scope,
      'terminal-tab',
    ])
    expect(ipcArguments.terminalPrepare.safeParse([scope]).success).toBe(false)
    for (const property of ['cwd', 'env', 'executable', 'owner']) {
      expect(
        ipcArguments.terminalPrepare.safeParse([
          { ...scope, [property]: 'injected' },
          'terminal-tab',
        ]).success,
      ).toBe(false)
    }
    expect(terminalSizeSchema.safeParse({ columns: 0, rows: 0 }).success).toBe(false)
    expect(terminalSizeSchema.safeParse({ columns: 1001, rows: 20 }).success).toBe(false)
    expect(terminalSizeSchema.safeParse({ columns: 80, rows: 501 }).success).toBe(false)
    expect(terminalSizeSchema.safeParse({ columns: 80.5, rows: 20 }).success).toBe(false)
  })

  it('reuses singleton views and numbers only repeated Terminal tabs without changing their identities', () => {
    let view: WorkbenchView = addWorkbenchTab(emptyWorkbenchView(), 'terminal', 'terminal-1')
    expect(workbenchTabLabel(view.tabs[0]!, view.tabs)).toBe('Terminal')
    view = addWorkbenchTab(view, 'files', 'files-1')
    view = addWorkbenchTab(view, 'files', 'files-2')
    expect(view.active).toBe('files-1')
    view = addWorkbenchTab(view, 'terminal', 'terminal-2')
    expect(view.tabs.map((tab) => workbenchTabLabel(tab, view.tabs))).toEqual([
      'Files',
      'Terminal 1',
      'Terminal 2',
    ])
    expect(view.active).toBe('terminal-2')
    expect(view.tabs[0]).toMatchObject({ path: null, query: '', folders: [], scroll: 0 })
    expect(
      workbenchPreferencesSchema.safeParse({ version: 2, directories: { root: view } }).success,
    ).toBe(true)
    view = removeWorkbenchTab(view, 'terminal-1')
    expect(view.tabs.map((tab) => workbenchTabLabel(tab, view.tabs))).toEqual(['Files', 'Terminal'])
    expect(view.tabs[1]).toEqual({ id: 'terminal-2', kind: 'terminal', ordinal: 2 })
    view = addWorkbenchTab(view, 'terminal', 'terminal-3')
    expect(view.tabs.map((tab) => workbenchTabLabel(tab, view.tabs))).toEqual([
      'Files',
      'Terminal 2',
      'Terminal 3',
    ])
  })

  it('selects a neighboring instance on close and hides the pane when the last tab closes', () => {
    let view: WorkbenchView = addWorkbenchTab(emptyWorkbenchView(), 'terminal', 'left')
    view = addWorkbenchTab(view, 'terminal', 'middle')
    view = addWorkbenchTab(view, 'terminal', 'right')
    view = { ...view, active: 'middle' }
    view = removeWorkbenchTab(view, 'middle')
    expect(view.active).toBe('right')
    view = removeWorkbenchTab(view, 'left')
    expect(view.active).toBe('right')
    view = removeWorkbenchTab(view, 'right')
    expect(view).toMatchObject({ active: null, tabs: [], open: false })
    expect(removeWorkbenchTab(view, 'unknown')).toBe(view)
  })

  it('reuses the Git Diffs selection and commit draft without changing preference format', () => {
    let view: WorkbenchView = addWorkbenchTab(emptyWorkbenchView(), 'git-diffs', 'git-1')
    view = {
      ...view,
      tabs: view.tabs.map((tab) =>
        tab.kind === 'git-diffs'
          ? { ...tab, group: 'staged' as const, path: 'src/feature.ts', message: 'First review' }
          : tab,
      ),
    }
    view = addWorkbenchTab(view, 'git-diffs', 'git-2')
    expect(view.active).toBe('git-1')
    view = addWorkbenchTab(view, 'files', 'files')
    expect(view.tabs.map((tab) => workbenchTabLabel(tab, view.tabs))).toEqual([
      'Files',
      'Git Diffs',
    ])
    expect(view.tabs[1]).toMatchObject({
      group: 'staged',
      path: 'src/feature.ts',
      message: 'First review',
    })
    const preferences = { version: 2, directories: { root: view } }
    expect(workbenchPreferencesSchema.parse(preferences)).toEqual(preferences)
  })

  it.each(['files', 'git-diffs'] as const)(
    'restores one %s view per directory, preserving the active view and every Terminal',
    (kind) => {
      let view: WorkbenchView = addWorkbenchTab(emptyWorkbenchView(), 'files', 'files')
      view = addWorkbenchTab(view, 'terminal', 'terminal')
      view = addWorkbenchTab(view, 'git-diffs', 'git')
      const duplicate =
        kind === 'files'
          ? {
              id: 'active-view',
              kind,
              ordinal: 2,
              path: 'src/active.ts',
              folders: ['src'],
              query: 'active',
              scroll: 160,
            }
          : {
              id: 'active-view',
              kind,
              ordinal: 2,
              path: 'src/active.ts',
              group: 'staged' as const,
              message: 'Keep this commit draft',
            }
      const restored = workbenchPreferencesSchema.parse({
        version: 2,
        directories: {
          root: {
            ...view,
            tabs: view.tabs.flatMap((tab) => (tab.kind === kind ? [tab, duplicate] : [tab])),
            active: duplicate.id,
          },
          other: view,
        },
      })
      expect(restored.directories.root!.active).toBe(duplicate.id)
      expect(restored.directories.root!.tabs.filter((tab) => tab.kind === kind)).toEqual([
        duplicate,
      ])
      expect(restored.directories.root!.tabs.find((tab) => tab.kind === 'terminal')).toEqual({
        id: 'terminal',
        kind: 'terminal',
        ordinal: 1,
      })
      expect(restored.directories.other).toEqual(view)
    },
  )

  it('rejects a missing active instance and bounds the number of saved tool tabs', () => {
    let view = emptyWorkbenchView()
    view = addWorkbenchTab(view, 'files', 'files')
    view = addWorkbenchTab(view, 'git-diffs', 'git')
    for (let index = 0; index < WORKBENCH_LIMITS.savedTabs - 2; index++)
      view = addWorkbenchTab(view, 'terminal', `terminal-${index}`)
    expect(() => addWorkbenchTab(view, 'terminal', 'overflow')).toThrow('32 tabs')
    expect(addWorkbenchTab(view, 'files', 'another-file-view').active).toBe('files')
    expect(addWorkbenchTab(view, 'git-diffs', 'another-git-view').active).toBe('git')
    expect(view.tabs).toHaveLength(WORKBENCH_LIMITS.savedTabs)
    expect(
      workbenchPreferencesSchema.safeParse({
        version: 2,
        directories: { root: { ...view, active: 'missing' } },
      }).success,
    ).toBe(false)
  })

  it('treats a source token as stale independently of stable directory identity', () => {
    const scope = { projectId: 'project', directoryKey: 'canonical', sourceId: 'epoch' }
    expect(sameWorkbenchScope(scope, { ...scope })).toBe(true)
    expect(sameWorkbenchScope(scope, { ...scope, sourceId: 'new-head' })).toBe(false)
    expect(sameWorkbenchScope(scope, { ...scope, directoryKey: 'other-worktree' })).toBe(false)
  })
})
