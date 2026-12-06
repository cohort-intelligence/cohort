import { expect, type Page } from '@playwright/test'

async function openProjectNavigation(page: Page) {
  const recents = page.getByRole('region', { name: 'Recent workspaces', exact: true })
  const clickProject = async () => {
    const collapsed = page.locator('.sidebar.collapsed')
    if (await collapsed.isVisible())
      await collapsed.getByRole('button', { name: 'Project', exact: true }).click()
    else await page.getByRole('button', { name: 'Project', exact: true }).click()
  }
  if (!(await recents.isVisible())) {
    await clickProject()
    await expect
      .poll(async () => {
        if (await recents.isVisible()) return 'recents'
        const current = await page
          .getByRole('button', { name: 'Project', exact: true })
          .getAttribute('aria-current')
        return current === 'page' ? 'project' : 'pending'
      })
      .not.toBe('pending')
    if (!(await recents.isVisible())) await clickProject()
  }
  await expect(recents).toBeVisible()
  return recents
}

export async function selectRecentProject(page: Page, projectId: string): Promise<void> {
  const snapshot = await page.evaluate(() => window.cohort.bootstrap())
  const entry = snapshot.recentWorkspaces?.find((item) => item.projectId === projectId)
  if (!entry) throw new Error(`No recent workspace is available for project ${projectId}.`)
  const picker = await openProjectNavigation(page)
  await picker
    .getByRole('button', {
      name: `Open ${entry.name}${entry.worktree ? ' worktree' : ''}`,
      exact: true,
    })
    .click()
  await expect
    .poll(() => page.evaluate(async () => (await window.cohort.bootstrap()).activeProjectId))
    .toBe(projectId)
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const state = await window.cohort.bootstrap()
        const project = state.projects.find((item) => item.id === state.activeProjectId)
        return project?.workspace?.path ?? project?.path
      }),
    )
    .toBe(entry.path)
  await expect(picker).toBeHidden()
}

export async function openFolderPicker(page: Page): Promise<void> {
  const picker = await openProjectNavigation(page)
  await picker.getByRole('button', { name: 'Open folder...', exact: true }).click()
}
