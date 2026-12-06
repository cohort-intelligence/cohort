import { errorMessage } from '../../shared/contracts'
import type { ToolResult } from './interfaces'
import { redactToolText } from './redaction'

export { redactToolText } from './redaction'

const secretField =
  /^(?:(?:api|x[-_]api|private)[-_]?key|(?:(?:access|auth|id|refresh|session)[-_]?)?token|password|passphrase|(?:client[-_]?)?secret|(?:proxy[-_]?)?authorization|(?:set[-_]?)?cookie)$/i
const toolPreviewLimit = 12_000

export class ToolFailure extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message)
    this.name = 'ToolFailure'
  }
}

export function toolError(error: unknown): ToolResult {
  const details: Record<string, unknown> = {
    message: redactToolText(errorMessage(error)),
  }
  if (error instanceof ToolFailure) details.code = error.code
  else if (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (typeof error.code === 'string' || typeof error.code === 'number')
  )
    details.code = error.code
  return {
    type: 'tool_result',
    status: 'error',
    content: [{ type: 'text', text: JSON.stringify(details) }],
    structuredContent: details,
  }
}

export function serializeToolValue(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined) return '(No output.)'
  return serializeToolJson(value)
}

export function toolActivityPreview(value: unknown): string {
  const text = typeof value === 'string' ? redactToolText(value) : serializeToolJson(value, true)
  if (text.length <= toolPreviewLimit) return text
  return `${text.slice(0, toolPreviewLimit).replace(/[\uD800-\uDBFF]$/, '')}\n[Preview truncated]`
}

export function serializeToolJson(value: unknown, redactFields = false): string {
  const seen = new WeakSet<object>()
  return (
    JSON.stringify(
      value,
      (key, item: unknown) => {
        if (redactFields && secretField.test(key)) return '[redacted]'
        if (typeof item === 'string') return redactToolText(item)
        if (typeof item === 'bigint') return item.toString()
        if (item instanceof Error) return { name: item.name, message: redactToolText(item.message) }
        if (typeof item === 'object' && item !== null) {
          if (seen.has(item)) return '[Circular reference]'
          seen.add(item)
        }
        return item
      },
      2,
    ) ?? 'null'
  )
}
