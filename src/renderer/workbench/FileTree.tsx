import { ChevronRight, File, Folder, FolderOpen } from 'lucide-react'
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { visibleFileNodes, type FileTreeNode } from './file-tree'

export function FileTree({
  nodes,
  folders,
  filtered,
  selected,
  toggle,
  select,
}: {
  nodes: FileTreeNode[]
  folders: string[]
  filtered: boolean
  selected: string | null
  toggle(path: string): void
  select(path: string): void
}) {
  const id = useId()
  const tree = useRef<HTMLUListElement>(null)
  const [focus, setFocus] = useState<string | null>(null)
  useEffect(() => {
    setFocus(selected)
  }, [selected])
  const [filterCollapsed, setFilterCollapsed] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    setFilterCollapsed(new Set())
  }, [nodes])
  const expanded = useMemo(() => {
    if (!filtered) return new Set(folders)
    const result = new Set<string>()
    const add = (items: FileTreeNode[]): void => {
      for (const node of items) {
        if (node.kind === 'folder' && !filterCollapsed.has(node.path)) result.add(node.path)
        add(node.children)
      }
    }
    add(nodes)
    return result
  }, [nodes, folders, filtered, filterCollapsed])
  const visible = useMemo(() => visibleFileNodes(nodes, expanded), [nodes, expanded])
  const currentPath = visible.some((node) => node.path === focus) ? focus : visible[0]?.path
  const itemId = (path: string): string => `${id}-${encodeURIComponent(path)}`
  const focusPath = (path: string): void => {
    setFocus(path)
    requestAnimationFrame(() =>
      document
        .getElementById(itemId(path))
        ?.querySelector('.file-tree-row')
        ?.scrollIntoView({ block: 'nearest' }),
    )
  }
  const toggleFolder = (path: string): void => {
    if (filtered)
      setFilterCollapsed((previous) => {
        const next = new Set(previous)
        if (next.has(path)) next.delete(path)
        else next.add(path)
        return next
      })
    else toggle(path)
  }
  const activate = (node: FileTreeNode): void => {
    focusPath(node.path)
    if (node.kind === 'folder') toggleFolder(node.path)
    else select(node.path)
  }
  const keyDown = (event: KeyboardEvent<HTMLUListElement>): void => {
    const index = visible.findIndex((node) => node.path === currentPath)
    const node = visible[index]
    if (!node) return
    if (event.key === 'ArrowDown') focusPath(visible[Math.min(index + 1, visible.length - 1)]!.path)
    else if (event.key === 'ArrowUp') focusPath(visible[Math.max(index - 1, 0)]!.path)
    else if (event.key === 'Home') focusPath(visible[0]!.path)
    else if (event.key === 'End') focusPath(visible.at(-1)!.path)
    else if (event.key === 'ArrowRight') {
      if (node.kind === 'folder' && !expanded.has(node.path)) toggleFolder(node.path)
      else if (node.kind === 'folder' && node.children[0]) focusPath(node.children[0].path)
    } else if (event.key === 'ArrowLeft') {
      if (node.kind === 'folder' && expanded.has(node.path)) toggleFolder(node.path)
      else {
        const index = node.path.lastIndexOf('/')
        const parent = index < 0 ? '' : node.path.slice(0, index)
        if (parent) focusPath(parent)
      }
    } else if (event.key === 'Enter') activate(node)
    else if (event.key === ' ') {
      event.preventDefault()
      return
    } else return
    event.preventDefault()
  }
  const rows = (items: FileTreeNode[]): ReactNode[] =>
    items.map((node) => (
      <li
        id={itemId(node.path)}
        key={node.path}
        role="treeitem"
        aria-selected={node.kind === 'file' ? selected === node.path : undefined}
        aria-expanded={node.kind === 'folder' ? expanded.has(node.path) : undefined}
        aria-label={node.path}
        className={`file-tree-item${currentPath === node.path ? ' tree-cursor' : ''}`}
      >
        <div
          className={`file-tree-row${node.path === selected ? ' selected' : ''}`}
          title={node.path}
          onClick={() => {
            tree.current?.focus()
            activate(node)
          }}
        >
          {node.kind === 'folder' ? (
            <>
              <ChevronRight
                className="file-tree-chevron"
                data-expanded={expanded.has(node.path)}
                size={12}
              />
              {expanded.has(node.path) ? <FolderOpen size={14} /> : <Folder size={14} />}
            </>
          ) : (
            <>
              <span className="file-tree-spacer" />
              <File size={14} />
            </>
          )}
          <span className="file-tree-name">{node.name}</span>
        </div>
        {node.kind === 'folder' && expanded.has(node.path) && (
          <ul role="group">{rows(node.children)}</ul>
        )}
      </li>
    ))
  return (
    <ul
      ref={tree}
      className="file-tree"
      role="tree"
      aria-label="Project files"
      aria-activedescendant={currentPath ? itemId(currentPath) : undefined}
      tabIndex={0}
      onKeyDown={keyDown}
      onKeyUp={(event) => {
        if (event.key === ' ') {
          event.preventDefault()
          const node = visible.find((item) => item.path === currentPath)
          if (node) activate(node)
        }
      }}
    >
      {rows(nodes)}
    </ul>
  )
}
