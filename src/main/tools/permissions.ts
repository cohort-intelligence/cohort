import { createHash, randomUUID } from 'node:crypto'
import type { ApprovalAnswer } from '../../shared/contracts'
import {
  TOOL_PERMISSION,
  type ToolAuthorizationSource,
  type ToolGrantScope,
} from '../../shared/tool-settings'
import { InterruptedRun } from '../agents/runtime/errors'
import { toolProjectId } from '../storage/paths'
import type { ManagedTool, ToolRunContext } from './interfaces'
import type { ToolGrantStore } from './storage/grants'
import { redactToolText, serializeToolValue } from './errors'
import { HOST_TOOL } from '../../shared/host-tool-names'

export function toolIdentity(tool: ManagedTool): string {
  return createHash('sha256')
    .update(JSON.stringify([tool.id, tool.identity ?? tool.provider, tool.name, tool.parameters]))
    .digest('hex')
}

export async function withToolSignal<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) throw new InterruptedRun()
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new InterruptedRun())
    signal.addEventListener('abort', abort, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
    if (signal.aborted) abort()
  })
}

export class ToolPermissions {
  private readonly pending = new Map<string, Promise<boolean>>()

  constructor(private readonly grants: ToolGrantStore) {}

  async authorize(
    tool: ManagedTool,
    args: unknown,
    context: ToolRunContext,
    options: {
      required?: boolean
      preflight?: boolean
      toolCallId?: string
      prompt?: { title: string; detail: string }
    } = {},
  ): Promise<boolean> {
    const effectiveMode = () =>
      context.permissions[tool.id] ??
      (options.required ? TOOL_PERMISSION.ask : tool.defaultPermission)
    const mode = effectiveMode()
    if (mode === TOOL_PERMISSION.deny) {
      await this.grants.revoke(context.sessionId, tool.id)
      if (context.projectId) await this.grants.revoke(toolProjectId(context.projectId), tool.id)
      return false
    }
    const identity = toolIdentity(tool)
    const callKey =
      options.toolCallId &&
      JSON.stringify([options.toolCallId, tool.id, identity, serializeToolValue(args)])
    if (callKey && context.approvedCalls?.has(callKey)) {
      if (!options.preflight) context.approvedCalls.delete(callKey)
      return true
    }
    const readPolicy = async () => {
      const [discussion, project] = await Promise.all([
        this.grants.read(context.sessionId),
        context.projectId ? this.grants.read(toolProjectId(context.projectId)) : undefined,
      ])
      return { discussion, project }
    }
    const source = (
      state: Awaited<ReturnType<typeof readPolicy>>,
    ): ToolAuthorizationSource | undefined => {
      if (effectiveMode() === TOOL_PERMISSION.deny) return undefined
      if (state.project?.tools[tool.id]?.identity === identity) return 'project'
      if (state.discussion.tools[tool.id]?.identity === identity) return 'discussion'
      if (state.discussion.mode === 'allow_all') return 'allow_all'
      if (effectiveMode() === TOOL_PERMISSION.auto) return 'auto'
      return undefined
    }
    const rememberCall = () => {
      if (options.preflight && callKey) context.approvedCalls?.add(callKey)
    }
    const state = await readPolicy()
    const allowedBy = source(state)
    if (allowedBy) {
      if (context.signal.aborted) throw new InterruptedRun()
      if (allowedBy !== 'auto' || context.permissions[tool.id] === 'auto')
        context.activity(
          `permission:${randomUUID()}`,
          `Tool authorized: ${tool.id}`,
          `Allowed by ${allowedBy === 'allow_all' ? 'Allow all for this discussion' : allowedBy === 'auto' ? 'the configured Auto rule' : `a saved ${allowedBy} grant`}. Authorization does not establish execution success.`,
          'complete',
        )
      rememberCall()
      return true
    }
    if (!context.ask) return false
    const key = JSON.stringify([context.sessionId, tool.id, identity, state.discussion.revision])
    const existing = mode === TOOL_PERMISSION.askOnce ? this.pending.get(key) : undefined
    if (existing) {
      let approved: boolean
      try {
        approved = await withToolSignal(existing, context.signal)
      } catch (error) {
        if (context.signal.aborted || !(error instanceof InterruptedRun)) throw error
        if (this.pending.get(key) === existing) this.pending.delete(key)
        return this.authorize(tool, args, context, options)
      }
      if (!approved) return false
      if (this.pending.get(key) === existing) this.pending.delete(key)
      return this.authorize(tool, args, context, options)
    }
    const permission = (async () => {
      const scopes: ToolGrantScope[] = ['once', 'discussion']
      if (context.projectId) scopes.push('project')
      const defaultScope = mode === TOOL_PERMISSION.askOnce ? 'discussion' : 'once'
      let committed: ApprovalAnswer | undefined
      const validate = () => {
        if (context.signal.aborted) throw new InterruptedRun()
        if (effectiveMode() === TOOL_PERMISSION.deny)
          throw new Error(`Permission is now denied for ${tool.id}.`)
      }
      const evaluate = async (): Promise<ApprovalAnswer | undefined> => {
        if (context.signal.aborted) return undefined
        const allowed = source(await readPolicy())
        return allowed ? { approved: true, answer: '', source: allowed } : undefined
      }
      const resolve = async (
        answer: ApprovalAnswer,
        isPending?: () => boolean,
      ): Promise<ApprovalAnswer> => {
        if (!answer.approved) return answer
        const check = () => {
          validate()
          if (isPending && !isPending()) throw new InterruptedRun()
        }
        check()
        await context.validateContext?.()
        check()
        if (answer.source) {
          committed = (await evaluate()) ?? {
            approved: false,
            answer: 'The tool authorization changed before this request could resume.',
          }
          return committed
        }
        const scope = answer.scope ?? defaultScope
        if (!scopes.includes(scope)) throw new Error('Unsupported tool authorization scope.')
        if (scope !== 'once') {
          const current = await readPolicy()
          if (
            current.discussion.revision !== state.discussion.revision ||
            current.project?.revision !== state.project?.revision
          )
            return { approved: false, answer: 'Tool permissions changed while awaiting approval.' }
          const target = scope === 'project' ? toolProjectId(context.projectId!) : context.sessionId
          const revision = scope === 'project' ? state.project!.revision : state.discussion.revision
          const validateGrant = () => {
            check()
            if (
              this.grants.revision(context.sessionId) !== state.discussion.revision ||
              (context.projectId &&
                this.grants.revision(toolProjectId(context.projectId)) !== state.project?.revision)
            )
              throw new Error('Tool permissions changed while saving this approval.')
          }
          if (!(await this.grants.approve(target, tool.id, identity, revision, validateGrant)))
            return { approved: false, answer: 'Tool permissions were revoked during approval.' }
        }
        check()
        committed = { ...answer, scope, source: scope }
        return committed
      }
      const response = await withToolSignal(
        context.ask!({
          title: options.prompt?.title ?? `Run ${tool.id}`,
          detail:
            options.prompt?.detail ??
            redactToolText(
              `Provider: ${tool.provider}\nWorking directory: ${context.directory}\nArguments:\n${tool.name === HOST_TOOL.proposePluginSetup ? '(Review in the setup card.)' : serializeToolValue(args)}\nDiscussion and project grants allow this tool with ANY arguments. Tools and commands may access other directories and services; this is not an OS sandbox.`,
            ),
          toolApproval: {
            request: { toolId: tool.id, identity, scopes, defaultScope },
            resolve,
            evaluate,
          },
        }),
        context.signal,
      )
      const answer = committed ?? (await resolve(response))
      if (!answer.approved) return false
      validate()
      rememberCall()
      return true
    })()
    if (mode === TOOL_PERMISSION.askOnce) this.pending.set(key, permission)
    try {
      return await permission
    } finally {
      if (this.pending.get(key) === permission) this.pending.delete(key)
    }
  }
}
