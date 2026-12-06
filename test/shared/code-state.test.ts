import { describe, expect, it } from 'vitest'
import { sameCodeState } from '../../src/shared/code-state'

describe('evidence Code States', () => {
  const state = { id: 'content', head: 'commit-a', capturedAt: 1, fileCount: 1 }

  it('requires matching content and Git baseline, not matching timestamps', () => {
    expect(sameCodeState(state, { ...state, capturedAt: 2 })).toBe(true)
    expect(sameCodeState(state, { ...state, head: 'commit-b' })).toBe(false)
    expect(sameCodeState(state, { ...state, id: 'changed-content' })).toBe(false)
  })
})
