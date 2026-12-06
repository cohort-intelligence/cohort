import { createLowlight } from 'lowlight'
import javascript from 'highlight.js/lib/languages/javascript'
import typescript from 'highlight.js/lib/languages/typescript'
import json from 'highlight.js/lib/languages/json'
import css from 'highlight.js/lib/languages/css'
import xml from 'highlight.js/lib/languages/xml'
import markdown from 'highlight.js/lib/languages/markdown'
import yaml from 'highlight.js/lib/languages/yaml'
import python from 'highlight.js/lib/languages/python'
import bash from 'highlight.js/lib/languages/bash'
import powershell from 'highlight.js/lib/languages/powershell'
import { errorMessage } from '../../shared/contracts/errors'
import type { HighlightNode, HighlightResult } from './highlight'

const lowlight = createLowlight({
  javascript,
  typescript,
  json,
  css,
  xml,
  markdown,
  yaml,
  python,
  bash,
  powershell,
})
type Node = ReturnType<typeof lowlight.highlight>['children'][number]
const tokenClass = /^(hljs-[a-z\d_-]+|[a-z\d]+_)$/i

self.onmessage = (event: MessageEvent<{ language: string; content: string }>) => {
  let count = 0
  const convert = (node: Node): HighlightNode => {
    if (++count > 50_000) throw new Error('The syntax token limit was exceeded.')
    if (node.type === 'text') return { type: 'text', value: node.value }
    if (node.type !== 'element' || node.tagName !== 'span')
      throw new Error('Unsupported syntax token structure.')
    const values = node.properties.className
    const classes = Array.isArray(values)
      ? values.filter(
          (value): value is string => typeof value === 'string' && tokenClass.test(value),
        )
      : []
    return { type: 'token', classes, children: node.children.map(convert) }
  }
  let result: HighlightResult
  try {
    result = {
      nodes: lowlight.highlight(event.data.language, event.data.content).children.map(convert),
      error: null,
    }
  } catch (error) {
    result = {
      nodes: null,
      error: `Syntax highlighting failed: ${errorMessage(error)}. Plain text is shown.`,
    }
  }
  self.postMessage(result)
}
