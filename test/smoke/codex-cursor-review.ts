// Opt-in Electron smoke test. See docs/evaluation.md for invocation and account scope.
import { app } from 'electron'
import { execFile } from 'node:child_process'
import { appendFileSync, mkdirSync } from 'node:fs'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { createAgentHarness, createModelAccounts } from '../../src/main/agents/runtime-factory'
import { ToolServices } from '../../src/main/tools/services'
import { WorkspaceController } from '../../src/main/workspace/workspace-controller'
import { defaultTeam } from '../../src/shared/team'
import { prepareWorkspace } from '../eval/workspace'
import { gitArguments, gitEnvironment } from '../../src/main/projects/git-safety'

const [profileArg, reportArg, mode, codexModel, cursorModel, geminiModel] = process.argv.slice(2)
const trio = mode === 'trio' || mode === 'trio-catalogue'
if (
  !profileArg ||
  !reportArg ||
  (!trio && !['catalogue', 'codex', 'cursor'].includes(mode ?? ''))
) {
  throw new Error(
    'Expected profile, report directory and catalogue, trio-catalogue, codex, cursor or trio.',
  )
}
const profile = resolve(profileArg)
const report = resolve(reportArg)
mkdirSync(report, { recursive: true, mode: 0o700 })
const record = (event: unknown) => {
  const line = JSON.stringify(event) + '\n'
  appendFileSync(join(report, mode + '.jsonl'), line, { mode: 0o600 })
  process.stdout.write(line)
}
app.setPath('userData', profile)
app.disableHardwareAcceleration()
if (!app.requestSingleInstanceLock()) {
  record({ error: 'Profile in use. Quit the manual test window from the tray.' })
  app.exit(2)
} else {
  void app
    .whenReady()
    .then(main)
    .then((code) => app.exit(code))
    .catch((error) => {
      record({ error: error instanceof Error ? error.message : 'Unexpected failure' })
      app.exit(1)
    })
}

async function main() {
  const accounts = createModelAccounts(profile, () => {})
  try {
    const providers = trio
      ? (['gemini', 'codex', 'cursor'] as const)
      : (['codex', 'cursor'] as const)
    for (const provider of providers) {
      await accounts.check(provider)
      const status = accounts.snapshot().find((entry) => entry.provider === provider)!
      record({
        provider,
        connected: status.authenticated,
        models: status.models.map((m) => m.id),
        error: status.error ?? status.modelsError,
      })
    }
    if (mode === 'catalogue' || mode === 'trio-catalogue') return 0
    if (
      (mode !== 'codex' && mode !== 'cursor' && mode !== 'trio') ||
      !codexModel ||
      !cursorModel ||
      (trio && !geminiModel)
    )
      throw new Error('Specify the models to run.')
    const models = {
      codex: codexModel,
      cursor: cursorModel,
      gemini: trio ? geminiModel : undefined,
    }
    for (const provider of providers) {
      const account = accounts.snapshot().find((c) => c.provider === provider)!
      if (!account.authenticated || !account.models.some((m) => m.id === models[provider]))
        throw new Error('Unavailable model for ' + provider)
    }
    return await review(mode === 'trio' ? 'codex' : mode, models)
  } finally {
    await accounts.stop()
  }
}

const execute = promisify(execFile)
const codePath = 'src/paginate.js'
const read = 'filesystem/read_text_file'
const write = 'filesystem/write_file'

