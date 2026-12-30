import { storedTeamSchema } from '../storage/team-migration'
import { access, mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import {
  discussionSchema,
  errorMessage,
  persistentStateSchema,
  projectSchema,
  recentWorkspaceSchema,
  teamSchema,
  type Activity,
  type PersistentState,
  type Project,
} from '../../shared/contracts'
import { BRAND } from '../../shared/brand'
import { defaultTeam } from '../../shared/team'
import { DISCUSSION_STATUS, MESSAGE_STATUS } from '../../shared/conversation-values'
import { ACTIVITY_STATUS } from '../../shared/runtime-values'
import { CHECK_STATUS, EXECUTION_STATUS } from '../../shared/execution-values'
import { hasErrorCode } from '../projects/project-files'
import { atomicWrite, parseIgnoringUnknownKeys } from '../storage/file-operations'
import { StoragePaths } from '../storage/paths'
import {
  isPersonal,
  normalizePersonalTeam,
  PERSONAL_SPACE_ID,
  validatePersonalTeam,
  workspaceContexts,
} from '../../shared/personal'

const storedProjectSchema = projectSchema.omit({
  team: true,
  settingsError: true,
  settingsPath: true,
})
const indexSchema = z
  .object({
    version: z.literal(2),
    activeProjectId: z.string().nullable(),
    repositoryIds: z.array(z.string()),
    personal: z.boolean().optional(),
    recentWorkspaces: z.array(recentWorkspaceSchema).max(20).optional(),
  })
  .strict()
const repositorySchema = z
  .object({
    version: z.literal(1),
    project: storedProjectSchema,
    knowledge: persistentStateSchema.shape.knowledge,
    activities: persistentStateSchema.shape.activities,
    sessionIds: z.array(z.string()),
  })
  .strict()
const personalSchema = repositorySchema.extend({ agent: teamSchema })
const repositoryInputSchema = repositorySchema.extend({ project: projectSchema })
const personalInputSchema = personalSchema.extend({
  project: persistentStateSchema.shape.personal.unwrap(),
})
const historySchema = z
  .object({
    version: z.literal(2),
    discussion: discussionSchema,
    executions: persistentStateSchema.shape.executions,
    checks: persistentStateSchema.shape.checks,
    activities: persistentStateSchema.shape.activities,
  })
  .strict()

function isRepositoryActivity(activity: Activity): boolean {
  return activity.discussionId === `project:${activity.projectId}`
}

function validateReferences(state: PersistentState): void {
  if (state.personal && !isPersonal(state.personal))
    throw new Error('Instant space must use the personal repository ID.')
  const contexts = workspaceContexts(state)
  const projects = new Set(contexts.map((project) => project.id))
  const discussions = new Map(state.discussions.map((discussion) => [discussion.id, discussion]))
  if (
    projects.size !== contexts.length ||
    state.projects.some(isPersonal) ||
    discussions.size !== state.discussions.length
  )
    throw new Error('Saved repository and session IDs must be unique.')
  if (state.personal) validatePersonalTeam(state.personal.team)
  if (state.activeProjectId && !projects.has(state.activeProjectId))
    throw new Error('The active repository is missing from saved data.')
  for (const discussion of state.discussions)
    if (!projects.has(discussion.projectId))
      throw new Error(`Session ${discussion.id} references an unknown repository.`)
  const validateRecord = (
    record: { id: string; projectId: string; discussionId: string | null },
    repositoryScoped = false,
  ): void => {
    if (
      !projects.has(record.projectId) ||
      (record.discussionId !== null &&
        !repositoryScoped &&
        discussions.get(record.discussionId)?.projectId !== record.projectId)
    )
      throw new Error(`Saved record ${record.id} references an unknown repository or session.`)
  }
  for (const record of [...state.knowledge, ...state.executions, ...state.checks])
    validateRecord(record)
  for (const activity of state.activities) validateRecord(activity, isRepositoryActivity(activity))
}

function groupBy<T>(items: T[], key: (item: T) => string | null): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const id = key(item)
    if (id === null) continue
    const group = groups.get(id)
    if (group) group.push(item)
    else groups.set(id, [item])
  }
  return groups
}

function storedRepository<T extends { project: Project }>({ project, ...metadata }: T) {
  const { team, settingsError, settingsPath, ...stored } = project
  return { ...metadata, project: stored }
}

interface PreparedWrite {
  path: string
  content: string
}

interface PendingSave {
  writes: PreparedWrite[]
  promise: Promise<void>
}

export function emptyState(): PersistentState {
  return {
    version: 2,
    activeProjectId: null,
    projects: [],
    discussions: [],
    knowledge: [],
    executions: [],
    checks: [],
    activities: [],
  }
}

export class WorkspaceStore {
  private queue = Promise.resolve()
  private readonly paths: StoragePaths
  private readonly saved = new Map<string, string>()
  private readonly prepared = new Map<string, { value: unknown; content: string }>()
  private pending: PendingSave | null = null

  constructor(private readonly directory: string) {
    this.paths = new StoragePaths(directory)
  }

