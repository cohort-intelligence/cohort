import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import { hasErrorCode } from '../../projects/project-files'
import type { StoragePaths } from '../../storage/paths'
import { toolModeSchema, type ToolMode } from '../../../shared/tool-settings'

const grantsSchema = z.object({
  version: z.literal(1),
  revision: z.number().int().nonnegative(),
  mode: toolModeSchema.default('manual'),
  tools: z.record(z.string(), z.object({ identity: z.string(), approvedAt: z.number() })),
})
type Grants = z.infer<typeof grantsSchema>

export class ToolGrantStore {
  private readonly queues = new Map<string, Promise<void>>()
  private readonly cache = new Map<string, Grants>()

  constructor(private readonly paths: StoragePaths) {}

  private async load(sessionId: string): Promise<Grants> {
    let state: Grants
    try {
      state = grantsSchema.parse(
        JSON.parse(await readFile(this.paths.toolGrants(sessionId), 'utf8')),
      )
    } catch (error) {
      if (!hasErrorCode(error, 'ENOENT')) throw error
      state = { version: 1, revision: 0, mode: 'manual', tools: {} }
    }
    this.cache.set(sessionId, structuredClone(state))
    return state
  }

  private transaction<T>(sessionId: string, work: (state: Grants) => Promise<T>): Promise<T> {
    const previous = this.queues.get(sessionId) ?? Promise.resolve()
    const operation = previous.then(async () => work(await this.load(sessionId)))
    const settled = operation.then(
      () => undefined,
      () => undefined,
    )
    this.queues.set(sessionId, settled)
    void settled.then(() => {
      if (this.queues.get(sessionId) === settled) this.queues.delete(sessionId)
    })
    return operation
  }

  private async save(sessionId: string, state: Grants): Promise<void> {
    const destination = this.paths.toolGrants(sessionId)
    await mkdir(dirname(destination), { recursive: true, mode: 0o700 })
    const temporary = `${destination}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, JSON.stringify(state), { mode: 0o600 })
      await rename(temporary, destination)
    } finally {
      await rm(temporary, { force: true })
    }
  }

  private async commit(
    sessionId: string,
    previous: Grants,
    next: Grants,
    validate?: () => void,
  ): Promise<void> {
    validate?.()
    await this.save(sessionId, next)
    try {
      validate?.()
    } catch (error) {
      await this.save(sessionId, previous)
      throw error
    }
    this.cache.set(sessionId, structuredClone(next))
  }

  read(sessionId: string): Promise<Grants> {
    return this.transaction(sessionId, async (state) => structuredClone(state))
  }

  snapshot(sessionId: string) {
    const state = this.cache.get(sessionId)
    return {
      mode: state?.mode ?? 'manual',
      grants: Object.entries(state?.tools ?? {}).map(([toolId, grant]) => ({ toolId, ...grant })),
    }
  }

  revision(sessionId: string): number | undefined {
    return this.cache.get(sessionId)?.revision
  }

  setMode(sessionId: string, mode: ToolMode): Promise<void> {
    return this.transaction(sessionId, async (state) => {
      if (state.mode === mode) return
      const next = { ...state, mode, revision: state.revision + 1 }
      await this.commit(sessionId, state, next)
    })
  }

  inspect(
    sessionId: string,
    toolId: string,
    identity: string,
  ): Promise<{ approved: boolean; revision: number }> {
    return this.transaction(sessionId, async (state) => ({
      approved: Object.hasOwn(state.tools, toolId) && state.tools[toolId]!.identity === identity,
      revision: state.revision,
    }))
  }

  approve(
    sessionId: string,
    toolId: string,
    identity: string,
    revision: number,
    validate?: () => void,
  ): Promise<boolean> {
    return this.transaction(sessionId, async (state) => {
      if (state.revision !== revision) return false
      validate?.()
      if (state.tools[toolId]?.identity === identity) return true
      const next = {
        ...state,
        tools: { ...state.tools, [toolId]: { identity, approvedAt: Date.now() } },
      }
      await this.commit(sessionId, state, next, validate)
      return true
    })
  }

  revoke(sessionId: string, toolId?: string): Promise<void> {
    return this.transaction(sessionId, async (state) => {
      const next = structuredClone(state)
      if (toolId) delete next.tools[toolId]
      else {
        next.tools = {}
        next.mode = 'manual'
      }
      next.revision++
      await this.commit(sessionId, state, next)
    })
  }

  revokeDenied(sessionId: string, toolIds: string[]): Promise<void> {
    if (!toolIds.length) return Promise.resolve()
    return this.transaction(sessionId, async (state) => {
      const granted = toolIds.filter((toolId) => Object.hasOwn(state.tools, toolId))
      if (!granted.length) return
      const next = structuredClone(state)
      for (const toolId of granted) delete next.tools[toolId]
      next.revision++
      await this.commit(sessionId, state, next)
    })
  }

  remove(sessionId: string): Promise<void> {
    const previous = this.queues.get(sessionId) ?? Promise.resolve()
    const operation = previous.then(async () => {
      this.cache.delete(sessionId)
      await rm(this.paths.toolGrants(sessionId), { force: true })
    })
    const settled = operation.then(
      () => undefined,
      () => undefined,
    )
    this.queues.set(sessionId, settled)
    void settled.then(() => {
      if (this.queues.get(sessionId) === settled) this.queues.delete(sessionId)
    })
    return operation
  }
}
