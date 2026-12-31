import { BUILTIN_TOOL, HOST_TOOL } from '../../shared/host-tool-names'

export type ToolActivityIcon =
  | 'file'
  | 'folder'
  | 'edit'
  | 'search'
  | 'git'
  | 'terminal'
  | 'web'
  | 'skill'
  | 'tool'
  | 'mcp'

type Preview = Record<string, unknown>
type Target = (args: Preview, projectPath: string) => string | undefined

interface ToolRule {
  icon: ToolActivityIcon
  action: string
  fallback?: string
  batch?: string
  target?: Target
}

function isObject(value: unknown): value is Preview {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function parseToolPreview(raw: string | undefined): Preview | undefined {
  if (!raw) return undefined
  try {
    const parsed: unknown = JSON.parse(raw)
    return isObject(parsed) ? parsed : undefined
  } catch (error) {
    // Historical previews may be missing, non-JSON, or truncated.
    if (!(error instanceof SyntaxError)) throw error
    return undefined
  }
}

function displayText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  return value.replace(/[\s\u202a-\u202e\u2066-\u2069]+/g, ' ').trim() || undefined
}

function shortText(value: unknown): string | undefined {
  const text = displayText(value)
  if (!text) return undefined
  return text.length > 100 ? `${text.slice(0, 97).trimEnd()}...` : text
}

function pathLabel(value: unknown, projectPath: string): string | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const path = value.replaceAll('\\', '/')
  const root = projectPath.replaceAll('\\', '/').replace(/\/+$/, '')
  const windows = /^[a-z]:|^\/\//i.test(path)
  const underRoot = (windows ? path.toLowerCase() : path).startsWith(
    `${windows ? root.toLowerCase() : root}/`,
  )
  if (root && underRoot) return shortText(path.slice(root.length + 1))
  if (/^(?:\/|[a-z]:)/i.test(path)) return shortText(path.split('/').filter(Boolean).at(-1))
  return shortText(path)
}

const filePath: Target = (args, root) => pathLabel(args.path, root)
const repository: Target = (args, root) => pathLabel(args.repo_path, root)
const readFile: ToolRule = {
  icon: 'file',
  action: 'Read file',
  batch: 'Read files',
  target: filePath,
}
const listDirectory: ToolRule = {
  icon: 'folder',
  action: 'List directory',
  batch: 'Listed directories',
  target: filePath,
}

function numberedTarget(prefix: string, value: unknown): string | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? `${prefix}${value}`
    : undefined
}

function githubRepo({ owner, repo }: Preview): string | undefined {
  const part = /^[a-z0-9_.-]+$/i
  return typeof owner === 'string' &&
    part.test(owner) &&
    typeof repo === 'string' &&
    part.test(repo)
    ? shortText(`${owner}/${repo}`)
    : undefined
}

function urlLabel(value: unknown): string | undefined {
  if (typeof value !== 'string' || !URL.canParse(value)) return undefined
  const url = new URL(value)
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return undefined
  return shortText(`${url.host}${url.pathname === '/' ? '' : url.pathname}`)
}

type RequiredToolId =
  | `app/${(typeof HOST_TOOL)[keyof typeof HOST_TOOL]}`
  | `builtin/${(typeof BUILTIN_TOOL)[keyof typeof BUILTIN_TOOL]}`

const nativeRules: Readonly<Record<string, ToolRule>> = {
  view: readFile,
  read_file: readFile,
  grep: { icon: 'search', action: 'Search file contents' },
  glob: { icon: 'search', action: 'Find files' },
  ask_user: { icon: 'tool', action: 'Ask user' },
  report_intent: { icon: 'tool', action: 'Report progress' },
  task_complete: { icon: 'tool', action: 'Complete task' },
  edit: { icon: 'edit', action: 'Edit file', target: filePath },
  create: { icon: 'edit', action: 'Create file', target: filePath },
  apply_patch: { icon: 'edit', action: 'Apply patch' },
  str_replace_editor: { icon: 'edit', action: 'Edit file', target: filePath },
  write_file: { icon: 'edit', action: 'Write file', target: filePath },
}