  private async read<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    try {
      return parseIgnoringUnknownKeys(schema, JSON.parse(await readFile(path, 'utf8')))
    } catch (error) {
      throw new Error(`Unable to read saved data at "${path}": ${errorMessage(error)}`)
    }
  }

  private prepare<T>(
    path: string,
    input: unknown,
    schema: z.ZodType<T>,
    serialize: (value: T) => unknown = (value) => value,
  ): PreparedWrite {
    const previous = this.prepared.get(path)
    if (previous && isDeepStrictEqual(previous.value, input))
      return { path, content: previous.content }
    const value = schema.parse(input)
    const content = JSON.stringify(serialize(value))
    this.prepared.set(path, { value, content })
    return { path, content }
  }

  private async write({ path, content }: PreparedWrite): Promise<void> {
    if (this.saved.get(path) === content) return
    await atomicWrite(path, content)
    this.saved.set(path, content)
  }

  async load(): Promise<PersistentState> {
    await mkdir(this.directory, { recursive: true })
    let content: string
    try {
      content = await readFile(join(this.directory, 'workspace.json'), 'utf8')
    } catch (error) {
      if (hasErrorCode(error, 'ENOENT')) return emptyState()
      throw error
    }
    let input: unknown
    try {
      input = JSON.parse(content)
    } catch (error) {
      throw new Error(
        `Invalid workspace index at "${join(this.directory, 'workspace.json')}": ${errorMessage(error)}`,
      )
    }
    if (!indexSchema.pick({ version: true }).strip().safeParse(input).success)
      throw new Error(
        `Workspace history version mismatch: this build requires version ${indexSchema.shape.version.value}.\nClose ${BRAND.displayName} and delete "${join(this.directory, 'workspace.json')}" before restarting. This resets the workspace index, not repository files or Provider credentials.`,
      )
    let indexData: z.infer<typeof indexSchema>
    try {
      indexData = parseIgnoringUnknownKeys(indexSchema, input)
    } catch (error) {
      throw new Error(
        `Invalid workspace index at "${join(this.directory, 'workspace.json')}": ${errorMessage(error)}`,
      )
    }
    const state = emptyState()
    state.activeProjectId = indexData.activeProjectId
    state.recentWorkspaces = indexData.recentWorkspaces
    for (const repositoryId of indexData.repositoryIds) {
      const repository = await this.loadRepository(repositoryId)
      if (!repository)
        throw new Error(
          `Repository metadata is missing: ${this.paths.repositoryMetadata(repositoryId)}`,
        )
      state.projects.push(...repository.projects)
      state.knowledge.push(...repository.knowledge)
      state.discussions.push(...repository.discussions)
      state.executions.push(...repository.executions)
      state.checks.push(...repository.checks)
      state.activities.push(...repository.activities)
    }
    if (indexData.personal) {
      const personal = await this.loadRepository(PERSONAL_SPACE_ID)
      if (!personal?.personal) throw new Error('Instant space metadata is missing.')
      state.personal = personal.personal
      state.discussions.push(...personal.discussions)
      state.executions.push(...personal.executions)
      state.checks.push(...personal.checks)
      state.activities.push(...personal.activities)
      state.knowledge.push(...personal.knowledge)
    }
    validateReferences(state)
    return state
  }

  async loadRepository(repositoryId: string): Promise<PersistentState | null> {
    const metadataPath = this.paths.repositoryMetadata(repositoryId)
    try {
      await access(metadataPath)
    } catch (error) {
      if (hasErrorCode(error, 'ENOENT')) return null
      throw new Error(
        `Unable to access repository metadata at "${metadataPath}": ${errorMessage(error)}`,
      )
    }
    const metadata =
      repositoryId === PERSONAL_SPACE_ID
        ? await this.read(metadataPath, personalSchema.extend({ agent: storedTeamSchema }))
        : await this.read(metadataPath, repositorySchema)
    if (metadata.project.id !== repositoryId)
      throw new Error(`Repository identity does not match its directory: ${metadataPath}`)
    if (metadata.knowledge.some((record) => record.projectId !== repositoryId))
      throw new Error(`Confirmed knowledge does not match its repository: ${metadataPath}`)
    if (
      metadata.activities.some(
        (activity) => activity.projectId !== repositoryId || !isRepositoryActivity(activity),
      )
    )
      throw new Error(`Repository activity does not match its repository scope: ${metadataPath}`)
    const state = emptyState()
    state.activeProjectId = repositoryId
    if (repositoryId === PERSONAL_SPACE_ID) {
      if (!('agent' in metadata)) throw new Error('Instant assistant configuration is missing.')
      const agent = normalizePersonalTeam(teamSchema.parse(metadata.agent))
      validatePersonalTeam(agent)
      state.personal = { ...metadata.project, team: agent }
      state.activeProjectId = null
    } else state.projects.push({ ...metadata.project, team: defaultTeam() })
    state.knowledge.push(...metadata.knowledge)
    state.activities.push(...metadata.activities)
    for (const sessionId of metadata.sessionIds) {
      const path = this.paths.history(repositoryId, sessionId)
      const history = await this.read(path, historySchema)
      if (history.discussion.id !== sessionId || history.discussion.projectId !== repositoryId)
        throw new Error(`Session identity does not match its repository directory: ${path}`)
      for (const record of [...history.executions, ...history.checks, ...history.activities])
        if (record.projectId !== repositoryId || record.discussionId !== sessionId)
          throw new Error(`Execution record does not match its session: ${path}`)
      state.discussions.push(history.discussion)
      state.executions.push(...history.executions)
      state.checks.push(...history.checks)
      state.activities.push(...history.activities)
    }
    validateReferences(state)
    for (const discussion of state.discussions) {
      discussion.status = DISCUSSION_STATUS.idle
      for (const message of discussion.messages) {
        if (message.status === MESSAGE_STATUS.streaming || message.queued) {
          message.status = MESSAGE_STATUS.interrupted
          message.queued = false
        }
      }
    }
    for (const execution of state.executions) {
      if (execution.status === EXECUTION_STATUS.running) {
        execution.status = EXECUTION_STATUS.interrupted
        execution.error =
          'cohort closed before this invocation finished. Inspect existing changes before continuing.'
        execution.completedAt = Date.now()
      }
    }
    for (const check of state.checks) {
      if (check.status === CHECK_STATUS.running) {
        check.status = CHECK_STATUS.interrupted
        check.completedAt = Date.now()
      }
    }
    for (const activity of state.activities) {
      if (activity.status === ACTIVITY_STATUS.running) activity.status = ACTIVITY_STATUS.failed
    }
    return state
  }

  save(state: PersistentState): Promise<void> {
    validateReferences(state)
    const discussions = groupBy(state.discussions, (item) => item.projectId)
    const executions = groupBy(state.executions, (item) => item.discussionId)
    const checks = groupBy(state.checks, (item) => item.discussionId)
    const activities = groupBy(
      state.activities.filter((item) => !isRepositoryActivity(item)),
      (item) => item.discussionId,
    )
    const repositoryActivities = groupBy(
      state.activities.filter(isRepositoryActivity),
      (item) => item.projectId,
    )
    const knowledge = groupBy(state.knowledge, (item) => item.projectId)
    const writes: PreparedWrite[] = []
    for (const project of workspaceContexts(state)) {
      const sessions = discussions.get(project.id) ?? []
      for (const discussion of sessions)
        writes.push(
          this.prepare(
            this.paths.history(project.id, discussion.id),
            {
              version: 2,
              discussion,
              executions: executions.get(discussion.id) ?? [],
              checks: checks.get(discussion.id) ?? [],
              activities: activities.get(discussion.id) ?? [],
            },
            historySchema,
          ),
        )
      const metadata = {
        version: 1,
        project,
        knowledge: knowledge.get(project.id) ?? [],
        activities: repositoryActivities.get(project.id) ?? [],
        sessionIds: sessions.map((discussion) => discussion.id),
      }
      const path = this.paths.repositoryMetadata(project.id)
      writes.push(
        isPersonal(project)
          ? this.prepare(
              path,
              { ...metadata, agent: project.team },
              personalInputSchema,
              storedRepository,
            )
          : this.prepare(path, metadata, repositoryInputSchema, storedRepository),
      )
    }
    writes.push(
      this.prepare(
        join(this.directory, 'workspace.json'),
        {
          version: state.version,
          activeProjectId: state.activeProjectId,
          repositoryIds: state.projects.map((project) => project.id),
          ...(state.personal ? { personal: true } : {}),
          ...(state.recentWorkspaces ? { recentWorkspaces: state.recentWorkspaces } : {}),
        },
        indexSchema,
      ),
    )
    const paths = new Set(writes.map((write) => write.path))
    for (const path of this.prepared.keys()) if (!paths.has(path)) this.prepared.delete(path)
    if (this.pending) {
      this.pending.writes = writes
      return this.pending.promise
    }
    const pending: PendingSave = { writes, promise: Promise.resolve() }
    const operation = this.queue.then(async () => {
      this.pending = null
      for (const write of pending.writes) await this.write(write)
    })
    pending.promise = operation
    this.pending = pending
    this.queue = operation.catch((error: unknown) => {
      console.error('Workspace persistence failed:', error)
    })
    return operation
  }

  removeSession(repositoryId: string, discussionId: string): Promise<void> {
    const sessionDirectory = this.paths.discussion(repositoryId, discussionId)
    const scratchDirectory = this.paths.discussionScratch(repositoryId, discussionId)
    const historyPath = this.paths.history(repositoryId, discussionId)
    const operation = this.queue.then(async () => {
      this.prepared.delete(historyPath)
      this.saved.delete(historyPath)
      await Promise.all([
        rm(sessionDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }),
        rm(scratchDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }),
      ])
    })
    this.queue = operation.catch((error: unknown) => {
      console.error('Workspace session removal failed:', error)
    })
    return operation
  }
}
