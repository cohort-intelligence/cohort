import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { effectiveAgentTools } from '../../shared/agent-settings'
import { sameCodeState } from '../../shared/code-state'
import {
  errorMessage,
  type Activity,
  type CheckRecord,
  type Project,
  type TeamMember,
} from '../../shared/contracts'
import { CHECK_STATUS } from '../../shared/execution-values'
import { HOST_TOOL } from '../../shared/host-tool-names'
import { projectDirectory } from '../../shared/project-workspace'
import { ACTIVITY_STATUS, APPROVAL_KIND } from '../../shared/runtime-values'
import type { Operation, OperationRegistry } from '../agents/operations'
import { InterruptedRun } from '../agents/runtime/errors'
import type { ApprovalBroker } from '../approvals/approval-broker'
import { CHECK_NAME, executeProjectCheck } from '../projects/check-executor'
import { inspectProject } from '../projects/project-files'
import { inspectWorkspace } from '../projects/source-workspaces'
import { toolSessionId } from '../storage/paths'
import type { ManagedTool } from '../tools/interfaces'
import type { ToolServices } from '../tools/services'
import type { WorkspaceSources } from './workspace-sources'

interface WorkspaceChecksServices {
  directory: string
  operations: OperationRegistry
  approvals: ApprovalBroker
  sources: WorkspaceSources
  toolServices: ToolServices
}

interface WorkspaceChecksHost {
  project(id: string): Project
  checks(): CheckRecord[]
  checkStopped(operation: Operation): void
  activity(
    projectId: string,
    discussionId: string,
    runId: string | null,
    memberId: string,
    label: string,
    detail: string,
    status?: Activity['status'],
  ): void
  changed(streaming?: boolean): void
  persist(): Promise<void>
}

export class WorkspaceProjectChecks {
  constructor(
    private readonly services: WorkspaceChecksServices,
    private readonly host: WorkspaceChecksHost,
  ) {}

  async run(
    operation: Operation,
    runId: string,
    member: TeamMember,
    name: string,
    signal: AbortSignal = operation.controller.signal,
  ): Promise<CheckRecord> {
    if (!CHECK_NAME.test(name)) throw new Error('Unsupported npm script name.')
    const directory =
      operation.sourceWorkspace?.path ?? projectDirectory(this.host.project(operation.projectId))
    const before = await inspectProject(directory)
    this.host.checkStopped(operation)
    if (signal.aborted) throw new InterruptedRun()
    if (!Object.hasOwn(before.scripts, name)) throw new Error(`Unknown project check: ${name}`)
    const project = this.host.project(operation.projectId)
    const tooling = effectiveAgentTools(project.team, member)
    const checkTool: ManagedTool = {
      id: `app/${HOST_TOOL.runProjectCheck}`,
      name: HOST_TOOL.runProjectCheck,
      provider: 'Cohort project checks',
      defaultPermission: 'ask',
      parameters: {
        type: 'object',
        properties: { name: { type: 'string', pattern: CHECK_NAME.source } },
        required: ['name'],
      },
    }
    if (tooling.disabled.includes(checkTool.id))
      throw new Error('Project checks are disabled for this Agent.')
    this.services.toolServices.remember([checkTool])
    const allowed = await this.services.toolServices.runtime.authorize(
      checkTool,
      { name },
      {
        sessionId: toolSessionId(project.id, operation.discussionId),
        projectId: project.id,
        directory,
        signal,
        permissions: tooling.settings.permissions,
        ask: (prompt) =>
          this.services.approvals.ask(
            operation,
            runId,
            member.id,
            prompt,
            APPROVAL_KIND.permission,
            this.services.operations.lease(operation.projectId, member.id)?.workspace ??
              operation.sourceWorkspace,
          ),
        validateContext: () => this.services.sources.validateSource(operation),
        activity: (_id, label, detail, status) =>
          this.host.activity(
            project.id,
            operation.discussionId,
            runId,
            member.id,
            label,
            detail,
            status,
          ),
      },
      {
        prompt: {
          title: `Run project check: ${name}`,
          detail:
            `npm run ${name} --\nScript: ${before.scripts[name]}\nWorkspace: ${directory}\n` +
            `Code State: ${before.codeState.id}\n\nProject checks execute code in your selected directory with your account’s host permissions.`,
        },
      },
    )
    this.host.checkStopped(operation)
    if (signal.aborted) throw new InterruptedRun()
    if (!allowed) throw new Error('The user denied this project check.')
    const approved = await inspectProject(directory)
    if (
      !sameCodeState(before.codeState, approved.codeState) ||
      before.scripts[name] !== approved.scripts[name]
    ) {
      throw new Error('The check or code changed while awaiting approval. Request approval again.')
    }
    if (
      this.host
        .checks()
        .some(
          (check) => check.workspace.path === directory && check.status === CHECK_STATUS.running,
        )
    )
      throw new Error('A check is already running in this workspace.')
    const record: CheckRecord = {
      id: randomUUID(),
      projectId: project.id,
      discussionId: operation.discussionId,
      runId,
      memberId: member.id,
      workspace: this.services.sources.workspaceContext(await inspectWorkspace(directory)),
      name,
      command: `npm run ${name} --`,
      status: CHECK_STATUS.running,
      output: '',
      exitCode: null,
      codeState: approved.codeState,
      completedAt: null,
    }
    this.host.checks().push(record)
    this.services.operations.observeActivity(operation.id, member.id, runId)
    await this.host.persist()
    try {
      this.host.checkStopped(operation)
      if (signal.aborted) throw new InterruptedRun()
      const result = await executeProjectCheck(directory, name, {
        signal,
        cacheDirectory: join(this.services.directory, 'check-cache'),
        onOutput: (output) => {
          if (
            signal.aborted ||
            !this.services.operations.observeActivity(operation.id, member.id, runId)
          )
            return
          record.output = output
          this.host.changed(true)
        },
      })
      record.status = result.status
      record.exitCode = result.exitCode
      record.output = result.output
      if (!sameCodeState(record.codeState, (await inspectProject(directory)).codeState)) {
        if (record.status === CHECK_STATUS.passed) record.status = CHECK_STATUS.failed
        record.output +=
          '\nThe check changed project content. This evidence does not verify the resulting Code State.'
      }
    } catch (error) {
      record.status = signal.aborted ? CHECK_STATUS.interrupted : CHECK_STATUS.failed
      record.output += `\n${errorMessage(error)}`
      this.host.activity(
        project.id,
        operation.discussionId,
        runId,
        member.id,
        'Project check failed',
        errorMessage(error),
        ACTIVITY_STATUS.failed,
      )
    } finally {
      record.completedAt = Date.now()
      if (!signal.aborted) this.services.operations.observeActivity(operation.id, member.id, runId)
      await this.host.persist()
    }
    return structuredClone(record)
  }
}
