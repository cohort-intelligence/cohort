import { expect, test } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import { gitArguments, gitEnvironment } from '../../src/main/projects/git-safety'
import type { WorkbenchContext } from '../../src/shared/workbench'
import {
  application,
  directory,
  execute,
  git,
  launch,
  page,
  setupWorkspaceSuite,
} from '../support/workspace-fixture'
import { addWorkspaceTool, openWorkbenchFile, openWorkspaceTool } from '../support/workbench'
import { setAppearance } from '../support/settings'

setupWorkspaceSuite()
let worktree: string
let nodeCommand: string

const quoted = (value: string): string => `'${value.replaceAll("'", "''")}'`
const processIds = z.object({
  foreground: z.number().int().positive(),
  child: z.number().int().positive(),
})

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ESRCH') return false
    throw error
  }
}

async function commitHeadRefresh(message: string): Promise<void> {
  await execute(
    'git',
    [
      ...(await gitArguments(worktree)),
      '-c',
      'user.name=Cohort Test',
      '-c',
      'user.email=test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--allow-empty',
      '--quiet',
      '-m',
      `${message}\n\nCo-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`,
    ],
    { cwd: worktree, env: gitEnvironment() },
  )
}

async function currentWorkbenchContext(): Promise<WorkbenchContext> {
  return page.evaluate(async () => {
    const snapshot = await window.cohort.bootstrap()
    return window.cohort.workbenchContext(snapshot.activeProjectId!)
  })
}

async function refreshSource(previous: WorkbenchContext): Promise<WorkbenchContext> {
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  let current = previous
  await expect
    .poll(async () => {
      current = await currentWorkbenchContext()
      return current.scope.sourceId
    })
    .not.toBe(previous.scope.sourceId)
  expect(current.scope.directoryKey).toBe(previous.scope.directoryKey)
  return current
}

async function waitForPrompt(cwd = worktree): Promise<void> {
  await expect
    .poll(async () =>
      (await page.locator('.terminal-host:visible .xterm-rows').textContent())
        ?.trimEnd()
        .endsWith(`${cwd}>`),
    )
    .toBe(true)
}

async function enter(command: string, cwd = worktree): Promise<void> {
  await waitForPrompt(cwd)
  await page.locator('.terminal-host:visible .xterm').click({ position: { x: 8, y: 8 } })
  const input = page.locator('.terminal-host:visible .xterm-helper-textarea')
  await expect(input).toBeFocused()
  await input.pressSequentially(command)
  await expect(input).toBeFocused()
  await page.keyboard.press('Enter')
}

async function start(): Promise<number> {
  const existing = await page.getByRole('tab', { name: 'Terminal', exact: true }).count()
  await openWorkspaceTool(page, 'Terminal')
  const host = page.locator('.terminal-host:visible')
  const state = await host.getAttribute('data-terminal-status')
  if (existing && state === 'prepared')
    await host.getByRole('button', { name: 'Start terminal', exact: true }).click()
  if (state === 'exited' || state === 'failed') {
    await host.getByRole('button', { name: 'Restart terminal', exact: true }).click()
  }
  await expect(host).toHaveAttribute('data-terminal-status', 'running')
  const pid = Number(await host.getAttribute('data-terminal-pid'))
  expect(pid).toBeGreaterThan(0)
  expect(alive(pid)).toBe(true)
  await expect(host.locator('.terminal-emulator')).toContainText('PS ', { timeout: 20_000 })
  await expect(page.getByRole('dialog', { name: 'Restart Terminal?', exact: true })).toHaveCount(0)
  return pid
}

async function children(name: string) {
  const path = join(directory, name + '.json')
  await enter(`& ${nodeCommand} ${quoted(join(worktree, 'terminal-children.cjs'))} ${quoted(path)}`)
  await expect(page.locator('.terminal-emulator:visible')).toContainText('COHORT_CHILDREN_READY')
  return processIds.parse(JSON.parse(await readFile(path, 'utf8')))
}

