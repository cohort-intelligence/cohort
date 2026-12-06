import { vi } from 'vitest'
import { temporaryDirectory } from '../../support/project'
import { StoragePaths, toolSessionId } from '../../../src/main/storage/paths'
import type { ManagedTool, ToolHooks, ToolRunContext } from '../../../src/main/tools/interfaces'
import { ToolRuntime } from '../../../src/main/tools/runtime'
import { ToolResultStore } from '../../../src/main/tools/storage/results'
import { ToolGrantStore } from '../../../src/main/tools/storage/grants'

export async function toolFixture(hooks: ToolHooks = {}) {
  const root = await temporaryDirectory()
  const paths = new StoragePaths(root)
  const results = new ToolResultStore(paths, {
    pageCharacters: 128,
    resultBytes: 64_000,
    sessionBytes: 128_000,
  })
  const grants = new ToolGrantStore(paths)
  const runtime = new ToolRuntime(results, grants, hooks)
  const controller = new AbortController()
  const context: ToolRunContext = {
    sessionId: toolSessionId('project', 'conversation'),
    directory: root,
    signal: controller.signal,
    permissions: {},
    ask: vi.fn<NonNullable<ToolRunContext['ask']>>(async () => ({ approved: true, answer: '' })),
    activity: vi.fn(),
  }
  return { root, paths, results, grants, runtime, controller, context }
}

export function fixtureTool(overrides: Partial<ManagedTool> = {}): ManagedTool {
  return {
    id: 'fixture/lookup',
    name: 'fixture_lookup',
    provider: 'Fixture',
    parameters: { type: 'object', properties: {} },
    defaultPermission: 'auto',
    handler: vi.fn(async (args: unknown) => ({ args })),
    ...overrides,
  }
}

export function invocation(name = 'fixture_lookup', signal?: AbortSignal) {
  return { sessionId: 'native-session', toolCallId: 'call', toolName: name, arguments: {}, signal }
}
