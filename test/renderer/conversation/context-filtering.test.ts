import { describe, expect, it } from 'vitest'
import { filterContextFiles } from '../../../src/renderer/conversation/context-filtering'

describe('context path filtering', () => {
  const files = [
    { path: 'src/Feature.ts', language: 'typescript' },
    { path: 'src/components/View.tsx', language: 'typescript' },
    { path: 'README.md', language: 'markdown' },
  ]

  it('matches a case-insensitive path fragment after trimming the search', () => {
    expect(filterContextFiles(files, '  SRC/FEATURE  ')).toEqual([files[0]])
    expect(filterContextFiles(files, 'components')).toEqual([files[1]])
  })

  it('accepts either path separator without rewriting source paths', () => {
    expect(filterContextFiles(files, 'src\\components')).toEqual([files[1]])
    expect(filterContextFiles([{ path: 'src\\Feature.ts' }], 'src/feature')).toEqual([
      { path: 'src\\Feature.ts' },
    ])
  })

  it('returns all files in source order for an empty search', () => {
    expect(filterContextFiles(files, ' \n ')).toEqual(files)
    expect(filterContextFiles(files, '')).not.toBe(files)
  })

  it('returns no results for a missing path and handles an empty project', () => {
    expect(filterContextFiles(files, 'missing')).toEqual([])
    expect(filterContextFiles([], 'src')).toEqual([])
  })

  it('does not mutate the input or replace file identities', () => {
    const source = Object.freeze([...files])
    expect(filterContextFiles(source, 'src')).toEqual(files.slice(0, 2))
    expect(filterContextFiles(source, 'src')[0]).toBe(files[0])
    expect(source).toEqual(files)
  })
})
