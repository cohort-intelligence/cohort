import { expect } from '@playwright/test'
import { join } from 'node:path'
import { gitBlobHash } from '../../src/main/plugins/source-revision'
import { test } from '../support/feedback-test'
import { openSettings, setAppearance } from '../support/settings'

test('frontend demo imports only on confirmation and reuses the pinned entries', async ({
  application,
}) => {
  const content =
    '---\nname: frontend-design\ndescription: Synthetic test instructions\n---\nInspect layout.'
  await application.evaluate(
    (_, { content, sha }) => {
      const original = globalThis.fetch
      const api = 'https://api.github.com/repos/anthropics/skills'
      const path = 'skills/frontend-design/SKILL.md'
      const reads: string[] = []
      Reflect.set(globalThis, 'demoReads', reads)
      globalThis.fetch = async (resource, options) => {
        const url = resource instanceof Request ? resource.url : String(resource)
        if (!url.includes('anthropics/skills')) return original(resource, options)
        reads.push(url)
        if (url === api) return Response.json({ default_branch: 'main' })
        if (url.startsWith(`${api}/commits/`)) {
          const revision = url.slice(`${api}/commits/`.length)
          if (!/^[a-f0-9]{40}$/.test(revision)) throw new Error('Unpinned revision')
          return Response.json({ sha: revision, commit: { tree: { sha } } })
        }
        if (url === `${api}/git/trees/${sha}?recursive=1`)
          return Response.json({
            sha,
            truncated: false,
            tree: [{ path, type: 'blob', mode: '100644', sha, size: content.length }],
          })
        if (url.endsWith(`/${path}`)) return new Response(content)
        throw new Error('Unexpected demo request')
      }
    },
    { content, sha: gitBlobHash(Buffer.from(content)) },
  )
  const page = await application.firstWindow()
  const capture = async (step: string) => {
    if (process.env.COHORT_CAPTURE_DIR)
      await page.screenshot({ path: join(process.env.COHORT_CAPTURE_DIR, `${step}.png`) })
  }
  const settings = async () =>
    (await page.evaluate(() => window.cohort.bootstrap())).settings!.global
  const reads = () => application.evaluate(() => Reflect.get(globalThis, 'demoReads') as string[])
  const before = await settings()
  const open = page.getByRole('button', { name: 'Frontend demo' })
  const dialog = page.getByRole('dialog', { name: 'Frontend demo' })
  const show = async (theme: string) => {
    await setAppearance(page, theme)
    await openSettings(page)
    await page.getByRole('tab', { name: 'Agent Library' }).click()
    await open.click()
    await expect(dialog).toBeVisible()
  }
  await show('light')
  await capture('01-review')
  await dialog.press('Escape')
  await expect(open).toBeFocused()
  expect(await reads()).toEqual([])
  expect(await settings()).toEqual({ ...before, appearance: 'light' })
  await page.setViewportSize({ width: 900, height: 660 })
  await show('dark')
  await capture('02-confirm')
  const add = dialog.getByRole('button', { name: 'Add selected' })
  await add.click()
  await expect(dialog.getByText('Saved.', { exact: false })).toBeVisible()
  await capture('03-saved')
  await dialog.getByRole('button', { name: 'Done' }).click()
  await capture('04-library')
  const after = await settings()
  expect(after.plugins).toHaveLength(2)
  for (const [name, type] of [
    ['UI Designer', 'skill'],
    ['Tester', 'mcp'],
  ]) {
    const target = after.agentTemplates.find((t) => t.name === name)!
    const plugin = after.plugins.find((p) => p.plugin.type === type)!.plugin
    expect(target.plugins).toEqual([{ id: plugin.id, type, name: plugin.name }])
    expect(target.prompt).toBe(before.agentTemplates.find((t) => t.name === name)!.prompt)
  }
  const requests = await reads()
  expect(requests.length).toBeGreaterThan(0)
  await open.click()
  await add.click()
  await expect(dialog.getByRole('button', { name: 'Done' })).toBeVisible()
  expect(await settings()).toEqual(after)
  expect(await reads()).toEqual(requests)
})

test('Playwright can be saved to the library alone without downloading a Skill', async ({
  application,
}) => {
  await application.evaluate(() => {
    globalThis.fetch = async () => {
      throw new Error('Unexpected network request')
    }
  })
  const page = await application.firstWindow()
  const before = await page.evaluate(() => window.cohort.bootstrap())
  await openSettings(page)
  await page.getByRole('tab', { name: 'Agent Library' }).click()
  await page.getByRole('button', { name: 'Frontend demo' }).click()
  const dialog = page.getByRole('dialog', { name: 'Frontend demo' })
  await dialog.getByRole('checkbox', { name: 'frontend-design' }).uncheck()
  await dialog.getByRole('combobox', { name: 'Playwright MCP target' }).selectOption('')
  await dialog.getByRole('button', { name: 'Add selected' }).click()
  await expect(dialog.getByRole('status')).toContainText('No Agent templates were changed.')
  const after = await page.evaluate(() => window.cohort.bootstrap())
  expect(after.settings!.global.agentTemplates).toEqual(before.settings!.global.agentTemplates)
  expect(after.settings!.global.plugins).toMatchObject([
    {
      plugin: {
        type: 'mcp',
        transport: 'stdio',
        command: 'npx',
        args: expect.arrayContaining(['--isolated']),
      },
    },
  ])
})