test.beforeAll(async () => {
  worktree = join(directory, 'terminal worktree 文件')
  await git('worktree', 'add', '--quiet', '-b', 'terminal-native', worktree)
  const snapshot = await page.evaluate(() => window.cohort.bootstrap())
  await page.evaluate(
    ({ projectId, path }) =>
      window.cohort.command({
        type: 'select-workspace',
        projectId,
        path,
      }),
    { projectId: snapshot.activeProjectId!, path: worktree },
  )
  nodeCommand = quoted(process.execPath)
  await writeFile(
    join(worktree, 'terminal-interactive.cjs'),
    `
process.stdin.setRawMode(true);
process.stdin.setEncoding('utf8');
let count = 0;
process.stdout.write('\\x1b[2J\\x1b[HCOHORT_INTERACTIVE=0\\r\\n');
process.stdin.on('data', data => {
  if (data.includes('\\x03')) { process.stdout.write('\\r\\nCOHORT_INTERACTIVE_STOPPED\\r\\n'); process.exit(0); }
  if (data.includes('j')) process.stdout.write('\\x1b[1A\\r\\x1b[2KCOHORT_INTERACTIVE=' + ++count + '\\r\\n');
  if (data.includes('\\u6587')) process.stdout.write('COHORT_UNICODE=\\u6587\\u4ef6 \\ud83d\\ude42\\r\\n');
});
`,
  )
  await writeFile(
    join(worktree, 'terminal-bulk.cjs'),
    `
process.stdin.setRawMode(true);
process.stdin.on('data', data => {
  if (data.includes(3)) { process.stdout.write('\\r\\nCOHORT_BULK_STOPPED\\r\\n'); process.exit(0); }
});
const chunk = 'x'.repeat(4095) + '\\n';
let bytes = 0, announced = false;
function pump() {
  for (let index = 0; index < 8; index++) {
    bytes += Buffer.byteLength(chunk);
    const writable = process.stdout.write(chunk);
    if (!announced && bytes >= 8 * 1024 * 1024) {
      announced = true;
      process.stdout.write('\\r\\nCOHORT_EIGHT_MIB\\r\\n');
    }
    if (!writable) { process.stdout.once('drain', () => setTimeout(pump, 1)); return; }
  }
  setTimeout(pump, 1);
}
pump();
`,
  )
  await writeFile(
    join(worktree, 'terminal-children.cjs'),
    `
const child = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
require('node:fs').writeFileSync(process.argv[2], JSON.stringify({ foreground: process.pid, child: child.pid }));
console.log('COHORT_CHILDREN_READY');
setInterval(() => {}, 1000);
`,
  )
})

test.afterEach(async () => {
  if (application.process().exitCode === null && application.process().signalCode === null)
    await application.evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
    })
})

