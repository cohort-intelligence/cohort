import { z } from 'zod'
import type { AgentTool } from '../runtime/interfaces/tools'

export const BRIDGE_TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/

export function parseBridgeToolSchema(tool: AgentTool, adapterLabel: string) {
  if (!BRIDGE_TOOL_NAME.test(tool.name))
    throw new Error(`${adapterLabel} cannot bridge invalid tool name "${tool.name}".`)
  const schema = z.fromJSONSchema(
    tool.parameters ?? { type: 'object', properties: {}, additionalProperties: false },
  )
  if (!(schema instanceof z.ZodObject))
    throw new Error(`${adapterLabel} tool "${tool.name}" requires an object JSON Schema.`)
  // Preflight conversion: some SDKs otherwise omit unconvertible schemas with a
  // warning, which would silently lose Cohort tool availability.
  const inputSchema = z.toJSONSchema(schema)
  return { schema, inputSchema }
}

export class InFlightTracker<T> {
  private readonly inFlight = new Set<Promise<T>>()

  get size(): number {
    return this.inFlight.size
  }

  track(task: Promise<T>): Promise<T> {
    this.inFlight.add(task)
    void task.then(
      () => this.inFlight.delete(task),
      () => this.inFlight.delete(task),
    )
    return task
  }

  async drain(): Promise<void> {
    await Promise.allSettled([...this.inFlight])
  }
}
