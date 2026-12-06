import { describe, expect, it } from 'vitest'
import { TERMINAL_LIMITS } from '../../../src/shared/terminal'
import { terminalInputChunks } from '../../../src/renderer/workbench/terminal-input'

describe('ordered terminal input', () => {
  it('preserves long Unicode paste exactly without splitting surrogate pairs or exceeding IPC bytes', () => {
    const text = `${'a'.repeat(16_383)}${'🙂文件'.repeat(30_000)}\r\n`
    const chunks = terminalInputChunks(text)
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.join('')).toBe(text)
    for (const chunk of chunks) {
      expect(Buffer.byteLength(chunk)).toBeLessThanOrEqual(TERMINAL_LIMITS.chunkBytes)
      expect(/[\ud800-\udbff]$/.test(chunk)).toBe(false)
      expect(/^[\udc00-\udfff]/.test(chunk)).toBe(false)
    }
    expect(terminalInputChunks('')).toEqual([])
  })
})
