import { describe, expect, it, vi } from 'vitest'
import {
  ATTACHMENT_LIMITS,
  LINK_URL_LIMIT,
  linkAttachmentSchema,
} from '../../../src/shared/attachments'
import { emptyWorkspaceView } from '../../../src/shared/tabs'
import { loadWorkspaceUI, saveWorkspaceUI } from '../../../src/renderer/workspace/ui-storage'
import { workspaceError } from '../../../src/renderer/workspace/workspace-errors'

describe('workspace navigation storage', () => {
  it('starts fresh without reading older storage keys', () => {
    const getItem = vi.fn(() => null)
    expect(loadWorkspaceUI({ getItem })).toEqual({ state: emptyWorkspaceView(), error: null })
    expect(getItem.mock.calls).toEqual([['cohort:ui:v2']])
  })

  it('retains image draft metadata without migrating removed goal fields', () => {
    const image = {
      id: 'a'.repeat(64),
      name: 'screen.png',
      kind: 'image' as const,
      mediaType: 'image/png',
      bytes: 100,
    }
    const state = { ...emptyWorkspaceView(), imageDrafts: { recipient: [image] } }
    expect(loadWorkspaceUI({ getItem: () => JSON.stringify(state) })).toEqual({
      state,
      error: null,
    })
    const incompatible = loadWorkspaceUI({ getItem: () => JSON.stringify({ ...state, goals: {} }) })
    expect(incompatible.error).toContain('could not be restored')
  })

  it('prefers v2 without reading v1 or changing the persisted shape', () => {
    const state = { ...emptyWorkspaceView(), drafts: { draft: 'text' }, scrolls: { draft: 12 } }
    const getItem = vi.fn(() => JSON.stringify(state))
    expect(loadWorkspaceUI({ getItem })).toEqual({ state, error: null })
    expect(getItem.mock.calls).toEqual([['cohort:ui:v2']])
    const setItem = vi.fn()
    saveWorkspaceUI(state, { setItem })
    expect(setItem).toHaveBeenCalledWith('cohort:ui:v2', JSON.stringify(state))
  })

  it('round-trips normalized HTTPS links in their own conversation drafts', () => {
    const state = {
      ...emptyWorkspaceView(),
      drafts: { recipient: 'Review these references' },
      linkDrafts: {
        recipient: ['  HTTPS://EXAMPLE.COM/pull/42?tab=files#changes  '],
        another: ['https://example.org/design'],
      },
    }
    const setItem = vi.fn()
    saveWorkspaceUI(state, { setItem })
    const loaded = loadWorkspaceUI({ getItem: () => setItem.mock.calls[0]?.[1] })
    expect(loaded).toEqual({
      state: {
        ...state,
        linkDrafts: {
          recipient: ['https://example.com/pull/42?tab=files#changes'],
          another: ['https://example.org/design'],
        },
      },
      error: null,
    })
  })

  it('rejects link drafts that exceed the attachment limit', () => {
    const state = {
      ...emptyWorkspaceView(),
      linkDrafts: {
        recipient: Array.from(
          { length: ATTACHMENT_LIMITS.count + 1 },
          (_, index) => `https://example.com/${index}`,
        ),
      },
    }
    expect(loadWorkspaceUI({ getItem: () => JSON.stringify(state) }).error).toContain(
      'could not be restored',
    )
  })

  it.each([
    'file:///local/file',
    'javascript:example()',
    'http://example.com/',
    'https://user:password@example.com/',
    '//example.com/',
    'https://',
    `https://example.com/${'x'.repeat(LINK_URL_LIMIT)}`,
  ])('does not accept %s as a link attachment', (value) => {
    expect(linkAttachmentSchema.safeParse(value).success).toBe(false)
  })

  it('reports broken v2 rather than silently falling back to legacy histories', () => {
    const getItem = vi.fn(() => 'invalid JSON')
    const result = loadWorkspaceUI({ getItem })
    expect(result.state).toEqual(emptyWorkspaceView())
    expect(result.error).toMatch(/^Saved view state could not be restored: /)
    expect(result.error).toMatch(/Histories are retained; navigation starts fresh\.$/)
    expect(getItem).toHaveBeenCalledTimes(1)
  })

  it('contains read failures and leaves save failures to the existing workspace report path', () => {
    const getItem = vi.fn(() => {
      throw new Error('denied')
    })
    expect(loadWorkspaceUI({ getItem }).error).toBe(
      'Saved view state could not be restored: denied. Histories are retained; navigation starts fresh.',
    )
    expect(() =>
      saveWorkspaceUI(emptyWorkspaceView(), {
        setItem: () => {
          throw new Error('full')
        },
      }),
    ).toThrow('full')
  })
})

describe('workspace error presentation', () => {
  it('preserves operation, storage, scan and connection precedence', () => {
    expect(workspaceError('operation', 'storage', 'scan', 'connection')).toEqual({
      message: 'operation',
      connection: false,
    })
    expect(workspaceError(null, 'storage', 'scan', 'connection')).toEqual({
      message: 'storage',
      connection: false,
    })
    expect(workspaceError(null, null, 'scan', 'connection')).toEqual({
      message: 'scan',
      connection: false,
    })
    expect(workspaceError(null, null, undefined, 'connection')).toEqual({
      message: 'connection',
      connection: true,
    })
  })

  it('retains the existing distinction between nullish message precedence and truthy retry flags', () => {
    expect(workspaceError('', null, undefined, 'connection')).toEqual({
      message: '',
      connection: true,
    })
  })
})
