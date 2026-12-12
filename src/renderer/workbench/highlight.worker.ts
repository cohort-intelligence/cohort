import { common, createLowlight } from 'lowlight'
import cmake from 'highlight.js/lib/languages/cmake'
import dart from 'highlight.js/lib/languages/dart'
import dockerfile from 'highlight.js/lib/languages/dockerfile'
import dos from 'highlight.js/lib/languages/dos'
import elixir from 'highlight.js/lib/languages/elixir'
import groovy from 'highlight.js/lib/languages/groovy'
import haskell from 'highlight.js/lib/languages/haskell'
import http from 'highlight.js/lib/languages/http'
import latex from 'highlight.js/lib/languages/latex'
import nginx from 'highlight.js/lib/languages/nginx'
import powershell from 'highlight.js/lib/languages/powershell'
import protobuf from 'highlight.js/lib/languages/protobuf'
import scala from 'highlight.js/lib/languages/scala'
import { errorMessage } from '../../shared/contracts/errors'
import type {
  HighlightNode,
  HighlightResult,
  HighlightWorkerRequest,
  HighlightWorkerResponse,
} from './highlight'

const lowlight = createLowlight({
  ...common,
  cmake,
  dart,
  dockerfile,
  dos,
  elixir,
  groovy,
  haskell,
  http,
  latex,
  nginx,
  powershell,
  protobuf,
  scala,
})
type Node = ReturnType<typeof lowlight.highlight>['children'][number]
const tokenClass = /^(hljs-[a-z\d_-]+|[a-z\d]+_)$/i

self.onmessage = (event: MessageEvent<HighlightWorkerRequest>) => {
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
  const response: HighlightWorkerResponse =
    event.data.id === undefined ? result : { ...result, id: event.data.id }
  self.postMessage(response)
}
