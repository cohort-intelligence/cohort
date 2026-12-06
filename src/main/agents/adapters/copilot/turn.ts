import type { CopilotSession, SessionEvent } from '@github/copilot-sdk'
import { bindRedactionSecrets } from '../../../tools/redaction'
import { InterruptedRun } from '../../runtime/errors'
import type { AgentImage } from '../../runtime/interfaces/runtime'
import { copilotEvent } from './events'
import type { CopilotRun, CopilotSessionHolder } from './state'

export async function sendCopilotTurn(
  holder: CopilotSessionHolder,
  session: CopilotSession,
  run: CopilotRun,
  prompt: string,
  attachments: AgentImage[],
): Promise<void> {
  let unsubscribe: (() => void) | undefined
  let interrupted: (() => void) | undefined
  try {
    const completed = new Promise<void>((resolve, reject) => {
      interrupted = () => reject(new InterruptedRun())
      run.controller.signal.addEventListener('abort', interrupted, { once: true })
      unsubscribe = session.on(
        bindRedactionSecrets((event: SessionEvent) => {
          if (holder.run !== run || run.controller.signal.aborted) return
          if ('agentId' in event && event.agentId) return
          run.emit(copilotEvent(event, run))
          if (event.type === 'session.error') reject(new Error(event.data.message))
          else if (event.type === 'session.idle' && event.data.mode !== 'autopilot') resolve()
        }),
      )
    })
    await Promise.all([
      session.send({ prompt, ...(attachments.length ? { attachments } : {}) }),
      completed,
    ])
    if (run.controller.signal.aborted) throw new InterruptedRun()
  } finally {
    if (interrupted) run.controller.signal.removeEventListener('abort', interrupted)
    unsubscribe?.()
  }
}
