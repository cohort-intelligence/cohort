import { z } from 'zod'
import { BUILTIN_TOOL } from '../../../shared/host-tool-names'
import { defineAgentTool } from '../../agents/runtime/define-tool'
import type { ManagedTool } from '../interfaces'
import type { SessionFileStore } from '../storage/session-files'

export const SESSION_FILE_TOOL_IDS = {
  list: `builtin/${BUILTIN_TOOL.sessionFileList}`,
  read: `builtin/${BUILTIN_TOOL.sessionFileRead}`,
  write: `builtin/${BUILTIN_TOOL.sessionFileWrite}`,
  delete: `builtin/${BUILTIN_TOOL.sessionFileDelete}`,
} as const

export const SESSION_FILE_MUTATING_TOOL_IDS = new Set<string>([
  SESSION_FILE_TOOL_IDS.write,
  SESSION_FILE_TOOL_IDS.delete,
])

const listParameters = z.object({
  path: z
    .string()
    .optional()
    .describe('Optional relative subdirectory inside this session scratch folder.'),
})

const pathParameters = z.object({
  path: z.string().min(1).describe('Relative file path inside this session scratch folder.'),
})

const writeParameters = z.object({
  path: z
    .string()
    .min(1)
    .describe(
      'Relative file path inside this session scratch folder (e.g. "script.py" or "notes/plan.md").',
    ),
  content: z.string().describe('UTF-8 text content to write.'),
})

export function sessionFileTools(store: SessionFileStore): ManagedTool[] {
  return [
    {
      ...defineAgentTool(BUILTIN_TOOL.sessionFileList, {
        description:
          'List files and directories stored in this conversation’s isolated session scratch directory.',
        parameters: listParameters,
        handler: async () => {
          throw new Error('Session file tools require managed tool context.')
        },
      }),
      id: SESSION_FILE_TOOL_IDS.list,
      provider: 'Session files',
      defaultPermission: 'auto',
      execute: async (args, context) => {
        const input = listParameters.parse(args ?? {})
        return store.list(context.sessionId, input.path ?? '')
      },
    },
    {
      ...defineAgentTool(BUILTIN_TOOL.sessionFileRead, {
        description:
          'Read a UTF-8 text file from this conversation’s isolated session scratch directory.',
        parameters: pathParameters,
        handler: async () => {
          throw new Error('Session file tools require managed tool context.')
        },
      }),
      id: SESSION_FILE_TOOL_IDS.read,
      provider: 'Session files',
      defaultPermission: 'auto',
      execute: async (args, context) => {
        const input = pathParameters.parse(args)
        return store.read(context.sessionId, input.path)
      },
    },
    {
      ...defineAgentTool(BUILTIN_TOOL.sessionFileWrite, {
        description:
          'Write or overwrite a UTF-8 text file (such as a temporary script, plan, or analysis artifact) in this conversation’s isolated session scratch directory without modifying the project repository. Returns the written absolute path so authorized shell commands can execute or reference it.',
        parameters: writeParameters,
        handler: async () => {
          throw new Error('Session file tools require managed tool context.')
        },
      }),
      id: SESSION_FILE_TOOL_IDS.write,
      provider: 'Session files',
      defaultPermission: 'auto',
      execute: async (args, context) => {
        const input = writeParameters.parse(args)
        return store.write(context.sessionId, input.path, input.content)
      },
    },
    {
      ...defineAgentTool(BUILTIN_TOOL.sessionFileDelete, {
        description:
          'Delete a file or directory from this conversation’s isolated session scratch directory.',
        parameters: pathParameters,
        handler: async () => {
          throw new Error('Session file tools require managed tool context.')
        },
      }),
      id: SESSION_FILE_TOOL_IDS.delete,
      provider: 'Session files',
      defaultPermission: 'auto',
      execute: async (args, context) => {
        const input = pathParameters.parse(args)
        return store.delete(context.sessionId, input.path)
      },
    },
  ]
}
