import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { isToolResult, type ToolRunContext, type ToolResult } from '../../src/main/tools/interfaces'
import { ToolServices } from '../../src/main/tools/services'
import { createAgentRuntime } from '../../src/main/agents/runtime-factory'
import { CopilotAccount } from '../../src/main/agents/adapters/copilot/account'
import { gitArguments, gitEnvironment } from '../../src/main/projects/git-safety'
import { StoragePaths, toolSessionId } from '../../src/main/storage/paths'

const execute = promisify(execFile)
const root = await mkdtemp(join(tmpdir(), 'cohort-tools-smoke-'))
const source = join(root, 'workspace')
const directory = process.argv.includes('--worktree') ? join(root, 'worktree') : source
const github = process.argv.includes('--github') || process.argv.includes('--agent')
const services = new ToolServices(join(root, 'data'))
const signal = AbortSignal.timeout(240_000)
let runtime: ReturnType<typeof createAgentRuntime> | undefined
try {
  await mkdir(source)
  await writeFile(join(source, 'fixture.txt'), 'Harmless MCP fixture.\n')
  const git = async (...args: string[]) =>
    execute('git', [...(await gitArguments(source)), ...args], {
      cwd: source,
      env: gitEnvironment(),
    })
  await git('init', '--quiet')
  if (directory !== source) {
    await git('add', 'fixture.txt')
    await git(
      '-c',
      'user.name=Cohort Smoke',
      '-c',
      'user.email=smoke@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--quiet',
      '-m',
      'Create harmless smoke fixture\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>',
    )
    await git('worktree', 'add', '--quiet', '-b', 'smoke-worktree', directory)
  }
  const prepared = await services.prepare(
    {
      builtins: ['filesystem', 'git', 'fetch', 'shell', ...(github ? (['github'] as const) : [])],
      permissions: {},
    },
    [],
    directory,
    signal,
  )
  if (prepared.warnings.length)
    throw new Error(prepared.warnings.map((warning) => warning.message).join('\n'))
  const context: ToolRunContext = {
    sessionId: toolSessionId('smoke-project', 'smoke'),
    directory,
    signal,
    permissions: {},
    ask: async () => ({
      approved: true,
      answer: 'Approve this predefined harmless fixture action.',
    }),
    activity: () => {},
  }
  async function call(id: string, args: unknown): Promise<ToolResult> {
    const tool = prepared.tools.find((entry) => entry.id === id)
    if (!tool)
      throw new Error(
        `Expected tool ${id}; available: ${prepared.tools.map((entry) => entry.id).join(', ')}`,
      )
    const managed = services.runtime.wrap(tool, context)
    if (!managed?.handler) throw new Error(`Tool ${id} is not executable.`)
    const result = await managed.handler(args, {
      toolName: tool.name,
      toolCallId: id,
      sessionId: 'native-smoke',
      arguments: args,
    })
    if (!isToolResult(result)) throw new Error(`${id} did not return a managed tool result.`)
    if (result.status !== 'success') throw new Error(`${id}: ${JSON.stringify(result)}`)
    return result
  }
  const text = (result: ToolResult) =>
    result.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n')
  if (
    !text(await call('filesystem/read_file', { path: join(directory, 'fixture.txt') })).includes(
      'Harmless MCP fixture.',
    )
  )
    throw new Error('Filesystem MCP did not return the fixture.')
  await call('git/git_status', { repo_path: directory })
  const fetched = text(await call('fetch/fetch', { url: 'https://example.com', max_length: 1_000 }))
  if (!fetched.includes('documentation examples'))
    throw new Error(`Fetch MCP did not return the public page: ${fetched.slice(0, 1_000)}`)
  const shell = await call('builtin/shell', {
    command: `"${process.execPath}" -e "process.stdout.write('x'.repeat(30000))"`,
  })
  if (!shell.page || shell.page.totalPages < 2) throw new Error('Large Shell output was not paged.')
  await call('builtin/read_tool_result', { resultId: shell.page.resultId, page: 2 })
  console.log('Filesystem, Git, Fetch, Shell and saved-page reads verified.')
  if (github) {
    const owner = 'modelcontextprotocol'
    const repo = 'servers'
    const listed = await call('github/list_pull_requests', {
      owner,
      repo,
      state: 'all',
      perPage: 1,
    })
    const match = JSON.stringify(listed.structuredContent ?? text(listed)).match(
      /\\?"number\\?"\s*:\s*(\d+)/,
    )
    if (!match) throw new Error('GitHub MCP did not return a public pull request number.')
    const pullNumber = Number(match[1])
    const summary = await call('github/pull_request_read', {
      owner,
      repo,
      pullNumber,
      method: 'get',
    })
    await call('github/pull_request_read', { owner, repo, pullNumber, method: 'get_files' })
    console.log('Official GitHub MCP public PR metadata and changed-file reads verified.')
    if (process.argv.includes('--agent')) {
      let usedGithub = false
      let readSucceeded = false
      let summaryText =
        summary.structuredContent === undefined
          ? text(summary)
          : JSON.stringify(summary.structuredContent)
      if (summary.page && summary.structuredContent === undefined) {
        for (let page = 2; page <= summary.page.totalPages; page++)
          summaryText += text(
            await call('builtin/read_tool_result', { resultId: summary.page.resultId, page }),
          )
      }
      const titleMatch = summaryText.match(/"title"\s*:\s*("(?:\\.|[^"\\])*")/)
      const title: unknown = titleMatch ? JSON.parse(titleMatch[1]!) : undefined
      if (typeof title !== 'string' || !title.trim())
        throw new Error('GitHub PR metadata did not contain its title.')
      const data = join(root, 'agent-data')
      const managedServices = new ToolServices(data, {
        hooks: {
          before: async (tool, args) => {
            if (
              tool.id === 'github/pull_request_read' &&
              typeof args === 'object' &&
              args !== null &&
              'owner' in args &&
              args.owner === owner &&
              'repo' in args &&
              args.repo === repo &&
              'pullNumber' in args &&
              args.pullNumber === pullNumber &&
              'method' in args &&
              args.method === 'get'
            )
              usedGithub = true
          },
          after: async (tool, output) => {
            if (tool.id === 'github/pull_request_read' && output.status === 'success')
              readSucceeded = true
          },
        },
      })
      await new CopilotAccount(new StoragePaths(data).modelAccount('copilot')).login(
        AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      )
      runtime = createAgentRuntime(data, managedServices)
      const connection = await runtime.connect()
      if (connection.status !== 'ready' || !connection.authenticated)
        throw new Error(connection.error ?? 'Copilot authentication required.')
      const result = await runtime.invoke(
        {
          key: 'github-public-smoke',
          agent: { id: 'reviewer', concurrencyKey: 'smoke-reviewer', model: null },
          directory,
          sessionContext: 'synthetic-tools-smoke',
          history: '',
          plugins: [],
          tools: [],
          systemPrompt:
            'Read the public pull request through github__pull_request_read using method get. Return its exact title in one line. Do not read local files or use other tools.',
          prompt: `Read https://github.com/${owner}/${repo}/pull/${pullNumber} and return its title.`,
          access: { readOnly: true, scope: [], allowedHostTools: [] },
          tooling: {
            sessionId: 'github-public-smoke',
            settings: { builtins: ['github'], permissions: {} },
            enabled: true,
          },
        },
        {
          signal,
          ask: async () => ({
            approved: false,
            answer: 'Only automatic read-only GitHub tools are allowed.',
          }),
        },
      )
      if (
        !usedGithub ||
        !readSucceeded ||
        result.content.trim() !== title.trim() ||
        result.warnings.length
      )
        throw new Error(
          'The managed Agent did not read the requested PR successfully and return its exact title.',
        )
      console.log(
        'A real Copilot invocation opened a public PR URL through the managed GitHub MCP tool.',
      )
    }
  }
  await prepared.dispose()
} finally {
  try {
    await runtime?.stop()
  } finally {
    await services.stop()
    await rm(root, { recursive: true, force: true })
  }
}
