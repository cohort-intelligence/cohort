import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { hasErrorCode } from '../../projects/project-files'
import type { StoragePaths } from '../../storage/paths'
import type { ToolResult, ToolTextOutput } from '../interfaces'
import { ToolFailure } from '../errors'
import { PagedToolOutput } from './writer'

export const TOOL_OUTPUT_LIMITS = {
  pageCharacters: 12_000,
  resultBytes: 16 * 1024 * 1024,
  sessionBytes: 256 * 1024 * 1024,
} as const

export const resultManifestSchema = z.object({
  version: z.literal(1),
  toolId: z.string(),
  status: z.enum(['success', 'error', 'denied']),
  createdAt: z.number(),
  totalPages: z.number().int().positive(),
  bytes: z.number().int().nonnegative(),
  truncated: z.boolean(),
})
export type ResultManifest = z.infer<typeof resultManifestSchema>

export class ToolResultStore {
  private readonly budgets = new Map<string, Promise<{ bytes: number }>>()

  constructor(
    readonly paths: StoragePaths,
    readonly limits: {
      pageCharacters: number
      resultBytes: number
      sessionBytes: number
    } = TOOL_OUTPUT_LIMITS,
  ) {
    if (
      !Number.isInteger(limits.pageCharacters) ||
      limits.pageCharacters < 2 ||
      limits.resultBytes < 1 ||
      limits.sessionBytes < limits.resultBytes
    )
      throw new Error('Invalid tool output limits.')
  }

  private async usage(sessionId: string): Promise<{ bytes: number }> {
    let pending = this.budgets.get(sessionId)
    if (!pending) {
      pending = (async () => {
        let entries: string[]
        try {
          entries = await readdir(this.paths.toolResults(sessionId))
        } catch (error) {
          if (hasErrorCode(error, 'ENOENT')) return { bytes: 0 }
          throw error
        }
        let bytes = 0
        for (const entry of entries) {
          if (!/^[a-f0-9-]{36}$/.test(entry)) continue
          try {
            const manifest = resultManifestSchema.parse(
              JSON.parse(
                await readFile(
                  join(this.paths.toolResult(sessionId, entry), 'manifest.json'),
                  'utf8',
                ),
              ),
            )
            bytes += manifest.bytes
          } catch (error) {
            if (!hasErrorCode(error, 'ENOENT')) throw error
            // An interrupted invocation never published a complete manifest.
            await rm(this.paths.toolResult(sessionId, entry), { recursive: true, force: true })
          }
        }
        return { bytes }
      })()
      this.budgets.set(sessionId, pending)
    }
    return pending
  }

  async reserve(sessionId: string, bytes: number): Promise<void> {
    const usage = await this.usage(sessionId)
    if (usage.bytes + bytes > this.limits.sessionBytes)
      throw new ToolFailure(
        'This conversation reached its tool-output storage quota.',
        'TOOL_SESSION_QUOTA',
      )
    usage.bytes += bytes
  }

  async release(sessionId: string, bytes: number): Promise<void> {
    const usage = await this.usage(sessionId)
    if (bytes > usage.bytes) throw new Error('Tool output storage accounting is inconsistent.')
    usage.bytes -= bytes
  }

  output(sessionId: string, toolId: string): ToolTextOutput {
    return new PagedToolOutput(this, sessionId, toolId, randomUUID())
  }

  async publish(sessionId: string, resultId: string, manifest: ResultManifest): Promise<void> {
    const directory = this.paths.toolResult(sessionId, resultId)
    await mkdir(directory, { recursive: true, mode: 0o700 })
    await writeFile(join(directory, 'manifest.tmp'), JSON.stringify(manifest), { mode: 0o600 })
    await rename(join(directory, 'manifest.tmp'), join(directory, 'manifest.json'))
  }

  async page(sessionId: string, resultId: string, page: number): Promise<ToolResult> {
    const directory = this.paths.toolResult(sessionId, resultId)
    let manifest: ResultManifest
    try {
      manifest = resultManifestSchema.parse(
        JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8')),
      )
    } catch (error) {
      if (hasErrorCode(error, 'ENOENT'))
        throw new ToolFailure(
          'Tool result is unavailable in this conversation.',
          'TOOL_RESULT_NOT_FOUND',
        )
      throw error
    }
    if (!Number.isInteger(page) || page < 1 || page > manifest.totalPages)
      throw new ToolFailure(
        `Page must be between 1 and ${manifest.totalPages}.`,
        'TOOL_PAGE_OUT_OF_RANGE',
      )
    const text = await readFile(
      join(directory, 'pages', `${String(page).padStart(6, '0')}.txt`),
      'utf8',
    )
    return {
      type: 'tool_result',
      status: manifest.status,
      content: [{ type: 'text', text }],
      page: {
        resultId,
        page,
        totalPages: manifest.totalPages,
        nextPage: page < manifest.totalPages ? page + 1 : null,
        truncated: manifest.truncated,
      },
    }
  }
}
