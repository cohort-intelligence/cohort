import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Writable } from 'node:stream'
import { errorMessage } from '../shared/contracts'
import { hasErrorCode } from './projects/project-files'

export function writeDiagnostic(directory: string, message: string, error?: unknown): void {
  mkdirSync(directory, { recursive: true })
  const detail =
    error === undefined
      ? ''
      : `\n${error instanceof Error ? (error.stack ?? error.message) : errorMessage(error)}`
  appendFileSync(
    join(directory, 'diagnostics.log'),
    `${new Date().toISOString()} ${message}${detail}\n`,
    {
      mode: 0o600,
    },
  )
}

export function protectOutput(stream: Writable, directory: string): () => void {
  const handleError = (error: Error): void => {
    if (!hasErrorCode(error, 'EIO') && !hasErrorCode(error, 'EPIPE')) throw error
    writeDiagnostic(directory, 'Terminal output is unavailable; retaining file diagnostics.', error)
  }
  stream.on('error', handleError)
  return () => {
    stream.off('error', handleError)
  }
}
