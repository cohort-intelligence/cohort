import { expect, test, type ElectronApplication } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { PersistentState } from '../../src/shared/contracts'
import { WorkspaceStore } from '../../src/main/workspace/store'
import { launchDesktop } from '../support/desktop'
import { projectFixture } from '../support/renderer'

test('revoked terminal output does not prevent quitting and retained histories survive restart', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'cohort-shutdown-'))
  const data = join(directory, 'app-data')
  const source = join(directory, 'project')
  let application: ElectronApplication | undefined
  try {
    await mkdir(data)
    await mkdir(source)
    await writeFile(join(source, 'example.txt'), 'Disposable shutdown fixture.\n')
    const project = { ...projectFixture(), path: source }
    const state: PersistentState = {
      version: 2,
      activeProjectId: project.id,
      projects: [project],
      discussions: [
        {
          id: 'retained-thread',
          projectId: project.id,
          memberId: 'coordinator',
          title: 'Thread opened before shutdown',
          titleSource: 'user',
          archived: false,
          createdAt: 1,
          updatedAt: 1,
          contextFiles: [],
          status: 'idle',
          error: null,
          messages: [
            {
              id: 'retained-answer',
              role: 'assistant',
              memberId: 'coordinator',
              recipientId: 'coordinator',
              content: 'This saved conversation must not be deleted.',
              createdAt: 1,
              status: 'complete',
            },
          ],
        },
      ],
      executions: [],
      checks: [],
      knowledge: [],
      activities: [],
    }
    await new WorkspaceStore(data).save(state)
    const env: Record<string, string> = { COHORT_DATA_DIR: data }
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && key !== 'COHORT_DATA_DIR') env[key] = value
    }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.COHORT_PROJECT_DIR
    for (let attempt = 0; attempt < 2; attempt++) {
      application = await launchDesktop({ args: [resolve('out/main/index.js')], env })
      const page = await application.firstWindow()
      await expect(page.locator('.conversation')).toContainText(
        'This saved conversation must not be deleted.',
      )
      if (attempt === 0) {
        await application.evaluate(() => {
          process.stdout.emit('error', Object.assign(new Error('write EIO'), { code: 'EIO' }))
          process.stderr.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
        })
        await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible()
        const diagnostic = await readFile(join(data, 'diagnostics.log'), 'utf8')
        expect(diagnostic).toContain('write EIO')
        expect(diagnostic).toContain('write EPIPE')
      }
      const child = application.process()
      if (attempt === 0) {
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
        const closed = application.waitForEvent('close')
        await application.evaluate(({ app }) => {
          setImmediate(() => app.quit())
        })
        await closed
      } else await application.close()
      application = undefined
      await expect.poll(() => child.exitCode).toBe(0)
      const saved = await new WorkspaceStore(data).load()
      expect(saved.discussions).toEqual(state.discussions)
    }
  } finally {
    if (application) await application.close()
    await rm(directory, { recursive: true, force: true })
  }
})
