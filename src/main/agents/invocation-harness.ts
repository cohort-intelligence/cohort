import { PLUGIN_TYPE } from '../../shared/team-values'
import { decidePermission } from '../approvals/permissions'
import { createAgentRequest } from './configuration/request'
import type { Harness, HarnessTools, RunCallbacks, RunContext } from './interfaces/invocation'
import type { AgentRuntime } from './runtime/interfaces/runtime'
import type { NativeModelProviderKind } from '../../shared/model-provider'

export class InvocationHarness implements Harness {
  constructor(private readonly runtime: AgentRuntime) {}

  connect() {
    return this.runtime.connect()
  }

  resetAccount(provider: NativeModelProviderKind): Promise<void> {
    if (!this.runtime.resetAccount)
      throw new Error('This Harness cannot reset cached native account credentials.')
    return this.runtime.resetAccount(provider)
  }

  async run(
    context: RunContext,
    prompt: string,
    tools: HarnessTools,
    callbacks: RunCallbacks,
  ): Promise<void> {
    const request = createAgentRequest(context, prompt, tools)
    await this.runtime.invoke(request, {
      signal: callbacks.signal,
      onEvent: callbacks.event,
      onBufferedOutput: callbacks.bufferedOutput,
      ask: callbacks.ask,
      validateContext: callbacks.validateContext,
      releaseApprovals: callbacks.releaseApprovals,
      withWorkspace: callbacks.withWorkspace,
      authorize: (permission) =>
        decidePermission(
          {
            directory: request.directory,
            readOnly: request.access.readOnly,
            scope: request.access.scope,
            customTools: request.access.allowedHostTools,
            mcpServers: request.access.readOnly
              ? []
              : request.plugins
                  .filter((plugin) => plugin.type === PLUGIN_TYPE.mcp)
                  .map((plugin) => plugin.id),
          },
          permission,
          callbacks.ask,
        ),
    })
  }

  abort(key: string): Promise<void> {
    return this.runtime.abort(key)
  }

  stop(): Promise<void> {
    return this.runtime.stop()
  }
}
