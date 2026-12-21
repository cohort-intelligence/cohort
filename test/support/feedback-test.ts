import { test as base, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { WorkspaceSnapshot } from '../../src/shared/contracts'
import { launchDesktop } from './desktop'
import { feedbackWindow } from './feedback'
import { modelAccountEnvironment } from './model-account-environment'

interface Fixtures {
  application: ElectronApplication
  directory: string
  electronArgs: string[]
  electronEnv: Record<string, string>
  openFeedback(snapshot: WorkspaceSnapshot): Promise<Page>
}

export const test = base.extend<Fixtures>({
  electronArgs: [[], { option: true }],
  electronEnv: [{}, { option: true }],
  directory: async ({}, use) => {
    const directory = await mkdtemp(join(tmpdir(), 'cohort-feedback-'))
    try {
      await use(directory)
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  },
  application: async ({ directory, electronArgs, electronEnv }, use) => {
    const home = join(directory, 'home')
    await mkdir(home)
    const env = { ...modelAccountEnvironment(home), ...electronEnv }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.COHORT_PROJECT_DIR
    env.COHORT_DATA_DIR = join(directory, 'data')
    const application = await launchDesktop({
      args: [...electronArgs, resolve('out/main/index.js')],
      env,
    })
    try {
      await application.firstWindow()
      await use(application)
    } finally {
      await application.close()
    }
  },
  openFeedback: async ({ application, directory }, use) => {
    const windows: Page[] = []
    try {
      await use(async (snapshot) => {
        const page = await feedbackWindow(application, directory, snapshot)
        windows.push(page)
        return page
      })
    } finally {
      await Promise.all(windows.map((page) => page.close()))
    }
  },
})
