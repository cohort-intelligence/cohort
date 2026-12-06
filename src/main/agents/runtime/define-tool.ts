import { z } from 'zod'
import type { AgentTool, AgentToolInvocation } from './interfaces/tools'

export function defineAgentTool(
  name: string,
  definition: {
    description: string
    parameters: z.ZodType
    handler(args: unknown, invocation: AgentToolInvocation): unknown | Promise<unknown>
  },
): AgentTool {
  return {
    name,
    description: definition.description,
    parameters: z.toJSONSchema(definition.parameters),
    handler: definition.handler,
  }
}
