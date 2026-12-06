import type { ProjectFile } from '../../shared/contracts/project'

export interface FileTreeNode {
  path: string
  name: string
  kind: 'folder' | 'file'
  children: FileTreeNode[]
}

interface IndexedNode extends FileTreeNode {
  index: Map<string, IndexedNode>
}

const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })

export function buildFileTree(files: readonly ProjectFile[], query = ''): FileTreeNode[] {
  const root = new Map<string, IndexedNode>()
  const needle = query.trim().toLocaleLowerCase('en')
  for (const file of files) {
    if (needle && !file.path.toLocaleLowerCase('en').includes(needle)) continue
    const parts = file.path.split('/')
    let siblings = root
    let path = ''
    for (const [index, name] of parts.entries()) {
      path = path ? `${path}/${name}` : name
      let node = siblings.get(name)
      if (!node) {
        node = {
          path,
          name,
          kind: index === parts.length - 1 ? 'file' : 'folder',
          children: [],
          index: new Map(),
        }
        siblings.set(name, node)
      }
      siblings = node.index
    }
  }
  const ordered = (nodes: Map<string, IndexedNode>): FileTreeNode[] =>
    [...nodes.values()]
      .sort(
        (left, right) =>
          Number(right.kind === 'folder') - Number(left.kind === 'folder') ||
          collator.compare(left.name, right.name) ||
          left.path.localeCompare(right.path, 'en'),
      )
      .map(({ index, ...node }) => ({ ...node, children: ordered(index) }))
  return ordered(root)
}

export function fileAncestors(path: string): string[] {
  const parts = path.split('/')
  return parts.slice(0, -1).map((_part, index) => parts.slice(0, index + 1).join('/'))
}

export function visibleFileNodes(
  tree: readonly FileTreeNode[],
  expanded: ReadonlySet<string>,
): FileTreeNode[] {
  return tree.flatMap((node) => [
    node,
    ...(node.kind === 'folder' && expanded.has(node.path)
      ? visibleFileNodes(node.children, expanded)
      : []),
  ])
}
