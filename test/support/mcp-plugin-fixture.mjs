import { appendFile } from 'node:fs/promises'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'

if (process.env.COHORT_MCP_START_LOG)
  await appendFile(process.env.COHORT_MCP_START_LOG, 'started\n')
if (process.env.COHORT_MCP_CWD_LOG)
  await appendFile(process.env.COHORT_MCP_CWD_LOG, `${process.cwd()}\n`)
const server = new Server(
  { name: 'cohort-onboarding-fixture', version: '1' },
  { capabilities: { tools: {} } },
)
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    {
      name: 'lookup',
      description: 'Look up fixture data.',
      inputSchema: { type: 'object', properties: {} },
    },
  ],
}))
server.setRequestHandler(CallToolRequestSchema, async () => {
  if (process.env.COHORT_MCP_CALL_LOG) await appendFile(process.env.COHORT_MCP_CALL_LOG, 'called\n')
  return { content: [{ type: 'text', text: 'Fixture result.' }] }
})
await server.connect(new StdioServerTransport())
process.stdin.on('end', () => process.exit(0))
