import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ToolFailure } from '../errors'
import type { ToolResult, ToolStatus, ToolTextOutput } from '../interfaces'
import type { ToolResultStore } from './results'

export class PagedToolOutput implements ToolTextOutput {
  private buffer = ''
  private pageCount = 0
  private bytes = 0
  private reserved = 0
  private spilled = false
  private finished = false
  private truncated = false
  private discarded = false
  private readonly directory: string

  constructor(
    private readonly store: ToolResultStore,
    private readonly sessionId: string,
    private readonly toolId: string,
    private readonly resultId: string,
  ) {
    this.directory = store.paths.toolResult(sessionId, resultId)
  }

  async append(text: string): Promise<void> {
    if (this.finished) throw new Error('Tool output is already complete.')
    const bytes = Buffer.byteLength(this.buffer + text) - Buffer.byteLength(this.buffer)
    if (this.bytes + bytes > this.store.limits.resultBytes) {
      this.truncated = true
      throw new ToolFailure(
        'Tool output exceeded its size limit; the saved output is incomplete.',
        'TOOL_OUTPUT_LIMIT',
      )
    }
    try {
      if (!this.spilled && this.buffer.length + text.length > this.store.limits.pageCharacters) {
        await this.store.reserve(this.sessionId, this.bytes)
        this.reserved += this.bytes
        this.spilled = true
        await mkdir(join(this.directory, 'pages'), { recursive: true, mode: 0o700 })
      }
      if (this.spilled) {
        await this.store.reserve(this.sessionId, bytes)
        this.reserved += bytes
      }
    } catch (error) {
      this.truncated = true
      throw error
    }
    this.bytes += bytes
    this.buffer += text
    while (this.buffer.length > this.store.limits.pageCharacters) {
      let end = this.store.limits.pageCharacters
      const last = this.buffer.charCodeAt(end - 1)
      if (last >= 0xd800 && last <= 0xdbff) end--
      await this.writePage(this.buffer.slice(0, end))
      this.buffer = this.buffer.slice(end)
    }
  }

  private async writePage(text: string): Promise<void> {
    this.pageCount++
    await writeFile(
      join(this.directory, 'pages', `${String(this.pageCount).padStart(6, '0')}.txt`),
      text,
      { mode: 0o600 },
    )
  }

  async finish(status: ToolStatus): Promise<ToolResult> {
    if (this.finished) throw new Error('Tool output is already complete.')
    this.finished = true
    if (this.truncated) status = 'error'
    if (!this.spilled)
      return { type: 'tool_result', status, content: [{ type: 'text', text: this.buffer }] }
    if (this.buffer || !this.pageCount) await this.writePage(this.buffer)
    await this.store.publish(this.sessionId, this.resultId, {
      version: 1,
      toolId: this.toolId,
      status,
      createdAt: Date.now(),
      totalPages: this.pageCount,
      bytes: this.bytes,
      truncated: this.truncated,
    })
    return this.store.page(this.sessionId, this.resultId, 1)
  }

  async discard(): Promise<void> {
    if (this.discarded) return
    this.finished = true
    if (this.spilled) {
      await rm(this.directory, { recursive: true, force: true })
      await this.store.release(this.sessionId, this.reserved)
    }
    this.discarded = true
  }
}
