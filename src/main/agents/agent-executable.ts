import { Executable, type ExecutionHooks } from '../execution/executable'
import type { AgentResult } from './runtime/interfaces/events'
import type { AgentRequest, AgentRunOptions, AgentRuntime } from './runtime/interfaces/runtime'
import type { NativeModelProviderKind } from '../../shared/model-provider'

export class AgentExecutable
  extends Executable<AgentRequest, AgentResult, AgentRunOptions>
  implements AgentRuntime
{
  readonly kind: string

  constructor(
    private readonly runtime: AgentRuntime,
    hooks: ExecutionHooks<AgentRequest, AgentResult, AgentRunOptions> = {},
  ) {
    super(hooks)
    this.kind = runtime.kind
  }

  connect() {
    return this.runtime.connect()
  }

  resetAccount(provider: NativeModelProviderKind): Promise<void> {
    if (!this.runtime.resetAccount)
      throw new Error('This Agent runtime cannot reset cached native account credentials.')
    return this.runtime.resetAccount(provider)
  }

  invoke(request: AgentRequest, options: AgentRunOptions = {}): Promise<AgentResult> {
    return this.execute(request, options)
  }

  protected executeCore(request: AgentRequest, options: AgentRunOptions): Promise<AgentResult> {
    return this.runtime.invoke(request, options)
  }

  abort(key: string): Promise<void> {
    return this.runtime.abort(key)
  }

  stop(): Promise<void> {
    return this.runtime.stop()
  }
}