test('real worktree PTY handles interactive Unicode, Ctrl+C, retained state and bounded 8 MiB output', async ({}, testInfo) => {
  test.skip(
    process.platform !== 'win32',
    'PowerShell end-to-end gate; macOS requires its own hardware run.',
  )
  test.setTimeout(180_000)
  await page.evaluate(() => {
    const stats = { bytes: 0, chunkMax: 0, bulk: false }
    let tail = ''
    window.cohort.terminal.subscribe((event) => {
      if (event.type !== 'data') return
      const bytes = new TextEncoder().encode(event.data).byteLength
      stats.bytes += bytes
      stats.chunkMax = Math.max(stats.chunkMax, bytes)
      const combined = tail + event.data
      if (combined.includes('COHORT_EIGHT_MIB')) stats.bulk = true
      tail = combined.slice(-200)
    })
    Reflect.set(window, 'terminalNativeStats', stats)
  })
  const pid = await start()
  const emulator = page.locator('.terminal-emulator:visible')
  await enter('Write-Output ("COHORT_" + "CWD=" + (Get-Location).Path)')
  await expect(emulator).toContainText(`COHORT_CWD=${worktree}`)
  await application.evaluate(({ app }) => app.emit('accessibility-support-changed', {}, true))
  await expect(emulator.locator('.xterm-accessibility')).toHaveCount(1)
  await application.evaluate(({ app }) => app.emit('accessibility-support-changed', {}, false))
  await expect(emulator.locator('.xterm-accessibility')).toHaveCount(0)
  await enter('Set-PSReadLineOption -HistorySaveStyle SaveNothing')
  await enter('Set-Location ..')
  await enter(`Set-Location -LiteralPath ${quoted(worktree)}`, dirname(worktree))
  await enter('Write-Output ("COHORT_" + "HISTORY")')
  await expect(emulator).toContainText('COHORT_HISTORY')
  await waitForPrompt()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  await expect
    .poll(async () => ((await emulator.textContent())?.match(/COHORT_HISTORY/g) ?? []).length)
    .toBe(2)
  await waitForPrompt()
  await page.keyboard.type('Write-Out')
  await page.keyboard.press('Tab')
  await page.keyboard.type(' ("COHORT_" + "COMPLETED")')
  await page.keyboard.press('Enter')
  await expect(emulator).toContainText('COHORT_COMPLETED')
  await enter(`& ${nodeCommand} ${quoted(join(worktree, 'terminal-interactive.cjs'))}`)
  await expect(emulator).toContainText('COHORT_INTERACTIVE=0')
  const input = page.locator('.terminal-host:visible .xterm-helper-textarea')
  await input.press('j')
  await expect(emulator).toContainText('COHORT_INTERACTIVE=1')
  await expect(input).toBeFocused()
  await page.keyboard.insertText('文件 🙂')
  await expect(emulator).toContainText('COHORT_UNICODE=文件 🙂')
  await application.evaluate(({ clipboard }) => {
    clipboard.readText = async () => '文件 🙂'
  })
  await page.keyboard.press('Control+Shift+v')
  await expect(emulator.getByText('COHORT_UNICODE=文件 🙂', { exact: true })).toHaveCount(2)
  await page.keyboard.press('Control+c')
  await expect(emulator).toContainText('COHORT_INTERACTIVE_STOPPED')
  await enter('Write-Output ("COHORT_" + "SLEEPING"); Start-Sleep -Seconds 60')
  await expect(emulator).toContainText('COHORT_SLEEPING')
  const interruptedAt = Date.now()
  await page.keyboard.press('Control+c')
  await expect
    .poll(
      async () =>
        (await emulator.locator('.xterm-rows').textContent())?.trimEnd().endsWith(`${worktree}>`),
      { timeout: 2_000 },
    )
    .toBe(true)
  expect(Date.now() - interruptedAt).toBeLessThanOrEqual(2_000)
  await enter('Write-Output ("COHORT_" + "AFTER_INTERRUPT")')
  await expect(emulator).toContainText('COHORT_AFTER_INTERRUPT')
  await expect(page.locator('.terminal-host:visible')).toHaveAttribute(
    'data-terminal-pid',
    String(pid),
  )
  await openWorkspaceTool(page, 'Files')
  await openWorkbenchFile(page, 'feature.ts')
  await expect(page.locator('.workbench-code')).toHaveAttribute('data-highlighted', 'true')
  expect(await page.locator('.workbench-source code').textContent()).toBe(
    await readFile(join(worktree, 'feature.ts'), 'utf8'),
  )
  await page.getByRole('tab', { name: 'Terminal', exact: true }).click()
  await page.keyboard.press('Control+,')
  await expect(page.locator('.settings-page')).toBeVisible()
  await page.getByRole('button', { name: 'Back to workspace', exact: true }).click()
  await expect(emulator).toContainText('COHORT_AFTER_INTERRUPT')
  await page
    .locator('.sidebar')
    .getByRole('button', { name: 'New discussion', exact: true })
    .click()
  await expect(page.locator('.terminal-host:visible')).toHaveAttribute(
    'data-terminal-pid',
    String(pid),
  )
  const sourceBeforeCommit = await currentWorkbenchContext()
  await commitHeadRefresh('Terminal HEAD refresh')
  await refreshSource(sourceBeforeCommit)
  await expect(page.locator('.terminal-host:visible')).toHaveAttribute(
    'data-terminal-pid',
    String(pid),
  )
  await expect(emulator).toContainText('COHORT_AFTER_INTERRUPT')
  await enter(`& ${nodeCommand} ${quoted(join(worktree, 'terminal-bulk.cjs'))}`)
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, 'terminalNativeStats').bulk), {
      timeout: 60_000,
    })
    .toBe(true)
  const bulkInterruptedAt = Date.now()
  await page.keyboard.press('Control+c')
  await expect(emulator).toContainText('COHORT_BULK_STOPPED', { timeout: 2_000 })
  const bulkInterruptMs = Date.now() - bulkInterruptedAt
  expect(bulkInterruptMs).toBeLessThanOrEqual(2_000)
  await enter('Write-Output ("COHORT_" + "BULK_RECOVERED")')
  await expect(emulator).toContainText('COHORT_BULK_RECOVERED')
  const stats = await page.evaluate(() => Reflect.get(window, 'terminalNativeStats'))
  expect(stats.bytes).toBeGreaterThanOrEqual(8 * 1024 * 1024)
  expect(stats.chunkMax).toBeLessThanOrEqual(64 * 1024)
  await testInfo.attach('terminal-native-flow', {
    body: JSON.stringify({ ...stats, interruptMs: bulkInterruptMs }),
    contentType: 'application/json',
  })
  await enter('Clear-Host; Get-ChildItem -Name; Write-Output ("COHORT_" + "PREVIEW_READY")')
  await expect(emulator).toContainText('COHORT_PREVIEW_READY')
  for (const theme of ['light', 'dark']) {
    await setAppearance(page, theme)
    await expect(emulator).toContainText('COHORT_PREVIEW_READY')
    await expect(emulator.locator('.xterm-viewport')).toHaveCSS(
      'background-color',
      await emulator.evaluate((element) => getComputedStyle(element).backgroundColor),
    )
    await page.screenshot({ path: testInfo.outputPath(`workbench-native-${theme}.png`) })
  }
  await page.getByRole('button', { name: 'Close Terminal tab', exact: true }).click()
  await page.getByRole('button', { name: 'Stop and close', exact: true }).click()
  await expect(page.getByRole('tab', { name: 'Terminal', exact: true })).toHaveCount(0)
  await expect.poll(() => alive(pid)).toBe(false)
  const messagePorts = () =>
    application.evaluate(
      () => process.getActiveResourcesInfo().filter((type) => type === 'MessagePort').length,
    )
  const baselinePorts = await messagePorts()
  for (let iteration = 0; iteration < 3; iteration++) {
    const exitedPid = await start()
    await enter('exit')
    await expect(page.getByRole('tab', { name: 'Terminal', exact: true })).toHaveCount(0)
    await expect(page.getByRole('dialog')).toHaveCount(0)
    await expect.poll(() => alive(exitedPid)).toBe(false)
    await expect.poll(messagePorts).toBeLessThanOrEqual(baselinePorts)
  }
})

