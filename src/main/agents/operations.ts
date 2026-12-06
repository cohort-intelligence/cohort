import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import type { AgentRun, SourceWorkspace, TeamMember } from '../../shared/contracts'
import { AGENT_RUN_OWNER } from '../../shared/runtime-values'
import type { Attachment } from '../../shared/attachments'
import { InterruptedRun } from './runtime/errors'

export interface Operation {
  id: string
  projectId: string
  discussionId: string
  controller: AbortController
  keys: Set<string>
  children: Map<Promise<unknown>, string>
  aborts: Map<Promise<unknown>, string>
  promise: Promise<void>
  memberId: string | null
  coordinatorHandled: boolean
  coordinating: boolean
  dispatches: number
  meetings: number
  owner: AgentRun['owner']
  sourceWorkspace?: SourceWorkspace
  sourceAccess: boolean
  sourceReaders: number
  sourceError?: string
  attachments?: Attachment[]
  currentImages?: Attachment[]
  pendingInputs: string[]
  acceptingInputs: boolean
}

interface AgentLease extends AgentRun {
  operationId: string
}

interface OperationDependencies {
  requireOpen(): void
  storageError(): string | null
  runtimeChanged?(): void
}

export class OperationRegistry {
  private readonly operations = new Map<string, Operation>()
  private readonly leases = new Map<string, AgentLease>()
  private readonly workspaceQueues = new Map<string, Promise<void>>()
  private readonly workspaceOwners = new Map<string, string>()

  constructor(private readonly dependencies: OperationDependencies) {}

  get size(): number {
    return this.operations.size
  }

  values(): IterableIterator<Operation> {
    return this.operations.values()
  }

  has(operationId: string): boolean {
    return this.operations.has(operationId)
  }

  remove(operationId: string): void {
    this.operations.delete(operationId)
  }

  agentLeases(): IterableIterator<AgentLease> {
    return this.leases.values()
  }

  agentRuns(): AgentRun[] {
    return [...this.leases.values()].map(({ operationId: _operationId, ...run }) => run)
  }

  private leaseKey(projectId: string, memberId: string): string {
    return JSON.stringify([projectId, memberId])
  }

  lease(projectId: string, memberId: string): AgentLease | undefined {
    return this.leases.get(this.leaseKey(projectId, memberId))
  }

  hasAgent(projectId: string, memberId: string): boolean {
    return this.leases.has(this.leaseKey(projectId, memberId))
  }

  create(projectId: string, discussionId: string): Operation {
    this.dependencies.requireOpen()
    const storageError = this.dependencies.storageError()
    if (storageError) throw new Error(storageError)
    const operation: Operation = {
      id: randomUUID(),
      projectId,
      discussionId,
      controller: new AbortController(),
      keys: new Set(),
      children: new Map(),
      aborts: new Map(),
      promise: Promise.resolve(),
      memberId: null,
      coordinatorHandled: false,
      coordinating: false,
      dispatches: 0,
      meetings: 0,
      owner: AGENT_RUN_OWNER.user,
      sourceAccess: false,
      sourceReaders: 0,
      pendingInputs: [],
      acceptingInputs: false,
    }
    this.operations.set(operation.id, operation)
    return operation
  }

  reserveAgent(
    operation: Operation,
    member: TeamMember,
    owner: AgentRun['owner'],
    phase: AgentRun['phase'],
  ): AgentLease {
    const key = this.leaseKey(operation.projectId, member.id)
    if (this.leases.has(key))
      throw new Error(
        `Agent "${member.name}" is busy with another invocation. Stop or wait for its owner.`,
      )
    const lease: AgentLease = {
      operationId: operation.id,
      runId: null,
      projectId: operation.projectId,
      discussionId: operation.discussionId,
      memberId: member.id,
      owner,
      phase,
      startedAt: Date.now(),
    }
    this.leases.set(key, lease)
    this.dependencies.runtimeChanged?.()
    return lease
  }

  createOwned(
    projectId: string,
    discussionId: string,
    member: TeamMember,
    owner: AgentRun['owner'],
    phase: AgentRun['phase'],
  ): Operation {
    const operation = this.create(projectId, discussionId)
    try {
      this.reserveAgent(operation, member, owner, phase)
      operation.memberId = member.id
      operation.owner = owner
      return operation
    } catch (error) {
      this.operations.delete(operation.id)
      throw error
    }
  }

  beginRun(
    operation: Operation,
    member: TeamMember,
    runId: string,
    phase: AgentRun['phase'],
  ): AgentLease {
    const existing = this.lease(operation.projectId, member.id)
    if (existing && (existing.operationId !== operation.id || existing.runId !== null))
      throw new Error(`Agent "${member.name}" is busy with another invocation.`)
    const lease = existing ?? this.reserveAgent(operation, member, operation.owner, phase)
    lease.runId = runId
    lease.phase = phase
    this.dependencies.runtimeChanged?.()
    return lease
  }

  async withWorkspace<T>(
    directory: string,
    runId: string,
    signal: AbortSignal,
    work: () => Promise<T>,
  ): Promise<T> {
    const path = resolve(directory)
    const key = process.platform === 'win32' ? path.toLowerCase() : path
    if (signal.aborted) throw new InterruptedRun()
    if (this.workspaceOwners.get(key) === runId) return work()
    const previous = this.workspaceQueues.get(key) ?? Promise.resolve()
    let release!: () => void
    const gate = new Promise<void>((done) => {
      release = done
    })
    const tail = previous.then(() => gate)
    this.workspaceQueues.set(key, tail)
    let acquired = false
    try {
      await new Promise<void>((done, reject) => {
        const abort = () => reject(new InterruptedRun())
        signal.addEventListener('abort', abort, { once: true })
        if (signal.aborted) abort()
        void previous.then(() => {
          signal.removeEventListener('abort', abort)
          if (signal.aborted) reject(new InterruptedRun())
          else done()
        })
      })
      this.workspaceOwners.set(key, runId)
      acquired = true
      return await work()
    } finally {
      if (acquired) this.workspaceOwners.delete(key)
      release()
      void tail.then(() => {
        if (this.workspaceQueues.get(key) === tail) this.workspaceQueues.delete(key)
      })
    }
  }

  observeActivity(operationId: string, memberId: string, runId: string): boolean {
    const operation = this.operations.get(operationId)
    if (!operation || operation.controller.signal.aborted) return false
    const lease = this.lease(operation.projectId, memberId)
    if (lease?.operationId !== operationId || lease.runId !== runId) return false
    lease.lastActivityAt = Date.now()
    this.dependencies.runtimeChanged?.()
    return true
  }

  releaseAgent(operation: Operation, memberId: string, runId?: string): void {
    const key = this.leaseKey(operation.projectId, memberId)
    const lease = this.leases.get(key)
    if (lease?.operationId === operation.id && (!runId || lease.runId === runId)) {
      this.leases.delete(key)
      this.dependencies.runtimeChanged?.()
    }
  }
}
