import { expect, test, type ElectronApplication } from '@playwright/test'
import { execFile } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { gitArguments, gitEnvironment } from '../../src/main/projects/git-safety'
import { WorkspaceStore } from '../../src/main/workspace/store'
import { BRAND } from '../../src/shared/brand'
import { codexResponse, codexServer } from '../support/codex-server'
import { launchDesktop } from '../support/desktop'
import { openWorkspaceTool } from '../support/workbench'

const execute = promisify(execFile)
const packagedApp = process.env.COHORT_PACKAGED_APP

test('standalone snapshot runs outside its checkout with native runtimes and retains discussions', async () => {
  test.skip(!packagedApp, 'Set COHORT_PACKAGED_APP to a macOS .app or Windows unpacked directory.')
  test.setTimeout(180_000)
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'cohort-packaged-')))
  const windows = process.platform === 'win32'
  const copiedApp = join(directory, windows ? BRAND.displayName : `${BRAND.displayName}.app`)
  const source = join(directory, 'project')
  const data = join(directory, 'app-data')
  let application: ElectronApplication | undefined
  const codexServerFixture = await codexServer(() => [codexResponse('Packaged Codex completed.')])
  try {
    if (windows) {
      await cp(resolve(packagedApp!), copiedApp, {
        recursive: true,
        force: false,
        errorOnExist: true,
      })
    } else {
      await execute('/usr/bin/ditto', [resolve(packagedApp!), copiedApp])
    }
    await mkdir(source)
    await writeFile(join(source, 'feature.ts'), 'export const packagedFeature = true\n')
    await writeFile(
      join(source, 'package.json'),
      JSON.stringify({
        name: 'packaged-smoke-fixture',
        scripts: { check: 'node -e "console.log(\'packaged-check-ok\')"' },
      }),
    )
    await execute('git', [...(await gitArguments(source)), 'init', '--quiet'], {
      cwd: source,
      env: gitEnvironment(),
    })
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) env[key] = value
    }
    for (const key of [
      'ELECTRON_RUN_AS_NODE',
      'NODE_OPTIONS',
      'NODE_PATH',
      'npm_execpath',
      'NVM_BIN',
      'NVM_DIR',
      'COPILOT_CLI_PATH',
    ])
      delete env[key]
    Object.assign(env, {
      COHORT_DATA_DIR: data,
      COHORT_PROJECT_DIR: source,
      ELECTRON_RENDERER_URL: 'http://127.0.0.1:1/must-not-be-used',
    })
    if (!windows) env.PATH = '/usr/bin:/bin:/usr/sbin:/sbin'
    for (let attempt = 0; attempt < 2; attempt++) {
      application = await launchDesktop({
        executablePath: windows
          ? join(copiedApp, `${BRAND.displayName}.exe`)
          : join(copiedApp, 'Contents', 'MacOS', BRAND.displayName),
        cwd: directory,
        env,
      })
      const page = await application.firstWindow()
      const errors: string[] = []
      page.on('pageerror', (error) => errors.push(error.message))
      await expect(
        page.locator('.sidebar').getByRole('button', { name: 'New discussion', exact: true }),
      ).toBeVisible()
      await expect(page).toHaveTitle(BRAND.displayName)
      await expect(
        page.locator('.brand').getByRole('img', { name: BRAND.displayName }),
      ).toBeVisible()
      expect(await page.evaluate(() => location.protocol)).toBe('file:')
      const paths = await application.evaluate(({ app }) => ({
        packaged: app.isPackaged,
        app: app.getAppPath(),
        data: app.getPath('userData'),
        name: app.getName(),
      }))
      expect(paths).toEqual({
        packaged: true,
        app: windows
          ? join(copiedApp, 'resources', 'app')
          : join(copiedApp, 'Contents', 'Resources', 'app'),
        data,
        name: windows ? BRAND.displayName : 'Cohort',
      })
      const state = await page.evaluate(() => window.cohort.bootstrap())
      expect(state.projects.find((project) => project.id === state.activeProjectId)).toMatchObject({
        name: 'project',
        path: source,
      })
      if (attempt === 0) {
        await expect(page.locator('.header-title > .header-folder')).toHaveText('project')
        await page
          .locator('.sidebar')
          .getByRole('button', { name: 'New discussion', exact: true })
          .click()
        await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeFocused()
        await expect(page.getByRole('button', { name: 'Structure', exact: true })).toHaveCount(0)
        await openWorkspaceTool(page, 'Files')
        await expect(page.locator('.workbench-pane [role="alert"]')).toHaveCount(0)
        await expect(page.getByRole('complementary', { name: 'Workspace tools' })).toContainText(
          'feature.ts',
        )
        const native = await application.evaluate(async ({ app }) => {
          const { createRequire } = process.getBuiltinModule('node:module')
          const { dirname, join } = process.getBuiltinModule('node:path')
          const { fileURLToPath } = process.getBuiltinModule('node:url')
          const { mkdir } = process.getBuiltinModule('node:fs/promises')
          const { promisify } = process.getBuiltinModule('node:util')
          const { execFile } = process.getBuiltinModule('node:child_process')
          const require = createRequire(join(app.getAppPath(), 'package.json'))
          const sdkPath = require.resolve('@github/copilot-sdk')
          const {
            CopilotClient,
          }: typeof import('@github/copilot-sdk') = require('@github/copilot-sdk')
          const empty = join(app.getPath('userData'), 'empty-runtime-check')
          await mkdir(empty, { recursive: true })
          const claudePath = join(
            dirname(
              require.resolve(
                `@anthropic-ai/claude-agent-sdk-${process.platform}-${process.arch}/package.json`,
              ),
            ),
            process.platform === 'win32' ? 'claude.exe' : 'claude',
          )
          const codexPath = require.resolve('@openai/codex/bin/codex.js')
          const execute = promisify(execFile)
          const [claude, codexSdk, codex] = await Promise.all([
            execute(claudePath, ['--version'], {
              cwd: empty,
              env: { ...process.env, CLAUDE_CONFIG_DIR: join(empty, 'claude') },
              timeout: 30_000,
              windowsHide: true,
            }),
            execute(
              process.execPath,
              [
                '--input-type=module',
                '--eval',
                [
                  "import { Codex } from '@openai/codex-sdk'",
                  `const thread = new Codex().startThread({ workingDirectory: ${JSON.stringify(empty)}, skipGitRepoCheck: true })`,
                  "if (thread.id !== null) throw new Error('Expected an unstarted Codex thread')",
                  "console.log(import.meta.resolve('@openai/codex-sdk'))",
                ].join(';'),
              ],
              {
                cwd: app.getAppPath(),
                env: {
                  ...process.env,
                  CODEX_HOME: join(empty, 'codex'),
                  ELECTRON_RUN_AS_NODE: '1',
                },
                timeout: 30_000,
                windowsHide: true,
              },
            ),
            execute(process.execPath, [codexPath, '--version'], {
              cwd: empty,
              env: {
                ...process.env,
                CODEX_HOME: join(empty, 'codex'),
                ELECTRON_RUN_AS_NODE: '1',
              },
              timeout: 30_000,
              windowsHide: true,
            }),
          ])
          const client = new CopilotClient({
            mode: 'empty',
            workingDirectory: empty,
            baseDirectory: empty,
            useLoggedInUser: true,
            env: { ...process.env },
            logLevel: 'error',
          })
          try {
            await client.start()
            const authentication = await client.getAuthStatus()
            const npm = await promisify(execFile)(
              process.platform === 'win32' ? (process.env.ComSpec ?? 'cmd.exe') : 'npm',
              process.platform === 'win32'
                ? ['/d', '/s', '/c', 'npm run check --']
                : ['run', 'check', '--'],
              {
                cwd: process.env.COHORT_PROJECT_DIR,
                env: { ...process.env },
                timeout: 30_000,
                windowsHide: true,
              },
            )
            return {
              sdkPath,
              claudePath,
              codexPath,
              codexSdkPath: fileURLToPath(codexSdk.stdout.trim()),
              claudeVersion: claude.stdout,
              codexVersion: codex.stdout,
              authenticated: typeof authentication.isAuthenticated,
              check: npm.stdout,
            }
          } finally {
            const failures = await client.stop()
            if (failures.length) await client.forceStop()
          }
        })
        expect(native.sdkPath.startsWith(paths.app + sep + 'node_modules' + sep)).toBe(true)
        for (const path of [native.claudePath, native.codexPath, native.codexSdkPath])
          expect(path.startsWith(paths.app + sep + 'node_modules' + sep)).toBe(true)
        expect(native.claudeVersion).toContain('(Claude Code)')
        expect(native.codexVersion).toContain('codex-cli')
        expect(native.authenticated).toBe('boolean')
        expect(native.check).toContain('packaged-check-ok')
        await page.getByRole('button', { name: 'Close Files tab', exact: true }).click()
        await openWorkspaceTool(page, 'Terminal')
        const terminal = page.locator('.terminal-host:visible')
        const emulator = terminal.locator('.terminal-emulator')
        await expect(terminal).toHaveAttribute('data-terminal-status', 'running')
        await expect(emulator.locator('.xterm-rows')).not.toHaveText(/^\s*$/)
        const input = terminal.locator('.xterm-helper-textarea')
        await input.focus()
        await input.pressSequentially(
          windows
            ? 'Write-Output ("COHORT_" + "PACKAGED_TERMINAL_READY")'
            : "printf 'COHORT_%s\\n' PACKAGED_TERMINAL_READY",
        )
        await input.press('Enter')
        await expect(emulator).toContainText('COHORT_PACKAGED_TERMINAL_READY')
        await page.getByRole('button', { name: 'Close Terminal tab', exact: true }).click()
        await page.getByRole('button', { name: 'Stop and close', exact: true }).click()
        await expect(page.getByRole('tab', { name: 'Terminal', exact: true })).toHaveCount(0)
        const snapshot = await page.evaluate(() => window.cohort.bootstrap())
        const project = snapshot.projects[0]!
        const { profile } = await page.evaluate(
          (baseUrl) =>
            window.cohort.saveProvider({
              name: 'Packaged Codex fixture',
              provider: { type: 'openai', baseUrl, wireApi: 'responses' },
              environment: [],
            }),
          codexServerFixture.url,
        )
        await page.evaluate(
          ({ projectId, team }) => window.cohort.command({ type: 'save-team', projectId, team }),
          {
            projectId: project.id,
            team: {
              ...project.team,
              defaults: {
                ...project.team.defaults,
                provider: { type: 'profile', id: profile.id },
                model: 'gpt-5.3-codex',
              },
              tools: { builtins: [], permissions: {} },
            } satisfies typeof project.team,
          },
        )
        await page.evaluate(
          (discussionId) =>
            window.cohort.command({ type: 'rename-discussion', discussionId, title: 'tab' }),
          snapshot.discussions[0]!.id,
        )
        await page
          .getByRole('textbox', { name: 'Message', exact: true })
          .fill('Verify the packaged Codex runtime.')
        await page.getByRole('button', { name: 'Send message', exact: true }).click()
        await expect(page.getByText('Packaged Codex completed.', { exact: true })).toBeVisible()
        await expect
          .poll(() => page.evaluate(() => window.cohort.bootstrap()))
          .toMatchObject({ agentRuns: [], discussions: [{ status: 'idle', error: null }] })
        expect(codexServerFixture.requests).toHaveLength(1)
        expect(codexServerFixture.requests[0]!.model).toBe('gpt-5.3-codex')
        expect(codexServerFixture.requests[0]!.tools.length).toBeGreaterThan(0)
        expect(
          codexServerFixture.requests[0]!.tools.every((tool) => tool.name?.startsWith('cohort_')),
        ).toBe(true)
        await application.evaluate(() => {
          process.stdout.emit('error', Object.assign(new Error('write EIO'), { code: 'EIO' }))
          process.stderr.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
        })
        const diagnostic = await readFile(join(data, 'diagnostics.log'), 'utf8')
        expect(diagnostic).toContain('write EIO')
        expect(diagnostic).toContain('write EPIPE')
      } else {
        await expect(page.locator('.header-title > strong')).toHaveText('tab')
        await expect(page.locator('.discussion-row')).toContainText('tab')
        await expect(page.getByText('Packaged Codex completed.', { exact: true })).toBeVisible()
      }
      expect(errors).toEqual([])
      const child = application.process()
      await application.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]!.close()
      })
      expect(child.exitCode).toBeNull()
      expect(
        await application.evaluate(({ BrowserWindow }) => ({
          visible: BrowserWindow.getAllWindows()[0]!.isVisible(),
          destroyed: BrowserWindow.getAllWindows()[0]!.isDestroyed(),
        })),
      ).toEqual({ visible: false, destroyed: false })
      await application.close()
      application = undefined
      await expect.poll(() => child.exitCode).toBe(0)
    }
    const saved = await new WorkspaceStore(data).load()
    expect(saved.discussions).toHaveLength(1)
    expect(saved.discussions[0]!.title).toBe('tab')
    expect(saved.discussions[0]!.messages).toContainEqual(
      expect.objectContaining({ role: 'assistant', content: 'Packaged Codex completed.' }),
    )
  } finally {
    if (application) await application.close()
    await codexServerFixture.close()
    await rm(directory, { recursive: true, force: true })
  }
})
