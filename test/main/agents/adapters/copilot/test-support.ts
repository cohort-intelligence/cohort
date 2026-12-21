import type {
  CopilotClientOptions,
  GetAuthStatusResponse,
  MessageOptions,
  ModelInfo,
  SessionConfig,
  SessionEvent,
} from '@github/copilot-sdk'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, vi } from 'vitest'
import { temporaryDirectory } from '../../../../support/project'
import { projectSchema } from '../../../../../src/shared/contracts'
import { defaultTeam } from '../../../../../src/shared/team'
import type {
  Harness,
  HarnessTools,
  RunCallbacks,
  RunContext,
} from '../../../../../src/main/agents/interfaces/invocation'
import { InvocationHarness } from '../../../../../src/main/agents/invocation-harness'
import { CopilotAdapter } from '../../../../../src/main/agents/adapters/copilot/adapter'

export { sdk }

const sdk = vi.hoisted(() => ({
  configs: [] as SessionConfig[],
  clients: [] as CopilotClientOptions[],
  send: undefined as (() => Promise<void>) | undefined,
  autoIdle: true,
  listener: undefined as ((event: SessionEvent) => void) | undefined,
  stop: vi.fn(async (): Promise<Error[]> => []),
  forceStop: vi.fn(async () => undefined),
  disconnect: vi.fn(async () => undefined),
  abort: vi.fn(async () => undefined),
  authenticated: true,
  authType: 'user' as GetAuthStatusResponse['authType'],
  models: [
    { id: 'model-1', name: 'Model 1', capabilities: { supports: { reasoningEffort: false } } },
  ] as ModelInfo[],
  prompts: [] as string[],
  inputs: [] as MessageOptions[],
  start: undefined as (() => Promise<void>) | undefined,
}))

vi.mock('@github/copilot-sdk', () => ({
  RuntimeConnection: {
    forStdio: (options: { args?: string[] }) => options,
  },
  CopilotClient: class {
    constructor(options: CopilotClientOptions) {
      sdk.clients.push(options)
    }
    async start() {
      await sdk.start?.()
    }
    stop = sdk.stop
    forceStop = sdk.forceStop
    async getAuthStatus() {
      return { isAuthenticated: sdk.authenticated, authType: sdk.authType }
    }
    async listModels() {
      return sdk.models
    }
    async createSession(config: SessionConfig) {
      sdk.configs.push(config)
      return {
        on(listener: (event: SessionEvent) => void) {
          sdk.listener = listener
          return () => {
            sdk.listener = undefined
          }
        },
        async send(input: MessageOptions) {
          sdk.prompts.push(input.prompt)
          sdk.inputs.push(input)
          await sdk.send?.()
          if (sdk.autoIdle) sdk.listener?.(idleEvent())
          return 'sent-message'
        },
        abort: sdk.abort,
        disconnect: sdk.disconnect,
      }
    }
  },
}))

export async function setup(readOnly = true): Promise<{
  harness: Harness
  context: RunContext
  runtimeDirectory: string
}> {
  const directory = await temporaryDirectory()
  const runtimeDirectory = await temporaryDirectory()
  const team = defaultTeam()
  const project = projectSchema.parse({
    id: 'project',
    path: directory,
    name: 'Fixture',
    branch: null,
    team,
    files: [],
    changes: [],
    scripts: {},
    codeState: null,
    scanError: null,
    lastOpenedAt: 0,
  })
  return {
    harness: new InvocationHarness(createTestRuntime(runtimeDirectory)),
    runtimeDirectory,
    context: {
      key: 'discussion',
      project,
      member: team.members[0]!,
      directory,
      readOnly,
      history: [],
      knowledge: [],
    },
  }
}

export function seedCopilotConnection(accountDirectory: string): void {
  mkdirSync(accountDirectory, { recursive: true })
  writeFileSync(join(accountDirectory, 'connected'), 'connected\n')
}

export function createTestRuntime(directory: string): CopilotAdapter {
  seedCopilotConnection(join(directory, 'account'))
  return new CopilotAdapter(directory)
}

export function callbacks(): RunCallbacks {
  return {
    event: vi.fn(),
    ask: vi.fn().mockResolvedValue({ approved: true, answer: 'yes' }),
    releaseApprovals: vi.fn(),
  }
}

export function idleEvent(): Extract<SessionEvent, { type: 'session.idle' }> {
  return {
    id: 'idle',
    parentId: null,
    timestamp: new Date().toISOString(),
    type: 'session.idle',
    ephemeral: true,
    data: {},
  }
}

export function messageEvent(
  content: string,
): Extract<SessionEvent, { type: 'assistant.message' }> {
  return {
    id: 'answer',
    parentId: null,
    timestamp: new Date().toISOString(),
    type: 'assistant.message',
    data: { messageId: 'answer', content },
  }
}

export function tools(value: string): HarnessTools {
  return [
    {
      name: 'project_diff',
      description: 'Get diff',
      parameters: { type: 'object' },
      handler: vi.fn(() => value),
    },
  ]
}

beforeEach(() => {
  sdk.configs.length = 0
  sdk.clients.length = 0
  sdk.send = undefined
  sdk.autoIdle = true
  sdk.listener = undefined
  sdk.authenticated = true
  sdk.authType = 'user'
  sdk.models = [
    { id: 'model-1', name: 'Model 1', capabilities: { supports: { reasoningEffort: false } } },
  ] as ModelInfo[]
  sdk.prompts.length = 0
  sdk.inputs.length = 0
  sdk.start = undefined
  vi.clearAllMocks()
})