const rules: Readonly<Record<string, ToolRule> & Record<RequiredToolId, ToolRule>> = {
  ...nativeRules,
  'filesystem/read_file': readFile,
  'filesystem/read_text_file': readFile,
  filesystem__read_text_file: readFile,
  'filesystem/read_media_file': {
    ...readFile,
    action: 'Read media',
    fallback: readFile.action,
    batch: 'Read media',
  },
  'filesystem/read_multiple_files': {
    icon: 'file',
    action: 'Read files',
    target: ({ paths }) =>
      Array.isArray(paths) && paths.length ? `${paths.length} requested` : undefined,
  },
  'filesystem/list_directory': listDirectory,
  'filesystem/list_directory_with_sizes': listDirectory,
  'filesystem/directory_tree': { ...listDirectory, action: 'View directory tree' },
  'filesystem/search_files': {
    icon: 'search',
    action: 'Find files',
    batch: 'Searched files',
    target: (args, root) => {
      const pattern = shortText(args.pattern)
      const directory = filePath(args, root)
      return pattern && directory ? shortText(`${pattern} in ${directory}`) : (pattern ?? directory)
    },
  },
  'filesystem/get_file_info': {
    icon: 'file',
    action: 'Inspect file',
    batch: 'Inspected file info',
    target: filePath,
  },
  'filesystem/list_allowed_directories': {
    icon: 'folder',
    action: 'View accessible directories',
    batch: 'Checked accessible directories',
  },
  'filesystem/write_file': { icon: 'edit', action: 'Write file', target: filePath },
  'filesystem/edit_file': { icon: 'edit', action: 'Edit file', target: filePath },
  'filesystem/create_directory': { icon: 'folder', action: 'Create directory', target: filePath },
  'filesystem/move_file': {
    icon: 'edit',
    action: 'Move file',
    target: ({ source, destination }, root) => {
      const from = pathLabel(source, root)
      const to = pathLabel(destination, root)
      return from && to ? shortText(`${from} \u2192 ${to}`) : from
    },
  },
  'git/git_status': {
    icon: 'git',
    action: 'Check Git status',
    batch: 'Checked Git status',
    target: repository,
  },
  'git/git_diff': {
    icon: 'git',
    action: 'View Git diff',
    batch: 'Viewed diffs',
    target: repository,
  },
  'git/git_diff_staged': {
    icon: 'git',
    action: 'View staged diff',
    batch: 'Viewed diffs',
    target: repository,
  },
  'git/git_diff_unstaged': {
    icon: 'git',
    action: 'View unstaged diff',
    batch: 'Viewed diffs',
    target: repository,
  },
  'git/git_log': {
    icon: 'git',
    action: 'View Git history',
    batch: 'Viewed Git history',
    target: repository,
  },
  'git/git_show': {
    icon: 'git',
    action: 'View Git revision',
    batch: 'Viewed revisions',
    target: ({ revision }) => shortText(revision),
  },
  'git/git_branch': {
    icon: 'git',
    action: 'List Git branches',
    batch: 'Listed branches',
    target: repository,
  },
  'fetch/fetch': {
    icon: 'web',
    action: 'Fetch page',
    batch: 'Fetched pages',
    target: ({ url }) => urlLabel(url),
  },
  'github/pull_request_read': {
    icon: 'git',
    action: 'View pull request',
    batch: 'Read pull requests',
    target: (args) => {
      const repo = githubRepo(args)
      const number = numberedTarget('#', args.pullNumber)
      return repo && number ? `${repo}${number}` : repo
    },
  },
  'github/list_pull_requests': {
    icon: 'git',
    action: 'List pull requests',
    batch: 'Listed pull requests',
    target: githubRepo,
  },
  'builtin/shell': {
    icon: 'terminal',
    action: 'Run command',
    target: ({ command, cmd }) => {
      const text = displayText(command) ?? displayText(cmd)
      if (
        !text ||
        /(?:password|passwd|token|secret|api[-_]?key|authorization|cookie)\b|:\/\/[^/\s]+@/i.test(
          text,
        )
      )
        return undefined
      const prefix = Array.from(text).slice(0, 32).join('')
      return prefix === text ? text : `${prefix.trimEnd()}…`
    },
  },
  'app/project_diff': {
    icon: 'git',
    action: 'View project diff',
    batch: 'Viewed diffs',
    target: filePath,
  },
  'app/run_project_check': {
    icon: 'terminal',
    action: 'Run project check',
    target: ({ name }) => shortText(name),
  },
  'app/list_agent_capabilities': {
    icon: 'tool',
    action: 'View Agent capabilities',
    batch: 'Inspected Agent capabilities',
  },
  'app/name_discussion': {
    icon: 'edit',
    action: 'Name discussion',
    target: ({ title }) => shortText(title),
  },
  'app/create_agent': { icon: 'edit', action: 'Create Agent' },
  'app/propose_agent_template': { icon: 'edit', action: 'Review Agent template' },
  'app/add_agent_from_library': { icon: 'edit', action: 'Add Agent from library' },
  'app/update_agent': { icon: 'edit', action: 'Update Agent' },
  'app/remove_agent': { icon: 'edit', action: 'Remove Agent' },
  'app/propose_plugin_setup': { icon: 'tool', action: 'Propose plugin setup' },
  'app/call_agent': { icon: 'tool', action: 'Call Agent' },
  'app/team_meeting': { icon: 'tool', action: 'Hold team meeting' },
  'app/ask_peer': { icon: 'tool', action: 'Ask teammate' },
  'app/escalate_to_coordinator': { icon: 'tool', action: 'Escalate to Coordinator' },
  'builtin/session_file_list': {
    ...listDirectory,
    action: 'List session files',
    batch: 'Listed session files',
  },
  'builtin/session_file_read': {
    ...readFile,
    action: 'Read session file',
    fallback: readFile.action,
    batch: 'Read session files',
  },
  'builtin/session_file_write': { icon: 'edit', action: 'Write session file', target: filePath },
  'builtin/session_file_delete': { icon: 'edit', action: 'Delete session file', target: filePath },
  'builtin/read_skill': {
    icon: 'skill',
    action: 'Read Skill',
    batch: 'Read Skill resources',
    target: ({ skillId, path }) => (path === 'SKILL.md' ? shortText(skillId) : shortText(path)),
  },
  'builtin/read_tool_result': {
    icon: 'tool',
    action: 'Read saved output',
    batch: 'Read saved output',
    target: ({ page }) => numberedTarget('Page ', page),
  },
}

