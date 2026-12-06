import { expect, test, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { setAppearance } from '../support/settings'
import {
  fixtureWindow,
  interactionState,
  page,
  setupWorkspaceSuite,
} from '../support/workspace-fixture'

setupWorkspaceSuite()

const captureDir = process.env.COHORT_REVIEW_SCREENSHOTS_DIR

async function captureStep(target: Page, filename: string): Promise<void> {
  if (!captureDir) return
  await mkdir(captureDir, { recursive: true })
  await target.screenshot({ path: join(captureDir, filename) })
}

test('composer slash menu supports assigned Skills, /compact card, shortcuts, path pass-through and unknown-command guard', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const activeProject = state.projects.find((item) => item.id === state.activeProjectId)!
  activeProject.team.plugins = [
    {
      id: 'skill-security-audit',
      type: 'skill',
      name: 'Security Audit',
      directory: '/skills/security-audit',
      enabled: true,
    },
    {
      id: 'skill-release-notes',
      type: 'skill',
      name: 'Release Notes',
      directory: '/skills/release-notes',
      enabled: true,
    },
  ]
  activeProject.team.members[0]!.plugins = ['skill-security-audit', 'skill-release-notes']
  const topic = state.discussions[0]!
  topic.title = 'Slash command workflow'
  topic.messages = [
    {
      id: 'seed-user-1',
      role: 'user',
      memberId: null,
      recipientId: topic.memberId,
      inputSource: 'user',
      content: 'Audit the authentication token validation flow in auth.ts.',
      createdAt: 1,
      status: 'complete',
    },
    {
      id: 'seed-assistant-1',
      role: 'assistant',
      memberId: topic.memberId,
      recipientId: topic.memberId,
      content:
        'Checked `auth.ts`: token signature verification is present, but expiration leeway is not enforced for refresh tokens.',
      createdAt: 2,
      status: 'complete',
    },
  ]

  const fixture = await fixtureWindow(state)
  try {
    await setAppearance(fixture, 'light')
    const composer = fixture.getByLabel('Message', { exact: true })
    await expect(composer).toBeVisible()

    // Step 1: Open slash menu in Light theme showing both Commands and assigned Skills.
    await composer.fill('/')
    const listbox = fixture.getByRole('listbox', { name: 'Slash commands' })
    await expect(listbox).toBeVisible()
    await expect(listbox.getByRole('option', { name: /\/compact/i })).toBeVisible()
    await expect(listbox.getByRole('option', { name: /\/review/i })).toBeVisible()
    await expect(listbox.getByRole('option', { name: /\/diff/i })).toBeVisible()
    await expect(listbox.getByRole('option', { name: /\/security-audit/i })).toBeVisible()
    await expect(listbox.getByRole('option', { name: /\/release-notes/i })).toBeVisible()
    await captureStep(fixture, '01-slash-menu-light.png')

    // Step 2: Keyboard navigation + Tab completion + Escape dismiss preserves draft.
    await composer.fill('/sec')
    await expect(listbox.getByRole('option', { name: /\/security-audit/i })).toBeVisible()
    await composer.press('Tab')
    await expect(composer).toHaveValue('/security-audit ')
    await expect(listbox).toBeHidden()

    await composer.fill('/mo')
    await expect(listbox).toBeVisible()
    await composer.press('Escape')
    await expect(listbox).toBeHidden()
    await expect(composer).toHaveValue('/mo')

    // Step 3: Unknown single-token command shows guard without silently sending.
    await composer.fill('/unknowncmd')
    await composer.press('Enter')
    const feedback = fixture.getByRole('status').filter({ hasText: 'Unknown command' })
    await expect(feedback).toBeVisible()
    await expect(fixture.getByRole('button', { name: 'Send as message' })).toBeVisible()
    await expect(composer).toHaveValue('/unknowncmd')
    await captureStep(fixture, '02-unknown-command-guard.png')

    // Step 4: Multi-slash path passes straight through as a regular message.
    await composer.fill('/src/auth/token.ts')
    await expect(listbox).toBeHidden()
    await composer.press('Enter')
    await expect(fixture.getByText('/src/auth/token.ts', { exact: true })).toBeVisible()

    // Step 5: Invoke assigned Skill with instructions -> renders Skill pill + passes skillId.
    await composer.fill('/security-audit Focus on refresh token rotation')
    await composer.press('Enter')
    await expect(fixture.getByLabel('Skill Security Audit')).toBeVisible()
    await expect(fixture.getByText('Focus on refresh token rotation')).toBeVisible()
    const commandsAfterSkill = await fixture.evaluate(() =>
      (
        window.cohort as unknown as {
          commands(): { type: string; skillId?: string; content?: string; mode?: string }[]
        }
      ).commands(),
    )
    expect(
      commandsAfterSkill.some(
        (entry) =>
          entry.type === 'send' &&
          entry.skillId === 'skill-security-audit' &&
          entry.content === 'Focus on refresh token rotation',
      ),
    ).toBe(true)
    await captureStep(fixture, '03-skill-invocation.png')

    // Step 6: Run /compact -> renders collapsed-by-default compaction card; user can expand it.
    await composer.fill('/compact auth token checks')
    await composer.press('Enter')
    const compactionCard = fixture.locator('details.timeline-detail.compaction')
    await expect(compactionCard).toBeVisible()
    await expect(compactionCard).not.toHaveAttribute('open', '')
    await captureStep(fixture, '04-compact-collapsed.png')

    await compactionCard.locator('summary').click()
    await expect(compactionCard).toHaveAttribute('open', '')
    await expect(compactionCard).toContainText('Focus: auth token checks.')
    await captureStep(fixture, '05-compact-expanded.png')

    // Step 7: /permissions allow-all switches tool mode, /diff opens Git Diffs, /model opens selector.
    await composer.fill('/permissions allow-all')
    await composer.press('Enter')
    await expect(fixture.getByRole('button', { name: 'Tool permissions: Allow all' })).toBeVisible()

    await composer.fill('/diff')
    await composer.press('Enter')
    await expect(fixture.getByRole('tab', { name: 'Git Diffs' })).toBeVisible()

    await composer.fill('/model')
    await composer.press('Enter')
    await expect(fixture.getByRole('dialog', { name: 'Agent settings' })).toBeVisible()
    await fixture.keyboard.press('Escape')

    // Step 8: Dark theme slash menu capture.
    await setAppearance(fixture, 'dark')
    await composer.fill('/')
    await expect(listbox).toBeVisible()
    await captureStep(fixture, '06-slash-menu-dark.png')
  } finally {
    await fixture.close()
  }
})
