import { expect, type Locator, type Page } from '@playwright/test'

export async function openRoster(page: Page) {
  const roster = page.getByRole('dialog', { name: 'Project Team', exact: true })
  if (!(await roster.isVisible()))
    await page.getByRole('button', { name: /^Project Team \(/ }).click()
  await expect(roster).toBeVisible()
  return roster
}

export async function openAgentCreation(page: Page): Promise<void> {
  await openAgentPicker(page)
  const blank = page.getByRole('button', { name: 'Create blank agent', exact: true })
  const editor = page.getByRole('dialog', { name: 'New Agent', exact: true })
  await expect(blank.or(editor)).toBeVisible()
  if (await blank.isVisible()) await blank.click()
}

export async function openAgentPicker(page: Page): Promise<void> {
  const roster = await openRoster(page)
  await roster.getByRole('button', { name: 'Add team member', exact: true }).click()
}

export async function chooseRecipient(page: Page, name: string) {
  const roster = await openRoster(page)
  await roster.getByRole('button', { name: `Ask ${name}`, exact: true }).click()
  await expect(page.locator('.composer-message')).toContainText(`Send to ${name}`)
}

export async function openAgentSettings(
  page: Page,
  member: string,
  section: 'Model' | 'Skills' | 'Tools' = 'Model',
): Promise<Locator> {
  const settings = page.getByRole('dialog', { name: 'Agent settings', exact: true })
  if (!(await settings.isVisible()))
    await page.getByRole('button', { name: `Configure model for ${member}`, exact: true }).click()
  await settings.getByRole('tab', { name: section, exact: true }).click()
  return settings
}

const GLOBAL_CATEGORY_LABELS = {
  appearance: 'Appearance',
  providers: 'Providers',
  plugins: 'Skills & MCP',
  about: 'About',
} as const

export async function openSettings(
  page: Page,
  scope: 'global' | 'repository' = 'global',
  category: keyof typeof GLOBAL_CATEGORY_LABELS = 'appearance',
) {
  const settings = page.locator('.settings-page')
  if (!(await settings.isVisible()))
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
  await settings.getByRole('tab', { name: scope === 'global' ? 'Global' : /^Repository/ }).click()
  if (scope === 'global')
    await settings
      .getByRole('tab', {
        name: GLOBAL_CATEGORY_LABELS[category],
        exact: true,
      })
      .click()
  return settings
}

export async function setAppearance(page: Page, preference: string): Promise<void> {
  const settings = await openSettings(page)
  const selector = settings.getByRole('combobox', { name: 'Appearance', exact: true })
  await selector.selectOption(preference)
  await expect(selector).toHaveValue(preference)
  await settings
    .getByRole('button', { name: /^Back to (workspace|chat|Project)$/, exact: true })
    .click()
}

export async function openTeamSettings(settings: Locator): Promise<Locator> {
  const shared = settings.locator('.team-shared-settings')
  const summary = shared.locator(':scope > summary')
  await expect(summary).toBeVisible()
  if ((await shared.getAttribute('open')) === null) await summary.click()
  return shared
}

export async function setReducedTransparency(page: Page, enabled: boolean): Promise<void> {
  const settings = await openSettings(page)
  const checkbox = settings.getByRole('checkbox', { name: 'Reduce transparency', exact: true })
  if ((await checkbox.isChecked()) !== enabled) await checkbox.click()
  await expect(checkbox).toBeChecked({ checked: enabled })
  await expect(checkbox).toBeEnabled()
  await settings
    .getByRole('button', { name: /^Back to (workspace|chat|Project)$/, exact: true })
    .click()
}
