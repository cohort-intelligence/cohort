import { describe, expect, it } from 'vitest'
import {
  buildFileTree,
  fileAncestors,
  visibleFileNodes,
} from '../../../src/renderer/workbench/file-tree'

describe('indexed folder hierarchy', () => {
  it('sorts folders first, then stable numeric names, preserving exact duplicate basenames', () => {
    const files = ['z.txt', 'src/item10.ts', 'tests/item2.ts', 'src/item2.ts', 'a.txt'].map(
      (path) => ({ path, size: 1 }),
    )
    const tree = buildFileTree(files)
    expect(tree.map((node) => node.path)).toEqual(['src', 'tests', 'a.txt', 'z.txt'])
    expect(tree[0]!.children.map((node) => node.path)).toEqual(['src/item2.ts', 'src/item10.ts'])
    expect(tree[1]!.children[0]!.path).toBe('tests/item2.ts')
    expect(buildFileTree([...files].reverse())).toEqual(tree)
  })

  it('filters complete paths case-insensitively without changing stored expansion', () => {
    const files = ['src/deep/feature.ts', 'src/other.ts', 'tests/feature.ts'].map((path) => ({
      path,
      size: 1,
    }))
    const tree = buildFileTree(files, 'DEEP/FEATURE')
    expect(tree).toMatchObject([
      {
        path: 'src',
        children: [{ path: 'src/deep', children: [{ path: 'src/deep/feature.ts' }] }],
      },
    ])
    expect(fileAncestors('src/deep/feature.ts')).toEqual(['src', 'src/deep'])
  })

  it('builds a 10,000-file index while mounting only expanded descendants', () => {
    const files = Array.from({ length: 10_000 }, (_, index) => ({
      path: `folder${Math.floor(index / 100)}/file${index % 100}.ts`,
      size: 1,
    }))
    const tree = buildFileTree(files)
    expect(tree).toHaveLength(100)
    expect(visibleFileNodes(tree, new Set())).toHaveLength(100)
    expect(visibleFileNodes(tree, new Set(['folder0']))).toHaveLength(200)
    expect(visibleFileNodes(tree, new Set(tree.map((node) => node.path)))).toHaveLength(10_100)
  })
})
