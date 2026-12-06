import { spawn } from 'node:child_process'
import { InterruptedRun } from './errors'

export interface AccountCommandOptions {
  cwd: string
  env: NodeJS.ProcessEnv
  signal: AbortSignal
  output?(value: string): void
}

export async function accountCommand(
  executable: string,
  args: string[],
  { cwd, env, signal, output }: AccountCommandOptions,
): Promise<{ code: number; stdout: string }> {
  if (signal.aborted) throw new InterruptedRun()
  const child = spawn(executable, args, {
    cwd,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  let stdout = ''
  let bytes = 0
  let failure: Error | undefined
  const abort = () => child.kill()
  signal.addEventListener('abort', abort, { once: true })
  const accept = (value: Buffer, standard: boolean) => {
    bytes += value.length
    if (bytes > 128 * 1024) {
      failure = new Error('The native account command exceeded its output limit.')
      child.kill()
      return
    }
    const text = value.toString('utf8')
    if (standard) stdout += text
    try {
      output?.(text)
    } catch (error) {
      failure =
        error instanceof Error ? error : new Error('Unable to display native sign-in progress.')
      child.kill()
    }
  }
  child.stdout.on('data', (value: Buffer) => accept(value, true))
  child.stderr.on('data', (value: Buffer) => accept(value, false))
  child.on('error', (error) => {
    failure = error
  })
  try {
    const code = await new Promise<number | null>((ready) => child.once('close', ready))
    if (failure) throw failure
    if (signal.aborted) throw new InterruptedRun()
    if (code === null) throw new Error('The native account command ended unexpectedly.')
    return { code, stdout }
  } finally {
    signal.removeEventListener('abort', abort)
  }
}
