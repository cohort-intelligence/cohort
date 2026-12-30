import { spawn } from 'node:child_process'
import { z } from 'zod'
import { InterruptedRun } from '../../agents/runtime/errors'
import { defineAgentTool } from '../../agents/runtime/define-tool'
import { errorMessage } from '../../../shared/contracts'
import { BUILTIN_TOOL } from '../../../shared/host-tool-names'
import { ToolFailure, redactToolText } from '../errors'
import type { ManagedTool, ToolExecutionContext, ToolResult } from '../interfaces'
import { toolEnvironment } from '../mcp/credentials'
import { ToolTextRedactor } from '../redaction'
import { terminateProcessTree } from '../../process-tree'

const parameters = z.object({
  description: z
    .string()
    .optional()
    .describe(
      'Briefly explain the purpose of this command in the user’s language for the chat timeline. Do not include secrets.',
    ),
  command: z
    .string()
    .min(1)
    .describe('Shell command to execute, including arguments and pipelines.'),
  cwd: z
    .string()
    .min(1)
    .optional()
    .describe('Starting directory. Other directories remain accessible.'),
  timeoutMs: z.number().int().min(100).max(600_000).default(120_000),
})

async function runShell(
  input: z.infer<typeof parameters>,
  context: ToolExecutionContext,
): Promise<ToolResult> {
  if (context.signal.aborted) throw new InterruptedRun()
  const sessionDir = context.ensureScratchDirectory
    ? await context.ensureScratchDirectory()
    : undefined
  if (context.signal.aborted) throw new InterruptedRun()
  const env = toolEnvironment()
  if (sessionDir) env.COHORT_SESSION_DIR = sessionDir
  const child = spawn(input.command, {
    cwd: input.cwd ?? context.directory,
    env,
    shell: true,
    detached: process.platform !== 'win32',
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let outputError: unknown
  let reason: string | undefined
  let termination: Promise<void> | undefined
  let writes = Promise.resolve()
  const stop = (detail: string) => {
    if (termination) return
    reason = detail
    termination = terminateProcessTree(child)
    // The close handler joins termination before releasing this invocation.
    void termination.catch(() => {})
  }
  const append = (text: string) => {
    if (!text || outputError) return
    writes = writes
      .then(() => context.output.append(redactToolText(text)))
      .catch((error: unknown) => {
        outputError ??= error
        stop(errorMessage(error))
      })
  }
  const redactors: { redactor: ToolTextRedactor; label: string }[] = []
  for (const [stream, label] of [
    [child.stdout, 'stdout'],
    [child.stderr, 'stderr'],
  ] as const) {
    const redactor = new ToolTextRedactor()
    redactors.push({ redactor, label })
    stream.setEncoding('utf8')
    stream.on('data', (chunk: string) => {
      stream.pause()
      const text = redactor.append(chunk)
      if (text) append(`[${label}]\n${text}`)
      void writes.finally(() => stream.resume())
    })
  }
  const aborted = () => stop('Stopped by the user.')
  context.signal.addEventListener('abort', aborted, { once: true })
  if (context.signal.aborted) aborted()
  const timer = setTimeout(() => stop('Command exceeded its time limit.'), input.timeoutMs)
  let spawnError: Error | undefined
  child.on('error', (error) => {
    spawnError = error
  })
  try {
    const exitCode = await new Promise<number | null>((resolve) =>
      child.on('close', (code) => resolve(code)),
    )
    for (const { redactor, label } of redactors) {
      const text = redactor.append('', true)
      if (text) append(`[${label}]\n${text}`)
    }
    await writes
    if (termination) await termination
    if (context.signal.aborted) throw new InterruptedRun()
    if (spawnError) throw spawnError
    if (!outputError) {
      try {
        await context.output.append(
          `\nExit code: ${exitCode ?? 'unavailable'}${reason ? `\n${reason}` : ''}`,
        )
      } catch (error) {
        outputError = error
      }
    }
    const diagnostic = outputError ? errorMessage(outputError) : reason
    const status = diagnostic || exitCode !== 0 ? 'error' : 'success'
    const result = await context.output.finish(status)
    return {
      ...result,
      structuredContent: { exitCode, ...(diagnostic ? { message: diagnostic } : {}) },
    }
  } finally {
    clearTimeout(timer)
    context.signal.removeEventListener('abort', aborted)
  }
}

export function shellTool(): ManagedTool {
  const definition = defineAgentTool(BUILTIN_TOOL.shell, {
    description:
      'Execute a shell command. cwd sets the starting directory, not an access boundary. COHORT_SESSION_DIR points to this conversation’s isolated session scratch directory. Output may be paged; use read_tool_result to read later pages. This is not an OS sandbox.',
    parameters,
    handler: () => {
      throw new ToolFailure('Shell must run through ToolRuntime.', 'TOOL_CONTEXT_REQUIRED')
    },
  })
  return {
    ...definition,
    id: `builtin/${BUILTIN_TOOL.shell}`,
    provider: 'Shell',
    defaultPermission: 'ask_once',
    execute: (args, context) => runShell(parameters.parse(args), context),
  }
}
