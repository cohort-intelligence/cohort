import { describe, expect, it } from 'vitest'
import { approvalSelection } from '../../../src/renderer/workspace/approval-queue'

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