const aliases = new Map([
  ['filesystem_edit_file', 'filesystem/edit_file'],
  ['filesystem__edit_file', 'filesystem/edit_file'],
  ['builtin__shell', 'builtin/shell'],
  ['builtin_shell', 'builtin/shell'],
  ['command', 'builtin/shell'],
  ['command/shell', 'builtin/shell'],
  ['powershell', 'builtin/shell'],
  ['bash', 'builtin/shell'],
  ['Bash', 'builtin/shell'],
])

for (const name of Object.values(HOST_TOOL)) aliases.set(name, `app/${name}`)
for (const name of Object.values(BUILTIN_TOOL)) aliases.set(name, `builtin/${name}`)

function canonicalTool(label: string): string {
  const name = label.replace(/^(?:custom:|builtin:|cohort_|mcp__cohort__)/, '')
  return aliases.get(name) ?? name
}

function knownTool(canonical: string): ToolRule | undefined {
  return Object.hasOwn(rules, canonical) ? rules[canonical] : undefined
}

export function toolReadBatch(label: string): string | undefined {
  return knownTool(canonicalTool(label))?.batch
}

export function isNonMcpTool(label: string): boolean {
  const id = canonicalTool(label)
  return (
    Object.hasOwn(nativeRules, id) ||
    ((id.startsWith('app/') || id.startsWith('builtin/')) && !!knownTool(id))
  )
}

export function describeToolCall(
  label: string,
  preview: string | undefined,
  projectPath: string,
  provider?: string,
): { icon: ToolActivityIcon; action: string; target?: string } {
  const canonical = canonicalTool(label)
  const rule = knownTool(canonical)
  if (!rule) {
    const mcpName = /^plugin_[a-f0-9]{16}\/(.+)$/.exec(label)?.[1]
    return mcpName
      ? { icon: 'mcp', action: shortText(provider) ?? 'MCP', target: shortText(mcpName) }
      : { icon: 'tool', action: shortText(label) ?? 'Tool operation' }
  }
  const args = rule.target ? parseToolPreview(preview) : undefined
  const target = args ? rule.target?.(args, projectPath) : undefined
  if (canonical === 'builtin/shell') {
    return { icon: rule.icon, action: displayText(args?.description) ?? rule.action, target }
  }
  const action =
    canonical === 'filesystem/edit_file' && args?.dryRun === true
      ? 'Preview edit'
      : label === 'github/pull_request_read' && args?.method === 'get_files'
        ? 'View PR files'
        : ((target ? rule.action : rule.fallback) ?? rule.action)
  return { icon: rule.icon, action, target }
}
