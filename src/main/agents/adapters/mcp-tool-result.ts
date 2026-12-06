import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { serializeToolValue } from '../../tools/errors'
import { isToolResult } from '../../tools/interfaces'

export function mcpToolResult(value: unknown): CallToolResult {
  if (!isToolResult(value)) return { content: [{ type: 'text', text: serializeToolValue(value) }] }
  const content: CallToolResult['content'] = []
  for (const part of value.content) {
    if (part.type !== 'resource') content.push(part)
    else {
      const { uri, mimeType, text, blob } = part.resource
      if (text !== undefined) content.push({ type: 'resource', resource: { uri, mimeType, text } })
      if (blob !== undefined) content.push({ type: 'resource', resource: { uri, mimeType, blob } })
      if (text === undefined && blob === undefined)
        content.push({ type: 'text', text: serializeToolValue(part) })
    }
  }
  if (value.page)
    content.push({
      type: 'text',
      text: `Tool result ${value.page.resultId}: page ${value.page.page}/${value.page.totalPages}. ${value.page.nextPage ? `Continue with read_tool_result({ resultId: "${value.page.resultId}", page: ${value.page.nextPage} }).` : 'Last page.'}${value.page.truncated ? ' Output is incomplete because a storage/output limit was reached.' : ''}`,
    })
  if (value.structuredContent !== undefined)
    content.push({
      type: 'text',
      text: `Structured result:\n${serializeToolValue(value.structuredContent)}`,
    })
  return { content, isError: value.status !== 'success' }
}
