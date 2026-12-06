import type { PermissionRequest } from '@github/copilot-sdk'
import type { AgentPermissionRequest } from '../../runtime/interfaces/permissions'

export function copilotPermission(request: PermissionRequest): AgentPermissionRequest {
  const common = {
    toolCallId: 'toolCallId' in request ? request.toolCallId : undefined,
    managedApprovalRequired: request.managedApprovalRequired,
    requestSandboxBypass:
      'requestSandboxBypass' in request ? request.requestSandboxBypass : undefined,
    requestSandboxBypassReason:
      'requestSandboxBypassReason' in request ? request.requestSandboxBypassReason : undefined,
    requestSandboxPermissive:
      'requestSandboxPermissive' in request ? request.requestSandboxPermissive : undefined,
  }
  switch (request.kind) {
    case 'read':
      return {
        ...common,
        kind: 'read',
        path: request.path,
        resolvedPath: request.resolvedPath,
        intention: request.intention,
      }
    case 'write':
      return {
        ...common,
        kind: 'write',
        fileName: request.fileName,
        resolvedPath: request.resolvedPath,
        intention: request.intention,
        diff: request.diff,
        newFileContents: request.newFileContents,
      }
    case 'shell':
      return {
        ...common,
        kind: 'shell',
        fullCommandText: request.fullCommandText,
        intention: request.intention,
      }
    case 'mcp':
      return {
        ...common,
        kind: 'mcp',
        serverName: request.serverName,
        toolName: request.toolName,
        toolTitle: request.toolTitle,
        args: request.args,
        readOnly: request.readOnly,
      }
    case 'url':
      return { ...common, kind: 'url', url: request.url, intention: request.intention }
    case 'custom-tool':
      return {
        ...common,
        kind: 'custom-tool',
        toolName: request.toolName,
        toolDescription: request.toolDescription,
        args: request.args,
      }
    default:
      return { ...common, kind: 'unsupported', capability: request.kind }
  }
}
