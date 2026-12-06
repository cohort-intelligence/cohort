import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, parse } from 'node:path'
import type { BuiltinProvider } from '../../../shared/tool-settings'
import type { McpProvider } from './contracts'
import { githubToken, toolEnvironment } from './credentials'

const require = createRequire(import.meta.url)
const FILESYSTEM_READS = new Set([
  'read_file',
  'read_text_file',
  'read_media_file',
  'read_multiple_files',
  'list_directory',
  'list_directory_with_sizes',
  'directory_tree',
  'search_files',
  'get_file_info',
  'list_allowed_directories',
])
const GIT_READS = new Set([
  'git_status',
  'git_diff_unstaged',
  'git_diff_staged',
  'git_diff',
  'git_log',
  'git_show',
  'git_branch',
])

function filesystemRoots(directory: string): string[] {
  if (process.platform !== 'win32') return ['/']
  return [
    ...new Set([
      parse(directory).root,
      ...Array.from({ length: 26 }, (_, index) => `${String.fromCharCode(65 + index)}:\\`).filter(
        existsSync,
      ),
    ]),
  ].filter(Boolean)
}

export async function builtinMcp(
  id: Exclude<BuiltinProvider, 'shell'>,
  directory: string,
  signal: AbortSignal,
): Promise<McpProvider> {
  if (id === 'github')
    return {
      id,
      label: 'GitHub',
      connection: {
        type: 'http',
        url: 'https://api.githubcopilot.com/mcp/',
        headers: {
          Authorization: `Bearer ${await githubToken(signal)}`,
          'X-MCP-Readonly': 'true',
          'X-MCP-Toolsets': 'repos,issues,pull_requests,actions',
        },
      },
      permission: () => 'auto',
    }
  const environment = toolEnvironment(false)
  if (id === 'filesystem')
    return {
      id,
      label: 'Filesystem',
      connection: {
        type: 'stdio',
        command: process.execPath,
        args: [
          join(
            dirname(require.resolve('@modelcontextprotocol/server-filesystem/package.json')),
            'dist',
            'index.js',
          ),
          ...filesystemRoots(directory),
        ],
        environment: { ...environment, ELECTRON_RUN_AS_NODE: '1' },
        directory,
      },
      permission: (name) => (FILESYSTEM_READS.has(name) ? 'auto' : 'ask'),
    }
  return {
    id,
    label: id === 'git' ? 'Git' : 'Fetch',
    connection: {
      type: 'stdio',
      command: 'uvx',
      args: ['--from', `mcp-server-${id}==2026.10.19`, `mcp-server-${id}`],
      environment,
      directory,
    },
    permission: (name) => (id === 'fetch' || GIT_READS.has(name) ? 'auto' : 'ask'),
  }
}
