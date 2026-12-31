import { realpath } from 'node:fs/promises'
import { dirname, relative, resolve, sep, win32 } from 'node:path'
import type {
  AgentPermissionDecision,
  AgentPermissionRequest,
  HumanPrompt,
} from '../agents/runtime/interfaces/permissions'
import { errorMessage, type ApprovalAnswer } from '../../shared/contracts'
import { HOST_TOOL } from '../../shared/host-tool-names'
import { hasErrorCode, projectPath } from '../projects/project-files'

export const READ_ONLY_HOST_TOOLS: readonly string[] = [
  HOST_TOOL.projectDiff,
  HOST_TOOL.runProjectCheck,
  HOST_TOOL.nameDiscussion,
  HOST_TOOL.listAgentCapabilities,
  HOST_TOOL.createAgent,
  HOST_TOOL.addAgentFromLibrary,
  HOST_TOOL.proposeAgentTemplate,
  HOST_TOOL.updateAgent,
  HOST_TOOL.removeAgent,
  HOST_TOOL.proposePluginSetup,
  HOST_TOOL.askPeer,
  HOST_TOOL.escalateToCoordinator,
  HOST_TOOL.callAgent,
  HOST_TOOL.teamMeeting,
]
export const READ_ONLY_GUIDANCE_TOOLS: readonly string[] = [HOST_TOOL.projectDiff]

export interface PermissionContext {
  directory: string
  readOnly: boolean
  scope: string[]
  mcpServers: string[]
  customTools?: string[]
}

export type { HumanPrompt } from '../agents/runtime/interfaces/permissions'

export async function confinedPath(directory: string, path: string): Promise<string> {
  if (
    path.includes('\0') ||
    /^[a-z][a-z0-9+.-]*:\/\//i.test(path) ||
    /^[a-z]:(?![\\/])/i.test(path)
  ) {
    throw new Error('Project tools require a local filesystem path.')
  }
  if (process.platform !== 'win32' && (win32.isAbsolute(path) || /^[a-z]:/i.test(path))) {
    throw new Error('The path is outside this project.')
  }
  const candidate = await projectPath(directory, path.replace(/[\\/]/g, sep))
  let ancestor = candidate
  while (true) {
    try {
      const canonical = await realpath(ancestor)
      return await projectPath(directory, resolve(canonical, relative(ancestor, candidate)))
    } catch (error) {
      if (!hasErrorCode(error, 'ENOENT')) throw error
      ancestor = dirname(ancestor)
    }
  }
}

function sandboxDetail(request: AgentPermissionRequest): string {
  if (!('requestSandboxBypass' in request) || !request.requestSandboxBypass) return ''
  const permissive = 'requestSandboxPermissive' in request && request.requestSandboxPermissive
  return `\n\n${
    permissive
      ? 'Elevated retry: filesystem/process restrictions may record instead of blocking; network restrictions remain.'
      : 'Sandbox bypass requested: this operation may run outside the runtime sandbox.'
  }\n${request.requestSandboxBypassReason ?? ''}`
}

export async function decidePermission(
  context: PermissionContext,
  request: AgentPermissionRequest,
  ask: (prompt: HumanPrompt) => Promise<ApprovalAnswer>,
): Promise<AgentPermissionDecision> {
  const reject = (feedback: string): AgentPermissionDecision => ({ kind: 'reject', feedback })
  if (
    request.kind === 'custom-tool' &&
    context.customTools?.includes(request.toolName.replace(/^custom:/, ''))
  ) {
    if (
      context.readOnly &&
      !READ_ONLY_HOST_TOOLS.includes(request.toolName.replace(/^custom:/, ''))
    ) {
      return reject('This discussion is read-only. This host tool is not authorized.')
    }
    if (request.managedApprovalRequired) {
      const answer = await ask({ title: 'Tool permission', detail: request.toolName })
      return answer.approved ? { kind: 'approve-once' } : reject('The user denied this tool.')
    }
    return { kind: 'approve-once' }
  }
  if (request.kind === 'read') {
    try {
      await confinedPath(context.directory, request.path)
      if (request.resolvedPath) await confinedPath(context.directory, request.resolvedPath)
    } catch (error) {
      return reject(errorMessage(error))
    }
    if (!request.managedApprovalRequired && !request.requestSandboxBypass) {
      return { kind: 'approve-once' }
    }
    const answer = await ask({
      title: request.requestSandboxBypass ? 'Elevated read permission' : 'Read permission',
      detail: `${request.path}\n${request.intention}${sandboxDetail(request)}`,
    })
    return answer.approved ? { kind: 'approve-once' } : reject('The user denied this read.')
  }
  if (context.readOnly) {
    return reject(
      'This invocation is read-only. Return findings to the Coordinator before changing project state.',
    )
  }
  if (request.kind === 'write') {
    let path: string
    try {
      path = relative(
        await realpath(context.directory),
        await confinedPath(context.directory, request.fileName),
      ).replace(/\\/g, '/')
      if (request.resolvedPath) {
        const resolved = relative(
          await realpath(context.directory),
          await confinedPath(context.directory, request.resolvedPath),
        ).replace(/\\/g, '/')
        if (resolved !== path)
          return reject(
            'The edit target changed after the runtime resolved its path. Retry the edit.',
          )
      }
    } catch (error) {
      return reject(errorMessage(error))
    }
    if (path === '.git' || path.startsWith('.git/')) return reject('Git metadata cannot be edited.')
    const normalized = (value: string) =>
      (process.platform === 'win32' ? value.toLowerCase() : value)
        .replace(/\\/g, '/')
        .replace(/\/+$/, '')
    if (
      context.scope.length &&
      !context.scope.some(
        (scope) =>
          normalized(path) === normalized(scope) ||
          normalized(path).startsWith(`${normalized(scope)}/`),
      )
    ) {
      return reject(`The file is outside the permitted scope: ${path}`)
    }
    const answer = await ask({
      title: request.requestSandboxBypass ? 'Elevated file permission' : 'Edit file',
      detail: `${path}\n${request.intention}\n\n${request.diff || request.newFileContents || ''}${sandboxDetail(request)}`,
    })
    return answer.approved ? { kind: 'approve-once' } : reject('The user denied this edit.')
  }
  if (request.kind === 'shell') {
    const answer = await ask({
      title: request.requestSandboxBypass ? 'Elevated command permission' : 'Run command',
      detail: `${request.fullCommandText}\n\nWorking directory: ${context.directory}\nTool permissions are not an OS sandbox. A command may access files or network outside this directory.${sandboxDetail(request)}`,
    })
    return answer.approved ? { kind: 'approve-once' } : reject('The user denied this command.')
  }
  if (request.kind === 'mcp') {
    if (!context.mcpServers.includes(request.serverName))
      return reject('This MCP server is not enabled for this member.')
    const answer = await ask({
      title: request.toolTitle || request.toolName,
      detail: `${request.serverName} / ${request.toolName}\n${JSON.stringify(request.args ?? {}, null, 2)}\nMCP servers run with their own privileges, not a guaranteed workspace sandbox.`,
    })
    return answer.approved
      ? { kind: 'approve-once' }
      : reject('The user denied this Plugin action.')
  }
  if (request.kind === 'url') {
    const answer = await ask({
      title: 'Network permission',
      detail: `${request.url}\n${request.intention}${sandboxDetail(request)}`,
    })
    return answer.approved ? { kind: 'approve-once' } : reject('The user denied network access.')
  }
  return reject(
    `The desktop demo does not authorize permission kind "${request.kind === 'unsupported' ? request.capability : request.kind}".`,
  )
}
