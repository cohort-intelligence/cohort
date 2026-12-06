import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import { MCP_ISSUE_MESSAGE, type McpIssueKind } from '../../../shared/plugin-library'
import { PluginCredentialError } from '../../plugins/plugin-connection'
import { ToolFailure } from '../errors'

export class McpRequestFailure extends ToolFailure {
  constructor(readonly kind: McpIssueKind) {
    super(MCP_ISSUE_MESSAGE[kind], `MCP_${kind.replaceAll('-', '_').toUpperCase()}`)
  }
}

export function diagnoseMcpFailure(error: unknown): McpIssueKind | undefined {
  if (error instanceof McpRequestFailure) return error.kind
  if (error instanceof PluginCredentialError) return 'credentials-required'
  if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) return 'unavailable'
  if (error instanceof StreamableHTTPError) {
    if (error.code === 401) return 'credentials-rejected'
    if (error.code === 403) return 'forbidden'
    return 'unavailable'
  }
}

export const classifyMcpFetch: typeof fetch = async (input, init) => {
  let response: Response
  try {
    response = await fetch(input, init)
  } catch (error) {
    if (init?.signal?.aborted || !(error instanceof TypeError)) throw error
    throw new McpRequestFailure('unavailable')
  }
  if (response.status !== 401 && response.status !== 403) return response
  const challenge = response.headers.get('www-authenticate') ?? ''
  await response.body?.cancel()
  throw new McpRequestFailure(
    response.status === 401
      ? 'credentials-rejected'
      : /(?:^|,)\s*Bearer\b[^]*?\berror\s*=\s*(?:"insufficient_scope"|insufficient_scope)(?=\s*(?:,|$))/i.test(
            challenge,
          )
        ? 'insufficient-scope'
        : 'forbidden',
  )
}
