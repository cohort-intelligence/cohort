import { randomUUID } from 'node:crypto'
import type { CopilotSession } from '@github/copilot-sdk'
import type { AgentEvent } from '../../runtime/interfaces/events'
import type { AgentRequest, AgentRunOptions } from '../../runtime/interfaces/runtime'

export interface CopilotRun {
  request: AgentRequest
  options: AgentRunOptions
  controller: AbortController
  denied: Set<string>
  emit(event: AgentEvent): void
}

export interface CopilotSessionHolder {
  session?: CopilotSession
  fingerprint: string
  byok?: boolean
  run?: CopilotRun
}

export function deny(
  run: CopilotRun,
  label: string,
  detail: string,
  id: string = randomUUID(),
): void {
  run.denied.add(id)
  run.emit({ type: 'activity', id, label, detail, status: 'denied' })
}