test('two real shells share a directory but isolate state and exit their own tabs automatically', async ({}, testInfo) => {
  test.skip(process.platform !== 'win32', 'Windows multi-terminal lifecycle gate.')
  test.setTimeout(120_000)
  const files = page.getByRole('tab', { name: 'Files', exact: true })
  if (await files.count()) {
    await files.click()
    await page.getByRole('button', { name: 'Close Files tab', exact: true }).click()
  }
  await page
    .locator('.sidebar')
    .getByRole('button', { name: 'New discussion', exact: true })
    .click()
  const composer = page.getByRole('textbox', { name: 'Message', exact: true })
  await composer.fill('Retain this draft when the final native shell exits')
  const firstPid = await start()
  await enter('$cohortTab = "first"')
  await addWorkspaceTool(page, 'Terminal')
  const host = page.locator('.terminal-host:visible')
  await expect(
    page.getByRole('tabpanel', { name: 'Terminal 2', exact: true }).locator('.terminal-host'),
  ).toHaveAttribute('data-terminal-status', 'running')
  const secondPid = Number(await host.getAttribute('data-terminal-pid'))
  expect(secondPid).not.toBe(firstPid)
  expect(alive(secondPid)).toBe(true)
  await enter('Write-Output ("COHORT_NATIVE_ISOLATED=" + [string]::IsNullOrEmpty($cohortTab))')
  await expect(host).toContainText('COHORT_NATIVE_ISOLATED=True')
  await page.screenshot({ path: testInfo.outputPath('multiple-native-terminals.png') })
  await enter('exit')
  await expect(page.getByRole('tab', { name: 'Terminal 2', exact: true })).toHaveCount(0)
  await expect(page.getByRole('tab', { name: 'Terminal', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  )
  await expect.poll(() => alive(secondPid)).toBe(false)
  await expect(host).toHaveAttribute('data-terminal-pid', String(firstPid))
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await enter('Write-Output ("COHORT_TAB_ONE=" + $cohortTab)')
  await expect(host).toContainText('COHORT_TAB_ONE=first')
  await enter('exit')
  await expect(page.locator('.workbench-pane')).toBeHidden()
  await expect(page.locator('.terminal-host')).toHaveCount(0)
  await expect.poll(() => alive(firstPid)).toBe(false)
  await expect(composer).toBeFocused()
  await expect(composer).toHaveValue('Retain this draft when the final native shell exits')
})

test('close, tray hide, reload, renderer crash, true Quit and destroy clean up real process trees', async () => {
  test.skip(process.platform !== 'win32', 'Windows process-tree lifecycle gate.')
  test.setTimeout(180_000)
  let pid = await start()
  const owned = await children('close')
  const nativeWindow = await application.browserWindow(page)
  await nativeWindow.evaluate((window) => window.close())
  expect(await nativeWindow.evaluate((window) => window.isVisible())).toBe(false)
  for (const id of [pid, owned.foreground, owned.child]) expect(alive(id)).toBe(true)
  await nativeWindow.evaluate((window) => window.show())
  await page.bringToFront()
  await page.getByRole('button', { name: 'Close Terminal tab', exact: true }).click()
  await page.getByRole('button', { name: 'Keep running', exact: true }).click()
  for (const id of [pid, owned.foreground, owned.child]) expect(alive(id)).toBe(true)
  await page.getByRole('button', { name: 'Close Terminal tab', exact: true }).click()
  await page.getByRole('button', { name: 'Stop and close', exact: true }).click()
  await expect(page.getByRole('tab', { name: 'Terminal', exact: true })).toHaveCount(0)
  await expect.poll(() => [pid, owned.foreground, owned.child].some(alive)).toBe(false)

  pid = await start()
  const reloaded = await children('reload')
  await page.reload()
  await expect.poll(() => [pid, reloaded.foreground, reloaded.child].some(alive)).toBe(false)
  const restored = page.locator('.terminal-host:visible')
  await expect(restored).toHaveAttribute('data-terminal-status', 'running')
  const restartedPid = Number(await restored.getAttribute('data-terminal-pid'))
  expect(restartedPid).toBeGreaterThan(0)
  expect(restartedPid).not.toBe(pid)
  expect(alive(restartedPid)).toBe(true)
  await waitForPrompt()
  await enter('Write-Output ("COHORT_" + "RELOADED_OK")')
  await expect(restored).toContainText('COHORT_RELOADED_OK')

  // A hidden restored terminal stays prepared until selected, refreshes on HEAD updates, then auto-starts.
  await openWorkspaceTool(page, 'Files')
  await page.reload()
  await expect.poll(() => alive(restartedPid)).toBe(false)
  await expect(page.locator('.terminal-host')).toHaveAttribute('data-terminal-status', 'prepared')
  const context = await currentWorkbenchContext()
  await commitHeadRefresh('Prepared Terminal HEAD refresh')
  await page.evaluate((scope) => {
    const state = { sourceId: scope.sourceId }
    const stop = window.cohort.terminal.subscribe((event) => {
      if (
        event.type === 'state' &&
        event.terminal.status === 'prepared' &&
        event.terminal.context.scope.directoryKey === scope.directoryKey
      )
        state.sourceId = event.terminal.context.scope.sourceId
    })
    Reflect.set(window, 'preparedTerminalRefresh', { state, stop })
  }, context.scope)
  try {
    const current = await refreshSource(context)
    await expect
      .poll(() =>
        page.evaluate(() => Reflect.get(window, 'preparedTerminalRefresh').state.sourceId),
      )
      .toBe(current.scope.sourceId)
  } finally {
    await page.evaluate(() => {
      Reflect.get(window, 'preparedTerminalRefresh').stop()
      Reflect.deleteProperty(window, 'preparedTerminalRefresh')
    })
  }
  await expect(page.locator('.terminal-host')).toHaveAttribute('data-terminal-status', 'prepared')
  await page.getByRole('tab', { name: 'Terminal', exact: true }).click()
  await expect(restored).toHaveAttribute('data-terminal-status', 'running')
  pid = Number(await restored.getAttribute('data-terminal-pid'))
  expect(pid).toBeGreaterThan(0)
  expect(alive(pid)).toBe(true)
  await waitForPrompt()
  const crashed = await children('crash')
  await application.evaluate(({ dialog }) => {
    dialog.showErrorBox = (title, body) => {
      Reflect.set(globalThis, 'terminalCrashDialog', { title, body })
    }
  })
  const rendererPid = await nativeWindow.evaluate((window) => window.webContents.getOSProcessId())
  expect(rendererPid).toBeGreaterThan(0)
  await execute(
    join(process.env.SystemRoot!, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', `Stop-Process -Id ${rendererPid} -Force`],
    { windowsHide: true, timeout: 10_000 },
  )
  await expect.poll(() => [pid, crashed.foreground, crashed.child].some(alive)).toBe(false)
  expect(
    (await application.evaluate(() => Reflect.get(globalThis, 'terminalCrashDialog'))).title,
  ).toContain('renderer stopped')
  await application.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 1, checkboxChecked: false })
  })
  const recoveredClose = application.waitForEvent('close', { timeout: 30_000 })
  await application.evaluate(({ app }) => app.quit())
  await recoveredClose
  await launch()
  await expect(page.locator('.terminal-host:visible')).toHaveAttribute(
    'data-terminal-status',
    'running',
  )
  pid = Number(await page.locator('.terminal-host:visible').getAttribute('data-terminal-pid'))
  expect(pid).toBeGreaterThan(0)
  expect(alive(pid)).toBe(true)
  await waitForPrompt()
  const quitting = await children('quit')
  await application.evaluate(({ dialog }) => {
    dialog.showMessageBox = async (...args: unknown[]) => {
      const options = args.length > 1 ? args[1] : args[0]
      if (
        !options ||
        typeof options !== 'object' ||
        !('detail' in options) ||
        typeof options.detail !== 'string'
      )
        throw new Error('Expected a terminal quit confirmation.')
      Reflect.set(globalThis, 'terminalQuitDetail', options.detail)
      return { response: 1, checkboxChecked: false }
    }
  })
  const closed = application.waitForEvent('close', { timeout: 30_000 })
  const quitDetail = await application.evaluate(({ app }) => {
    app.quit()
    return Reflect.get(globalThis, 'terminalQuitDetail')
  })
  expect(quitDetail).toContain('running terminal')
  await closed
  await expect.poll(() => [pid, quitting.foreground, quitting.child].some(alive)).toBe(false)
  await launch()
  await expect(page.locator('.terminal-host:visible')).toHaveAttribute(
    'data-terminal-status',
    'running',
  )
  pid = Number(await page.locator('.terminal-host:visible').getAttribute('data-terminal-pid'))
  expect(pid).toBeGreaterThan(0)
  expect(alive(pid)).toBe(true)
  await waitForPrompt()
  const destroyed = await children('destroy')
  const restartedWindow = await application.browserWindow(page)
  await restartedWindow.evaluate((window) => window.destroy())
  await expect.poll(() => [pid, destroyed.foreground, destroyed.child].some(alive)).toBe(false)
})
