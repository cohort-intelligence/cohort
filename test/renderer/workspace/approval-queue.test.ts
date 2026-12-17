import { describe, expect, it } from 'vitest'
import {
  approvalSelection,
  defaultApprovalDetailsExpanded,
  hasApprovalDetails,
  resolveApprovalAnswer,
  selectApprovalChoice,
  selectApprovalCustom,
  updateApprovalCustomText,
} from '../../../src/renderer/workspace/approval-queue'

const requests = (...ids: string[]) => ids.map((id) => ({ id }))

describe('approval queue selection', () => {
  it('keeps the selected request when new requests arrive or the snapshot is reordered', () => {
    const selection = { id: 'second', index: 1 }
    expect(approvalSelection(requests('new', 'first', 'second', 'last'), selection)).toEqual({
      id: 'second',
      index: 2,
    })
    expect(approvalSelection(requests('second', 'first'), selection)).toEqual({
      id: 'second',
      index: 0,
    })
  })

  it('advances to the next request at the same position after the selected one is removed', () => {
    expect(approvalSelection(requests('first', 'third'), { id: 'second', index: 1 })).toEqual({
      id: 'third',
      index: 1,
    })
  })

  it('returns to the preceding request when the last request is removed', () => {
    expect(approvalSelection(requests('first'), { id: 'second', index: 1 })).toEqual({
      id: 'first',
      index: 0,
    })
  })

  it('handles empty queues and selects the first request when work resumes', () => {
    const empty = approvalSelection([], { id: 'last', index: 4 })
    expect(empty).toEqual({ id: undefined, index: 0 })
    expect(approvalSelection(requests('new'), empty)).toEqual({ id: 'new', index: 0 })
  })
})

describe('approval answer drafts', () => {
  const hybrid = { choices: ['Local cache', 'Remote API'], allowFreeform: true }
  const fixed = { choices: ['Option A', 'Option B'], allowFreeform: false }
  const freeformOnly = { choices: [], allowFreeform: true }

  it('keeps preset selection and custom text decoupled when toggling between them', () => {
    let draft = updateApprovalCustomText(undefined, 'Use hybrid cache')
    expect(resolveApprovalAnswer(hybrid, draft)).toBe('Use hybrid cache')

    draft = selectApprovalChoice(draft, 1)
    expect(draft.customText).toBe('Use hybrid cache')
    expect(resolveApprovalAnswer(hybrid, draft)).toBe('Remote API')

    draft = selectApprovalCustom(draft)
    expect(resolveApprovalAnswer(hybrid, draft)).toBe('Use hybrid cache')
  })

  it('handles choices-only and freeform-only approvals safely', () => {
    expect(resolveApprovalAnswer(fixed, undefined)).toBe('')
    expect(resolveApprovalAnswer(fixed, updateApprovalCustomText(undefined, 'Disallowed'))).toBe('')
    expect(resolveApprovalAnswer(fixed, selectApprovalChoice(undefined, 0))).toBe('Option A')
    expect(
      resolveApprovalAnswer(freeformOnly, updateApprovalCustomText(undefined, 'Custom reply')),
    ).toBe('Custom reply')
  })

  it('omits empty request details and defaults details collapsed when choices are shown', () => {
    expect(hasApprovalDetails({ detail: '   ' })).toBe(false)
    expect(hasApprovalDetails({ detail: 'Inspect git status' })).toBe(true)
    expect(
      hasApprovalDetails({
        detail: '',
        tool: { toolId: 'shell', identity: 'shell', defaultScope: 'once', scopes: ['once'] },
      }),
    ).toBe(true)
    expect(defaultApprovalDetailsExpanded({ choices: ['A'] })).toBe(false)
    expect(defaultApprovalDetailsExpanded({ choices: [] })).toBe(true)
  })
})
