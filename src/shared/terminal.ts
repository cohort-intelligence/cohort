import { z } from 'zod'
import { workbenchContextSchema, workbenchTabIdSchema, type WorkbenchScope } from './workbench'

export const TERMINAL_LIMITS = {
  sessions: 4,
  chunkBytes: 64 * 1024,
  pauseBytes: 256 * 1024,
  resumeBytes: 64 * 1024,
  pendingBytes: 1024 * 1024,
  scrollback: 5_000,
  columns: 1_000,
  rows: 500,
  closeTimeoutMs: 5_000,
} as const

export const terminalSizeSchema = z
  .object({
    columns: z.number().int().min(2).max(TERMINAL_LIMITS.columns),
    rows: z.number().int().min(1).max(TERMINAL_LIMITS.rows),
  })
  .strict()
export type TerminalSize = z.infer<typeof terminalSizeSchema>

export const terminalInfoSchema = z
  .object({
    id: z.string().uuid(),
    tabId: workbenchTabIdSchema,
    context: workbenchContextSchema,
    status: z.enum(['prepared', 'starting', 'running', 'closing', 'exited', 'failed']),
    pid: z.number().int().positive().nullable(),
    shell: z.string().max(4096).nullable(),
    exitCode: z.number().int().nullable(),
    message: z.string().max(8192).nullable(),
  })
  .strict()
export type TerminalInfo = z.infer<typeof terminalInfoSchema>

export const terminalEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('state'), terminal: terminalInfoSchema }).strict(),
  z
    .object({
      type: z.literal('data'),
      id: z.string().uuid(),
      sequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      data: z.string().min(1).max(TERMINAL_LIMITS.chunkBytes),
    })
    .strict(),
])
export type TerminalEvent = z.infer<typeof terminalEventSchema>

export interface TerminalBridge {
  listFontFamilies(): Promise<string[]>
  screenReaderEnabled(): Promise<boolean>
  onScreenReaderChanged(listener: (enabled: boolean) => void): () => void
  prepare(scope: WorkbenchScope, tabId: string): Promise<TerminalInfo>
  start(id: string, size: TerminalSize): Promise<TerminalInfo>
  write(id: string, data: string): Promise<void>
  resize(id: string, size: TerminalSize): Promise<void>
  acknowledge(id: string, sequence: number): Promise<void>
  readClipboard(id: string): Promise<string>
  close(id: string): Promise<void>
  subscribe(listener: (event: TerminalEvent) => void): () => void
}

export function terminalRunning(terminal: TerminalInfo): boolean {
  return terminal.pid !== null || terminal.status === 'starting' || terminal.status === 'closing'
}
