import type { ToolResultObject } from '@github/copilot-sdk'
import type { ToolResult } from '../../../tools/interfaces'
import { serializeToolValue } from '../../../tools/errors'

export function copilotToolResult(result: ToolResult): ToolResultObject {
  const text: string[] = []
  const binary: NonNullable<ToolResultObject['binaryResultsForLlm']> = []
  for (const part of result.content) {
    switch (part.type) {
      case 'text':
        text.push(part.text)
        break
      case 'image':
        binary.push({ type: 'image', data: part.data, mimeType: part.mimeType })
        break
      case 'audio':
        binary.push({ type: 'resource', data: part.data, mimeType: part.mimeType })
        break
      case 'resource_link':
        text.push(serializeToolValue(part))
        break
      case 'resource':
        if (part.resource.text !== undefined)
          text.push(`${part.resource.uri}\n${part.resource.text}`)
        if (part.resource.blob !== undefined)
          binary.push({
            type: 'resource',
            data: part.resource.blob,
            mimeType: part.resource.mimeType ?? 'application/octet-stream',
            description: part.resource.uri,
          })
        break
    }
  }
  const content = [
    result.page
      ? `Tool result ${result.page.resultId}: page ${result.page.page}/${result.page.totalPages}. ${result.page.nextPage ? `Continue with read_tool_result({ resultId: "${result.page.resultId}", page: ${result.page.nextPage} }).` : 'Last page.'}${result.page.truncated ? ' Output is incomplete because a storage/output limit was reached.' : ''}`
      : '',
    ...text,
    result.structuredContent === undefined
      ? ''
      : `Structured result:\n${serializeToolValue(result.structuredContent)}`,
  ]
    .filter(Boolean)
    .join('\n\n')
  return {
    resultType:
      result.status === 'success' ? 'success' : result.status === 'denied' ? 'denied' : 'failure',
    textResultForLlm: content,
    ...(result.status === 'success' ? {} : { error: content }),
    ...(binary.length ? { binaryResultsForLlm: binary } : {}),
  }
}
