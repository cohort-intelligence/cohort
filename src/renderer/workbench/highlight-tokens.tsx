import type { ReactNode } from 'react'
import type { HighlightNode } from './highlight'

export function renderHighlightTokens(nodes: HighlightNode[]): ReactNode[] {
  return nodes.map((node, index) =>
    node.type === 'text' ? (
      node.value
    ) : (
      <span className={node.classes.join(' ')} key={index}>
        {renderHighlightTokens(node.children)}
      </span>
    ),
  )
}