async function review(
  supervisor: 'codex' | 'cursor',
  models: { codex: string; cursor: string; gemini?: string },
) {
  const author = supervisor === 'codex' ? 'cursor' : 'codex'
  const directory = resolve('test/eval/tasks/bug-pagination')
  const { project, data, root } = await prepareWorkspace({
    directory,
    id: 'bug-pagination',
    kind: 'bugfix',
    title: 'Pagination',
    prompt: 'Reach the partial page.',
  })
  const output = join(report, mode + '-' + Date.now())
  await mkdir(output, { mode: 0o700 })
  const file = join(project, codePath)
  const before = await readFile(file, 'utf8')
  await writeFile(join(output, 'before.js'), before)
  const testPath = join(project, 'test', 'paginate.test.js')
  await writeFile(
    testPath,
    `\ntest('page 3 is reachable', () => {
    assert.equal(paginate([...items,11],2,5).hasNext, true)
  })\n`,
    { flag: 'a' },
  )
  async function verify(verified: boolean) {
    const files = [testPath]
    if (verified) {
      const check = join(project, '.eval-verify', 'paginate.test.js')
      await cp(join(directory, 'verify', 'paginate.test.js'), check)
      files.push(check)
    }
    // Electron's process.execPath starts the desktop app. Run the tests with the project Node binary.
    const result = await execute('node', ['--test', ...files], {
      cwd: project,
      timeout: 30000,
      windowsHide: true,
    }).then(
      ({ stdout }) => ({ passed: true, log: stdout }),
      (error: unknown) => {
        if (
          !(error instanceof Error) ||
          !('stdout' in error) ||
          typeof error.stdout !== 'string' ||
          !error.stdout
        )
          throw error
        return { passed: false, log: error.stdout }
      },
    )
    await writeFile(join(output, verified ? 'verification.txt' : 'baseline.txt'), result.log)
    return result.passed
  }
  if (
    (await verify(false)) ||
    !(await readFile(join(output, 'baseline.txt'), 'utf8')).includes('page 3 is reachable')
  )
    throw new Error('Unmodified fixture should fail the regression.')
  const team = defaultTeam()
  team.defaults = { provider: { type: supervisor }, model: models[supervisor], plugins: [] }
  team.tools = { builtins: ['filesystem'], permissions: { [write]: 'ask' } }
  const leader = team.members[0]!
  leader.prompt =
    'You supervise a small bug fix. Delegate the actual edit with call_agent to memberId implementer, readOnly false. Wait for it. Independently read the updated source through filesystem__read_text_file and run run_project_check with name test. Do not write files or create agents. Report specific evidence and your verdict.'
  leader.tools = {
    disabled: [
      write,
      'filesystem/edit_file',
      'app/create_agent',
      'app/add_agent_from_library',
      'app/propose_agent_template',
      'app/update_agent',
      'app/remove_agent',
      'app/team_meeting',
    ],
  }
  team.members.push({
    id: 'implementer',
    name: 'Implementer',
    settingsMode: 'explicit',
    provider: { type: author },
    model: models[author],
    plugins: [],
    tools: { disabled: ['filesystem/edit_file'] },
    prompt:
      'Fix the defect in src/paginate.js. Use filesystem__read_text_file, then filesystem__write_file with the whole file. Only change the Math rounding function on the totalPages line. Report the change. The coordinator will test it.',
  })
  if (models.gemini) {
    leader.prompt +=
      ' After implementation, delegate an independent read-only review to memberId reviewer with call_agent, readOnly true. Wait for their conclusion before your own verification. Do not run the two delegations in parallel.'
    team.members.push({
      id: 'reviewer',
      name: 'Reviewer',
      settingsMode: 'explicit',
      provider: { type: 'gemini' },
      model: models.gemini,
      plugins: [],
      tools: { disabled: [write, 'filesystem/edit_file'] },
      prompt:
        'Independently review the implementation. Use call_mcp_tool with ServerName "cohort", ToolName "filesystem__read_text_file" and Arguments {"path":"<absolute path>"} for the updated source and then for the public tests. Never use the native read_file tool. Check partial, exact, and empty pages. End with a text verdict in Chinese citing code and one edge case. No edits or commands.',
    })
  }
  const events: { tool: string; status: string }[] = []
  function readsFile(file: string, args?: string): boolean {
    if (!args) return false
    try {
      return resolve(project, z.object({ path: z.string() }).parse(JSON.parse(args)).path) === file
    } catch {
      return false
    }
  }
  const tools = new ToolServices(data, {
    hooks: {
      async before(tool, args) {
        const id = tool.id
        record({ start: id })
        if (id === read || id === write) {
          const { path, content } = z
            .object({ path: z.string(), content: z.string().optional() })
            .parse(args)
          const target = resolve(project, path)
          if (target !== file && !(id === read && target === testPath))
            throw new Error(
              'Only src/paginate.js and test/paginate.test.js are readable. Only src/paginate.js may be changed.',
            )
          if (id === write) {
            // Never execute arbitrary model-generated code in the unattended check.
            const normalize = (s: string) => s.replaceAll('\r\n', '\n').trim()
            if (
              !content ||
              !['floor', 'round', 'ceil', 'trunc'].some(
                (fn) =>
                  normalize(content) === normalize(before.replace('Math.floor', 'Math.' + fn)),
              )
            )
              throw new Error(
                'Preserve formatting. Only replace the Math rounding function on the totalPages line.',
              )
          }
          return
        }
        if (
          id === 'app/call_agent' &&
          (z
            .object({ memberId: z.literal('implementer'), readOnly: z.literal(false).optional() })
            .safeParse(args).success ||
            (trio &&
              z
                .object({ memberId: z.literal('reviewer'), readOnly: z.literal(true) })
                .safeParse(args).success))
        )
          return
        if (
          id === 'app/run_project_check' &&
          z.object({ name: z.literal('test') }).safeParse(args).success
        )
          return
        if (
          [
            'app/project_diff',
            'app/list_agent_capabilities',
            'app/name_discussion',
            'builtin/read_tool_result',
          ].includes(id)
        )
          return
        throw new Error('This tool is outside the scope of this evaluation.')
      },
      async after(tool, result) {
        const event = { tool: tool.id, status: result.status }
        events.push(event)
        record(event)
      },
    },
  })
  const harness = createAgentHarness(profile, tools)
  const controller = new WorkspaceController(data, harness)
  record({ supervisor, author, models, root, output })
  try {
    await controller.initialize()
    const projectId = (await controller.openProject(project)).activeProjectId!
    await controller.command({ type: 'save-team', projectId, team })
    const snap = await controller.command({
      type: 'create-discussion',
      projectId,
      title: 'Review pagination',
    })
    const discussionId = snap.discussions.find((d) => d.projectId === projectId)!.id
    const reviewStep = trio
      ? `Wait for the implementer to finish. Then call_agent once with memberId "reviewer" and readOnly true. Pass the exact paths ${file} and ${testPath} and require the reviewer to use filesystem__read_text_file to read both and report an independent verdict. Wait for the reply. Include both agents' findings in the final answer.`
      : ''
    const content = `Fix the pagination defect in ${file}. With 11 records and page size 5, page 2 must have a next page. Keep the behavior for exact multiples, empty lists and invalid inputs. First call_agent with memberId "implementer", readOnly false. Give the implementer the full path and ask them to change only the Math rounding function, using filesystem__write_file. Do not implement it yourself. ${reviewStep} After delegation, independently read back the changed source, call run_project_check with name "test", and report the test result and your review verdict in Chinese. Use only the provided cohort tools. No shell.`
    await controller.command({ type: 'send', discussionId, content })
    const deadline = Date.now() + 300000
    while (true) {
      const state = controller.snapshot()
      if (
        !controller.hasActiveWork() &&
        state.discussions.find((d) => d.id === discussionId)?.status === 'idle'
      )
        break
      if (Date.now() > deadline) {
        await controller.command({ type: 'stop-discussion', discussionId })
        throw new Error('Five minute review deadline reached.')
      }
      for (const approval of state.approvals.filter((a) => a.discussionId === discussionId)) {
        const approved =
          (approval.tool?.toolId === write && approval.memberId === 'implementer') ||
          (approval.memberId === 'coordinator' && approval.title === 'Run project check: test')
        record({ approval: approval.title, by: approval.memberId, approved })
        await controller.command({ type: 'respond', approvalId: approval.id, approved, answer: '' })
      }
      await delay(250)
    }
    const state = controller.snapshot()
    const discussion = state.discussions.find((d) => d.id === discussionId)!
    const runs = state.executions.filter((r) => r.discussionId === discussionId)
    const activities = state.activities
      .filter((a) => a.discussionId === discussionId)
      .map(({ toolArguments, memberId, label, status, sequence, createdAt, completedAt }) => ({
        memberId,
        label,
        status,
        sequence,
        createdAt,
        completedAt,
        ...(label === read
          ? {
              sourceRead: readsFile(file, toolArguments),
              testRead: readsFile(testPath, toolArguments),
            }
          : {}),
      }))
    const checks = state.checks.filter((c) => c.discussionId === discussionId)
    const messages = discussion.messages
      .filter((m) => m.role === 'assistant' && m.kind !== 'reasoning')
      .map(({ memberId, content }) => ({ memberId, content }))
    const updated = await readFile(file, 'utf8')
    await writeFile(join(output, 'after.js'), updated)
    const diff = (
      await execute(
        'git',
        [
          ...(await gitArguments(project)),
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--',
          codePath,
        ],
        { cwd: project, env: gitEnvironment(), windowsHide: true },
      )
    ).stdout
    await writeFile(join(output, 'change.diff'), diff)
    const verified = await verify(true)
    const parent = runs.find((r) => r.memberId === 'coordinator' && r.provider?.type === supervisor)
    const child = runs.find(
      (r) =>
        r.memberId === 'implementer' && r.provider?.type === author && r.parentRunId === parent?.id,
    )
    const written = [...activities]
      .reverse()
      .find((a) => a.label === write && a.memberId === 'implementer' && a.status === 'complete')
    const reviewer = runs.find(
      (r) =>
        r.memberId === 'reviewer' &&
        r.provider?.type === 'gemini' &&
        r.readOnly &&
        r.parentRunId === parent?.id,
    )
    const independentReview = trio
      ? !!reviewer &&
        !!child &&
        reviewer.startedAt >= (child.completedAt ?? Infinity) &&
        activities.some(
          (a) =>
            a.memberId === 'reviewer' &&
            a.label === read &&
            a.sourceRead &&
            a.status === 'complete' &&
            a.createdAt >= (written?.completedAt ?? Infinity),
        ) &&
        activities.some(
          (a) =>
            a.memberId === 'reviewer' &&
            a.label === read &&
            a.testRead &&
            a.status === 'complete' &&
            a.createdAt >= (written?.completedAt ?? Infinity),
        ) &&
        messages.some((m) => m.memberId === 'reviewer' && m.content.trim())
      : undefined
    const reviewed = activities.some(
      (a) =>
        a.memberId === 'coordinator' &&
        a.label === read &&
        a.sourceRead &&
        a.status === 'complete' &&
        a.createdAt >= (written?.completedAt ?? Infinity),
    )
    const tested = checks.some(
      (c) =>
        c.memberId === 'coordinator' &&
        c.status === 'passed' &&
        c.completedAt !== null &&
        c.completedAt >= (written?.completedAt ?? Infinity),
    )
    const passed =
      !discussion.error &&
      !!parent &&
      !!child &&
      !!written &&
      (!trio || (independentReview === true && runs.length === 3)) &&
      reviewed &&
      tested &&
      verified &&
      runs.every((r) => r.status === 'complete') &&
      updated !== before &&
      messages.some((m) => m.memberId === 'coordinator' && m.content.trim())
    const result = {
      supervisor,
      author,
      models,
      passed,
      verified,
      reviewed,
      independentReview,
      tested,
      error: discussion.error,
      runs,
      activities,
      checks,
      messages,
      events,
    }
    await writeFile(join(output, 'report.json'), JSON.stringify(result, null, 2), { mode: 0o600 })
    record({
      passed,
      verified,
      reviewed,
      independentReview,
      tested,
      error: discussion.error,
      runs: runs.map((r) => [r.memberId, r.provider?.type, r.status, r.error]),
    })
    return passed ? 0 : 1
  } finally {
    try {
      await controller.shutdown()
    } finally {
      await tools.stop()
    }
  }
}
