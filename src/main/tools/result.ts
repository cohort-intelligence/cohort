import type { ToolResult } from './interfaces'
import { isToolResult } from './interfaces'
import {
  ToolFailure,
  redactToolText,
  serializeToolJson,
  serializeToolValue,
  toolActivityPreview,
} from './errors'
import type { ToolResultStore } from './storage/results'

export function toolResultPreview(value: unknown): string {
  if (!isToolResult(value)) return toolActivityPreview(value === undefined ? '' : value)
  const sections = value.content.flatMap((part) => {
    if (part.type === 'text') return [part.text]
    if (part.type === 'resource' && part.resource.text !== undefined) return [part.resource.text]
    if (part.type === 'resource_link') return [part.uri]
    return []
  })
  if (value.structuredContent !== undefined) {
    const structured = serializeToolJson(value.structuredContent, true)
    if (!sections.includes(structured)) sections.push(`Structured result:\n${structured}`)
  }
  if (value.page) {
    const { page, totalPages, truncated } = value.page
    sections.unshift(
      `Result page ${page}/${totalPages}.${truncated ? ' Stored output is incomplete.' : ''}`,
    )
  }
  return toolActivityPreview(sections.filter(Boolean).join('\n\n'))
}

export async function toolResult(
  value: unknown,
  store: ToolResultStore,
  sessionId: string,
  toolId: string,
): Promise<ToolResult> {
  if (
    typeof value === 'object' &&
    value !== null &&
    'type' in value &&
    value.type === 'tool_result' &&
    !isToolResult(value)
  )
    throw new ToolFailure('Tool returned an invalid result envelope.', 'TOOL_RESULT_INVALID')
  const result: ToolResult = isToolResult(value)
    ? value
    : {
        type: 'tool_result',
        status: 'success',
        content: [{ type: 'text', text: serializeToolValue(value) }],
      }
  const content = result.content.map((part) =>
    part.type === 'text'
      ? { ...part, text: redactToolText(part.text) }
      : part.type === 'resource' && part.resource.text !== undefined
        ? { ...part, resource: { ...part.resource, text: redactToolText(part.resource.text) } }
        : part,
  )
  if (result.page) return { ...result, content }
  const text = content
    .flatMap((part) =>
      part.type === 'text'
        ? [part.text]
        : part.type === 'resource' && part.resource.text !== undefined
          ? [`${part.resource.uri}\n${part.resource.text}`]
          : [],
    )
    .join('\n')
  const structured: unknown =
    result.structuredContent === undefined
      ? undefined
      : JSON.parse(serializeToolJson(result.structuredContent))
  const serialized = structured === undefined ? text : `${text}\n${serializeToolValue(structured)}`
  if (serialized.length <= store.limits.pageCharacters)
    return { ...result, content, structuredContent: structured }
  const output = store.output(sessionId, toolId)
  try {
    await output.append(serialized)
    const paged = await output.finish(result.status)
    return {
      ...paged,
      content: [
        ...paged.content,
        ...content.filter(
          (part) =>
            part.type !== 'text' && !(part.type === 'resource' && part.resource.text !== undefined),
        ),
      ],
    }
  } catch (error) {
    await output.discard()
    throw error
  }
}
