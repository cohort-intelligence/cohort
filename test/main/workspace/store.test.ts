import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { projectFixture, checkFixture, executionFixture } from '../../support/renderer'
import { temporaryDirectory } from '../../support/project'
import { discussionSchema } from '../../../src/shared/contracts'
import { conversationTimeline } from '../../../src/shared/conversation-timeline'
import { emptyState, WorkspaceStore } from '../../../src/main/workspace/store'
import { StoragePaths } from '../../../src/main/storage/paths'
import { BRAND } from '../../../src/shared/brand'
import { PERSONAL_SPACE_ID, personalProject } from '../../../src/shared/personal'
import * as fileOperations from '../../../src/main/storage/file-operations'

function storedDiscussion(id = 'discussion') {
  return discussionSchema.parse({
    id,
    projectId: 'project',
    memberId: 'coordinator',
    title: 'Topic',
    createdAt: 1,
    updatedAt: 1,
    archived: false,
    contextFiles: [],
    status: 'idle',
    error: null,
    messages: [
      {
        id: 'answer',
        role: 'assistant',
        memberId: 'coordinator',
        content: 'Original content',
        createdAt: 1,
        status: 'complete',
      },
    ],
  })
}

describe('discussion persistence', () => {
  it('serializes only changed partitions while detecting in-place message changes', async () => {
    const state = emptyState()
    state.projects.push(projectFixture())
    state.discussions.push(storedDiscussion(), { ...storedDiscussion('other'), messages: [] })
    const store = new WorkspaceStore(await temporaryDirectory())
    await store.save(state)
    const stringify = vi.spyOn(JSON, 'stringify')
    try {
      await store.save(state)
      expect(stringify).not.toHaveBeenCalled()
      state.discussions[0]!.messages[0]!.content = 'Changed in place'
      await store.save(state)
      expect(stringify).toHaveBeenCalledTimes(1)
      expect((await store.load()).discussions[0]!.messages[0]!.content).toBe('Changed in place')
    } finally {
      stringify.mockRestore()
    }
  })

  it('coalesces queued saves and captures the latest state before asynchronous writes', async () => {
    const state = emptyState()
    state.projects.push(projectFixture())
    state.discussions.push(storedDiscussion())
    const store = new WorkspaceStore(await temporaryDirectory())
    const first = store.save(state)
    state.discussions[0]!.messages[0]!.content = 'Latest submitted content'
    const latest = store.save(state)
    expect(latest).toBe(first)
    state.discussions[0]!.messages[0]!.content = 'Not submitted'
    await latest
    expect((await store.load()).discussions[0]!.messages[0]!.content).toBe(
      'Latest submitted content',
    )
  })

  it('retries a failed partition write instead of treating its prepared content as saved', async () => {
    const state = emptyState()
    state.projects.push(projectFixture())
    state.discussions.push(storedDiscussion())
    const store = new WorkspaceStore(await temporaryDirectory())
    const write = vi
      .spyOn(fileOperations, 'atomicWrite')
      .mockRejectedValueOnce(new Error('Disk full'))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await expect(store.save(state)).rejects.toThrow('Disk full')
      expect(log).toHaveBeenCalledWith('Workspace persistence failed:', expect.any(Error))
      await store.save(state)
      expect((await store.load()).discussions[0]!.messages[0]!.content).toBe('Original content')
    } finally {
      write.mockRestore()
      log.mockRestore()
    }
  })

  it('retains discussion order and interrupts unfinished execution, checks, queued inputs and reasoning', async () => {
    const store = new WorkspaceStore(await temporaryDirectory())
    const state = emptyState()
    state.projects.push(projectFixture())
    state.discussions.push(
      discussionSchema.parse({
        id: 'discussion',
        projectId: 'project',
        memberId: 'coordinator',
        title: 'Topic',
        createdAt: 1,
        updatedAt: 1,
        archived: false,
        contextFiles: [],
        status: 'running',
        error: null,
        messages: [
          {
            id: 'thought',
            role: 'assistant',
            memberId: 'coordinator',
            kind: 'reasoning',
            content: 'Reasoning',
            createdAt: 100,
            sequence: 2,
            status: 'streaming',
          },
          {
            id: 'answer',
            role: 'assistant',
            memberId: 'coordinator',
            content: 'Answer',
            createdAt: 100,
            sequence: 4,
            status: 'complete',
          },
          {
            id: 'followup',
            role: 'user',
            memberId: null,
            content: 'Also check errors',
            createdAt: 101,
            sequence: 5,
            status: 'complete',
            queued: true,
          },
        ],
      }),
    )
    state.activities.push({
      id: 'read',
      projectId: 'project',
      discussionId: 'discussion',
      runId: 'run',
      memberId: 'coordinator',
      label: 'Read',
      detail: 'feature.ts',
      status: 'running',
      createdAt: 100,
      sequence: 3,
    })
    state.executions.push({ ...executionFixture(), status: 'running', completedAt: null })
    state.checks.push({ ...checkFixture(), status: 'running', completedAt: null })
    await store.save(state)
    const restored = await store.load()
    expect(restored.version).toBe(2)
    expect(restored).not.toHaveProperty('tasks')
    expect(restored.discussions[0]!.messages[0]).toMatchObject({
      content: 'Reasoning',
      status: 'interrupted',
      sequence: 2,
    })
    expect(restored.discussions[0]!.messages[2]).toMatchObject({
      queued: false,
      status: 'interrupted',
    })
    expect(restored.discussions[0]!.status).toBe('idle')
    expect(restored.executions[0]).toMatchObject({ status: 'interrupted' })
    expect(restored.checks[0]).toMatchObject({ status: 'interrupted' })
    expect(
      conversationTimeline(restored.discussions[0]!.messages, restored.activities).map(
        (entry) => entry.item.id,
      ),
    ).toEqual(['thought', 'read', 'answer', 'followup'])
  })

  it('stores reported usage beside executions that have none without changing the history version', async () => {
    const store = new WorkspaceStore(await temporaryDirectory())
    const state = emptyState()
    state.projects.push(projectFixture())
    state.discussions.push(storedDiscussion())
    const usage = { inputTokens: 2_100, outputTokens: 100, cachedInputTokens: 800, costUsd: 0.02 }
    state.executions.push(
      { ...executionFixture(), id: 'unmeasured' },
      { ...executionFixture(), id: 'measured', usage },
    )
    await store.save(state)
    const restored = await store.load()
    expect(restored.version).toBe(2)
    expect(restored.executions.map((execution) => execution.usage)).toEqual([undefined, usage])
    expect(restored.executions[0]).not.toHaveProperty('usage')
  })

  it('keeps history version 2 without duplicating Team configuration', async () => {
    const directory = await temporaryDirectory()
    const store = new WorkspaceStore(directory)
    const state = emptyState()
    const project = projectFixture()
    project.team.members[0]!.prompt = 'Custom instructions'
    state.projects.push(project)
    await store.save(state)
    const saved = JSON.parse(await readFile(join(directory, 'workspace.json'), 'utf8'))
    expect(saved.version).toBe(2)
    expect(saved.repositoryIds).toEqual(['project'])
    expect(saved).not.toHaveProperty('projects')
    const metadata = JSON.parse(
      await readFile(new StoragePaths(directory).repositoryMetadata('project'), 'utf8'),
    )
    expect(metadata.project).not.toHaveProperty('team')
    expect((await store.load()).version).toBe(2)
  })

  it.each([1, 3])(
    'rejects version %s state explicitly instead of migrating or silently discarding it',
    async (version) => {
      const directory = await temporaryDirectory()
      const file = join(directory, 'workspace.json')
      const original = JSON.stringify({ ...emptyState(), version })
      await writeFile(file, original)
      await expect(new WorkspaceStore(directory).load()).rejects.toThrow(
        `Workspace history version mismatch: this build requires version 2.\nClose ${BRAND.displayName} and delete "${file}" before restarting.`,
      )
      expect(await readFile(file, 'utf8')).toBe(original)
    },
  )

  it('restores repository fields from metadata without duplicating them in the global index', async () => {
    const directory = await temporaryDirectory()
    const state = emptyState()
    state.projects.push(projectFixture())
    const store = new WorkspaceStore(directory)
    await store.save(state)
    const restored = await new WorkspaceStore(directory).load()
    expect(restored.version).toBe(2)
    expect(restored.projects[0]!.id).toBe(state.projects[0]!.id)
    expect(restored.projects[0]!.path).toBe(state.projects[0]!.path)
  })

  it('reports malformed version 2 history without changing the file', async () => {
    const directory = await temporaryDirectory()
    const file = join(directory, 'workspace.json')
    const original = JSON.stringify({ version: 2, projects: [], discussions: [] })
    await writeFile(file, original)
    await expect(new WorkspaceStore(directory).load()).rejects.toThrow('Invalid workspace index')
    expect(await readFile(file, 'utf8')).toBe(original)
  })

  it('reports corrupt session data with its exact path without overwriting it', async () => {
    const directory = await temporaryDirectory()
    const store = new WorkspaceStore(directory)
    const state = emptyState()
    state.projects.push(projectFixture())
    state.discussions.push(
      discussionSchema.parse({
        id: 'discussion',
        projectId: 'project',
        title: 'Retained session',
        memberId: 'coordinator',
        createdAt: 1,
        updatedAt: 1,
        archived: false,
        contextFiles: [],
        messages: [],
        status: 'idle',
        error: null,
      }),
    )
    await store.save(state)
    const path = new StoragePaths(directory).history('project', 'discussion')
    const original = '{corrupt session'
    await writeFile(path, original)
    await expect(new WorkspaceStore(directory).load()).rejects.toThrow(path)
    expect(await readFile(path, 'utf8')).toBe(original)
  })

  it('rejects records from another session instead of dropping or mixing them', async () => {
    const state = emptyState()
    state.projects.push(projectFixture())
    state.executions.push(executionFixture())
    const store = new WorkspaceStore(await temporaryDirectory())
    expect(() => store.save(state)).toThrow('unknown repository or session')
  })

  it('rejects confirmed knowledge stored under the wrong repository', async () => {
    const directory = await temporaryDirectory()
    const state = emptyState()
    state.projects.push(projectFixture())
    state.knowledge.push({
      id: 'knowledge',
      projectId: 'project',
      discussionId: null,
      content: 'Repository-specific knowledge',
      createdAt: 1,
      supersedes: null,
    })
    await new WorkspaceStore(directory).save(state)
    const path = new StoragePaths(directory).repositoryMetadata('project')
    const metadata = JSON.parse(await readFile(path, 'utf8'))
    metadata.knowledge[0].projectId = 'another-project'
    const original = JSON.stringify(metadata)
    await writeFile(path, original)
    await expect(new WorkspaceStore(directory).load()).rejects.toThrow(
      'Confirmed knowledge does not match its repository',
    )
    expect(await readFile(path, 'utf8')).toBe(original)
  })

  it('retains failed repository commands without creating a synthetic conversation directory', async () => {
    const directory = await temporaryDirectory()
    const state = emptyState()
    state.projects.push(projectFixture())
    state.activities.push({
      id: 'invalid-settings',
      projectId: 'project',
      discussionId: 'project:project',
      runId: null,
      memberId: 'coordinator',
      label: 'save-team failed',
      detail: 'Unsupported reasoning effort',
      status: 'failed',
      createdAt: 1,
      sequence: 1,
    })
    const store = new WorkspaceStore(directory)
    await store.save(state)
    const metadata = JSON.parse(
      await readFile(new StoragePaths(directory).repositoryMetadata('project'), 'utf8'),
    )
    expect(metadata.sessionIds).toEqual([])
    expect(metadata.activities).toEqual(state.activities)
    expect((await new WorkspaceStore(directory).load()).activities).toEqual(state.activities)
    state.activities[0]!.projectId = 'unknown-project'
    state.activities[0]!.discussionId = 'project:unknown-project'
    expect(() => store.save(state)).toThrow('unknown repository or session')
  })

  it('skips unrecognized fields when loading saved workspace, personal space and history files', async () => {
    const directory = await temporaryDirectory()
    const paths = new StoragePaths(directory)
    const state = emptyState()
    state.personal = personalProject(join(directory, 'scratch', 'personal'))
    state.discussions.push({
      ...storedDiscussion('personal-chat'),
      projectId: PERSONAL_SPACE_ID,
    })
    await new WorkspaceStore(directory).save(state)

    const indexPath = join(directory, 'workspace.json')
    const index = JSON.parse(await readFile(indexPath, 'utf8'))
    index.legacyFlag = true
    await writeFile(indexPath, JSON.stringify(index))

    const spacePath = paths.repositoryMetadata(PERSONAL_SPACE_ID)
    const space = JSON.parse(await readFile(spacePath, 'utf8'))
    space.agent.name = 'Legacy Instant Team'
    space.agent.members[0].obsoleteOption = 'ignored'
    space.unknownTopLevel = 123
    await writeFile(spacePath, JSON.stringify(space))

    const historyPath = paths.history(PERSONAL_SPACE_ID, 'personal-chat')
    const history = JSON.parse(await readFile(historyPath, 'utf8'))
    history.extraHistoryField = 'skip-me'
    await writeFile(historyPath, JSON.stringify(history))

    const loaded = await new WorkspaceStore(directory).load()
    expect(loaded.personal?.id).toBe(PERSONAL_SPACE_ID)
    expect(loaded.personal?.team).not.toHaveProperty('name')
    expect(loaded.personal?.team.members[0]).not.toHaveProperty('obsoleteOption')
    expect(loaded.discussions.map((item) => item.id)).toEqual(['personal-chat'])
  })
})
