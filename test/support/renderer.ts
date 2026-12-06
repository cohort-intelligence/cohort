import type {
  CheckRecord,
  Execution,
  Project,
  TeamMember,
  WorkspaceSnapshot,
} from '../../src/shared/contracts'
import { defaultTeam } from '../../src/shared/team'
import { defaultGlobalSettings } from '../../src/shared/settings'

export function projectFixture(id = 'project'): Project {
  return {
    id,
    path: 'Q:\\project',
    name: 'Project',
    branch: 'main',
    team: defaultTeam(),
    files: [],
    changes: [],
    scripts: {},
    codeState: { id: 'baseline', head: 'head', capturedAt: 1, fileCount: 1 },
    scanError: null,
    lastOpenedAt: 1,
  }
}

export function memberFixture(id: string, role: TeamMember['role']): TeamMember {
  return { id, name: id, role, prompt: 'Instructions', model: null, plugins: [] }
}

export function executionFixture(): Execution {
  return {
    id: 'run',
    projectId: 'project',
    discussionId: 'discussion',
    operationId: 'operation',
    parentRunId: null,
    memberId: 'coordinator',
    owner: 'user',
    phase: 'discussion',
    readOnly: false,
    workspace: {
      id: 'workspace',
      path: 'Q:\\project',
      repositoryPath: 'Q:\\project\\.git',
      branch: 'main',
      head: 'head',
    },
    status: 'complete',
    startedAt: 1,
    completedAt: 2,
    inputMessageId: null,
    messageIds: [],
    codeStateBefore: { id: 'baseline', head: 'head', capturedAt: 1, fileCount: 1 },
    codeStateAfter: { id: 'result', head: 'head', capturedAt: 2, fileCount: 2 },
    error: null,
  }
}

export function checkFixture(): CheckRecord {
  const execution = executionFixture()
  return {
    id: 'check',
    projectId: execution.projectId,
    discussionId: execution.discussionId,
    runId: execution.id,
    memberId: execution.memberId,
    workspace: execution.workspace!,
    name: 'test',
    command: 'node test.cjs',
    status: 'passed',
    output: 'Check passed',
    exitCode: 0,
    codeState: execution.codeStateAfter!,
    completedAt: 2,
  }
}

export function snapshotFixture(): WorkspaceSnapshot {
  return {
    version: 2,
    activeProjectId: 'project',
    projects: [projectFixture()],
    discussions: [],
    knowledge: [],
    executions: [],
    checks: [],
    activities: [],
    approvals: [],
    agentRuns: [],
    storageError: null,
    settings: {
      global: defaultGlobalSettings(),
      globalPath: 'Q:\\CohortData\\settings.yaml',
      globalError: null,
    },
    connection: { status: 'disconnected', authenticated: false, error: null, models: [] },
  }
}
