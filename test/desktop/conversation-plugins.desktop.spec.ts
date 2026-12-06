import { createHash, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect } from '@playwright/test'
import { codexResponse, codexServer, type CodexResponseItem } from '../support/codex-server'
import { feedbackState, updateFeedback } from '../support/feedback'
import { test } from '../support/feedback-test'
import { setAppearance } from '../support/settings'
import { openWorkspaceTool } from '../support/workbench'
import type { Activity } from '../../src/shared/contracts'
import { effectivePluginIds } from '../../src/shared/agent-settings'
import { StoragePaths } from '../../src/main/storage/paths'

async function trackerFixture(requireAuthorization = true) {
  const requests: string[] = []
  let token = 'Bearer synthetic-original'
  let available = true
  const server = createServer((request, response) => {
    if (request.method !== 'POST') {
      response.writeHead(405).end()
      return
    }
    let body = ''
    request.setEncoding('utf8').on('data', (part: string) => {
      body += part
    })
    request.on('end', () => {
      const { id, method } = JSON.parse(body)
      requests.push(method)
      if (!available) {
        response.writeHead(503).end()
        return
      }
      if (requireAuthorization && request.headers.authorization !== token) {
        response.writeHead(401, { 'WWW-Authenticate': 'Bearer error="invalid_token"' }).end()
        return
      }
      if (id === undefined) {
        response.writeHead(202).end()
        return
      }
      if (method === 'tools/call') {
        response.writeHead(403, { 'WWW-Authenticate': 'Bearer error="insufficient_scope"' }).end()
        return
      }
      const inputSchema = { type: 'object', properties: {} }
      const results: Record<string, unknown> = {
        initialize: {
          protocolVersion: '2025-11-25',
          serverInfo: { name: 'Tracker fixture', version: '1' },
          capabilities: { tools: {} },
        },
        'tools/list': {
          tools: [
            { name: 'lookup_release', description: 'Look up the current release.', inputSchema },
            { name: 'list_projects', description: 'List the available projects.', inputSchema },
          ],
        },
      }
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          jsonrpc: '2.0',
          id,
          result: results[method as string],
        }),
      )
    })
  })
  const url = await new Promise<string>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string')
        reject(new Error('Tracker fixture has no TCP port.'))
      else resolve(`http://127.0.0.1:${address.port}/mcp`)
    })
  })
  return {
    url,
    requests,
    rotate(value: string) {
      token = value
    },
    setAvailable(value: boolean) {
      available = value
    },
    close() {
      server.closeAllConnections()
      return new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      )
    },
  }
}

test('keeps space between saved Skill cards and the following reply', async ({
  application,
  directory,
  openFeedback,
}, info) => {
  const state = feedbackState()
  const topic = state.discussions[0]!
  topic.title = 'Save three Skills'
  const names = ['layout-review', 'palette-check', 'release-notes']
  const savedAt = Date.UTC(2026, 10, 25, 12, 49, 58)
  topic.messages.push({
    id: 'skill-import-reply',
    role: 'assistant',
    memberId: topic.memberId,
    content: 'The Skills are saved in the Plugin library.',
    status: 'complete',
    createdAt: savedAt + names.length * 30_000,
  })
  state.settings!.global.plugins = names.map((name) => {
    const path = join(directory, name)
    return {
      plugin: { id: name, name, type: 'skill', directory: path, enabled: false },
      source: { type: 'local', location: path },
      addedAt: savedAt,
    }
  })
  const saved: Activity[] = names.map((name, index) => {
    const time = savedAt + index * 30_000
    const enableRequested = index === 2
    return {
      id: `saved-${name}`,
      projectId: topic.projectId,
      discussionId: topic.id,
      memberId: topic.memberId,
      runId: null,
      label: 'Skill import',
      detail: 'Added to library',
      status: 'complete',
      createdAt: time,
      pluginSetup: {
        proposal: {
          type: 'skill',
          source: { type: 'local', value: join(directory, name) },
          ...(enableRequested ? { memberId: 'reviewer' } : {}),
        },
        result: { pluginIds: [name], checked: true, enableRequested, enabled: false },
      },
      pluginChoices: [
        {
          id: randomUUID(),
          at: time,
          action: enableRequested ? 'add-and-enable' : 'add-to-library',
          outcome: enableRequested ? 'added-not-enabled' : 'added',
        },
      ],
    }
  })
  const pending = saved[1]!
  state.activities = [
    saved[0]!,
    {
      ...pending,
      pluginSetup: { proposal: pending.pluginSetup!.proposal },
      pluginChoices: undefined,
    },
  ]
  const page = await openFeedback(state)
  await page.emulateMedia({ colorScheme: 'dark' })
  const cards = page.locator('.conversation > .conversation-plugin-card')
  const nameplate = page.locator(
    '.conversation > .conversation-plugin-card + .message > .message-meta',
  )
  const expectedGap = expect.closeTo(16, 2)
  const expectedGaps = [expectedGap, expectedGap, expectedGap]
  const gaps = () =>
    cards.or(nameplate).evaluateAll((elements) =>
      elements.slice(1).map((current, index) => {
        const previous = elements[index]!.getBoundingClientRect()
        return current.getBoundingClientRect().top - previous.bottom
      }),
    )
  await expect(cards).toHaveCount(2)
  await expect(cards.nth(1).getByRole('button', { name: 'Review Skill import' })).toBeVisible()
  const first = cards.first()
  await expect(first).toHaveJSProperty('open', false)
  const firstSummary = first.locator('summary')
  await firstSummary.press('Enter')
  await expect(first.getByRole('list', { name: 'Your choices' })).toBeVisible()

  state.activities = saved
  await updateFeedback(page, state)
  await expect(cards.locator('summary strong')).toHaveText(names)
  await expect(cards.nth(1)).toHaveJSProperty('open', false)
  await expect(first).toHaveJSProperty('open', true)
  const partial = cards.last()
  const partialSummary = partial.locator('summary')
  await expect(partialSummary.getByText('Saved, not enabled', { exact: true })).toBeVisible()
  await expect(partial).toHaveJSProperty('open', false)
  const retry = partial.getByRole('button', { name: 'Retry enabling', exact: true })
  await expect(retry).toBeHidden()
  await firstSummary.press('Enter')
  await expect(first).toHaveJSProperty('open', false)
  await expect(nameplate).toContainText('Coordinator')
  expect(await gaps()).toEqual(expectedGaps)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  await page.screenshot({ path: info.outputPath('01-saved-skill-cards-dark.png'), scale: 'css' })

  const window = await application.browserWindow(page)
  await window.evaluate((nativeWindow) => nativeWindow.setSize(900, 920))
  await window.dispose()
  await page.emulateMedia({ colorScheme: 'light' })
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThanOrEqual(900)
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light')
  expect(await gaps()).toEqual(expectedGaps)
  await page.screenshot({
    path: info.outputPath('02-saved-skill-cards-narrow-light.png'),
    scale: 'css',
  })
  await partialSummary.click()
  await expect(retry).toBeVisible()
  expect(await gaps()).toEqual(expectedGaps)
  await partial.getByRole('list', { name: 'Your choices' }).scrollIntoViewIfNeeded()
  await page.screenshot({
    path: info.outputPath('03-saved-skill-retry-narrow-light.png'),
    scale: 'css',
  })
})

test('reviews a pinned 48-Skill collection and grouped MCP services independently on the real desktop', async ({
  application,
  directory,
}, info) => {
  test.setTimeout(180_000)
  const notes = await trackerFixture(false)
  const tracker = await trackerFixture()
  const source = 'https://github.com/cohort-demo/team-workflows'
  const repository = 'cohort-demo/team-workflows'
  const revision = '1234567890abcdef1234567890abcdef12345678'
  const tree = '9876543210abcdef9876543210abcdef98765432'
  const documents = Array.from({ length: 48 }, (_, index) => {
    const name = `workflow-${String(index + 1).padStart(2, '0')}`
    return [
      {
        path: `skills/${name}/SKILL.md`,
        content: `---\nname: ${name}\ndescription: Review workflow ${index + 1} against the release plan.\n---\nCheck the project's release criteria.\n`,
      },
      {
        path: `skills/${name}/references/checklist.md`,
        content: `# Workflow ${index + 1}\nConfirm that the release has focused test evidence.\n`,
      },
    ]
  }).flat()
  const blobs = documents.map(({ path, content }) => ({
    path,
    mode: '100644',
    type: 'blob',
    sha: createHash('sha1')
      .update(`blob ${Buffer.byteLength(content)}\0${content}`)
      .digest('hex'),
    size: Buffer.byteLength(content),
  }))
  const services = [
    { name: 'Release Notes', url: 'https://notes.example.test/mcp', local: notes.url },
    {
      name: 'Release Tracker',
      url: 'https://tracker.example.test/mcp',
      local: tracker.url,
      authentication: true,
    },
  ]
  const proposals = services.map(({ local: _local, ...service }) => service)
  const collection = {
    type: 'skill',
    collection: true,
    memberId: 'reviewer',
    source: { type: 'github', value: source },
  }
  let planned: object[] = []
  let reply = ''
  const model = await codexServer((request, count): CodexResponseItem[] => {
    if (!planned.length) return [codexResponse(reply)]
    const name = request.tools.find(({ name }) => name === 'cohort_propose_plugin_setup')?.name
    if (!name) throw new Error('The Coordinator has no Plugin proposal tool.')
    return planned.splice(0).map((proposal, index) => ({
      type: 'function_call',
      id: `item-${count}-${index}`,
      call_id: `call-${count}-${index}`,
      name,
      arguments: JSON.stringify(proposal),
    }))
  })
  try {
    const projectRoot = join(directory, 'Release workflows')
    await mkdir(projectRoot)
    await application.evaluate(
      ({ BrowserWindow, dialog }, input) => {
        const original = dialog.showOpenDialog
        dialog.showOpenDialog = async () => {
          dialog.showOpenDialog = original
          return { canceled: false, filePaths: [input.projectRoot] }
        }
        const gate = new Promise<void>((resolve) =>
          Reflect.set(globalThis, 'releaseBatchPreview', resolve),
        )
        const reads: string[] = []
        Reflect.set(globalThis, 'batchSourceReads', reads)
        const nativeFetch = globalThis.fetch
        const api = `https://api.github.com/repos/${input.repository}`
        const raw = `https://raw.githubusercontent.com/${input.repository}/${input.revision}/`
        const content = new Map(input.documents.map((file) => [file.path, file.content]))
        globalThis.fetch = async (resource, options) => {
          const url = resource instanceof Request ? resource.url : String(resource)
          const service = input.services.find((item) => item.url === url)
          if (service) return nativeFetch(service.local, options)
          if (url.includes(input.repository)) reads.push(url)
          if (url === api) {
            await gate
            return Response.json({ default_branch: 'main' })
          }
          if (url === `${api}/commits/main`)
            return Response.json({ sha: input.revision, commit: { tree: { sha: input.tree } } })
          if (url === `${api}/git/trees/${input.tree}?recursive=1`)
            return Response.json({ sha: input.tree, truncated: false, tree: input.blobs })
          if (url.startsWith(raw)) {
            const file = content.get(decodeURIComponent(url.slice(raw.length)))
            if (file !== undefined) return new Response(file)
          }
          if (url.includes(input.repository)) throw new Error('Unexpected synthetic GitHub URL.')
          return nativeFetch(resource, options)
        }
        BrowserWindow.getAllWindows()[0]!.setSize(1280, 900)
      },
      { projectRoot, repository, revision, tree, documents, blobs, services },
    )
    const page = await application.firstWindow()
    const opened = await page.evaluate(() => window.cohort.openProject())
    const project = opened.projects[0]!
    await page.evaluate(
      async ({ baseUrl, project }) => {
        const { profile } = await window.cohort.saveProvider({
          name: 'Workflow Model',
          provider: { type: 'openai', wireApi: 'responses', baseUrl, apiKeyEnv: 'DEMO_MODEL_KEY' },
          environment: [{ name: 'DEMO_MODEL_KEY', value: 'synthetic-only' }],
        })
        await window.cohort.command({
          type: 'save-team',
          projectId: project.id,
          team: {
            ...project.team,
            defaults: {
              ...project.team.defaults,
              provider: { type: 'profile', id: profile.id },
              model: 'gpt-5.3-codex',
            },
            members: [
              ...project.team.members,
              {
                id: 'reviewer',
                name: 'Reviewer',
                role: 'reviewer',
                prompt: 'Review release workflows.',
                model: null,
                plugins: [],
              },
            ],
            tools: { builtins: [], permissions: {} },
          },
        })
      },
      { baseUrl: model.url, project },
    )
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'New discussion', exact: true })
      .click()
    const snapshot = () => page.evaluate(() => window.cohort.bootstrap())
    const composer = page.getByRole('textbox', { name: 'Message', exact: true })
    const send = async (message: string, response: string, ...actions: object[]) => {
      planned = actions
      reply = response
      await composer.fill(message)
      await page.getByRole('button', { name: 'Send message', exact: true }).click()
      await expect(page.getByText(response, { exact: true })).toBeVisible({ timeout: 45_000 })
      await expect.poll(async () => (await snapshot()).discussions[0]?.status).toBe('idle')
    }
    const capture = (name: string) =>
      page.screenshot({ path: info.outputPath(name), animations: 'disabled', scale: 'css' })
    const resize = (width: number, height: number) =>
      application.evaluate(
        ({ BrowserWindow }, size) => {
          BrowserWindow.getAllWindows()[0]!.setSize(size.width, size.height)
        },
        { width, height },
      )
    await setAppearance(page, 'light')
    await send(
      'Import all Skills from the team-workflows repository and connect Release Notes and Release Tracker for Reviewer.',
      'I prepared a Skill collection and a separate MCP group for review.',
      collection,
      { type: 'mcp-batch', memberId: 'reviewer', services: proposals },
    )
    const skillCards = page.getByLabel('Import Skill collection', { exact: true })
    const skillCard = skillCards.first()
    const reviewSkills = skillCard.getByRole('button', {
      name: 'Review Skill collection',
      exact: true,
    })
    await expect(reviewSkills).toBeVisible()
    await skillCard.scrollIntoViewIfNeeded()
    expect(await application.evaluate(() => Reflect.get(globalThis, 'batchSourceReads'))).toEqual(
      [],
    )
    expect(notes.requests.concat(tracker.requests)).toEqual([])
    expect((await snapshot()).settings!.global.plugins).toHaveLength(0)
    await capture('01-batch-proposal.png')
    await reviewSkills.click()
    const skillPanel = page.getByRole('region', { name: 'Add Skill collection', exact: true })
    await expect(skillPanel.getByText('Reading Skill collection...')).toBeVisible()
    await capture('02-skill-reading-source.png')
    await application.evaluate(() => Reflect.get(globalThis, 'releaseBatchPreview')())
    const addAll = skillPanel.getByRole('button', {
      name: 'Add all 48 Skills and enable for Reviewer',
      exact: true,
    })
    await expect(addAll).toBeEnabled()
    await expect(skillPanel.getByText(revision.slice(0, 12), { exact: true })).toHaveAttribute(
      'title',
      revision,
    )
    const adjust = skillPanel.getByText('Review and adjust selection', { exact: true })
    await expect(skillPanel.getByRole('searchbox')).toBeHidden()
    await capture('03-skill-full-selection.png')

    await adjust.press('Enter')
    const filter = skillPanel.getByRole('searchbox', { name: 'Filter Skills' })
    await filter.fill('workflow-48')
    const last = skillPanel.getByRole('checkbox', { name: 'Import workflow-48' })
    await expect(last).toBeChecked()
    await skillPanel.getByRole('button', { name: 'Clear matching' }).click()
    await expect(last).not.toBeChecked()
    await expect(skillPanel.getByRole('checkbox')).toHaveCount(1)
    const addSubset = skillPanel.getByRole('button', { name: 'Add to library only', exact: true })
    await expect(
      skillPanel.getByRole('button', {
        name: 'Add 47 Skills and enable for Reviewer',
        exact: true,
      }),
    ).toBeEnabled()
    await setAppearance(page, 'dark')
    await resize(900, 620)
    await expect(filter).toHaveValue('workflow-48')
    await expect(last).not.toBeChecked()
    await last.scrollIntoViewIfNeeded()
    await expect(addSubset).toBeInViewport()
    await expect(composer).toBeInViewport()
    await capture('04-skill-adjust-selection-dark.png')
    await addSubset.click()
    await expect(skillPanel).toBeHidden({ timeout: 45_000 })
    const skillSummary = skillCard.locator('summary')
    await expect(skillCard).toHaveJSProperty('open', false)
    await expect(skillSummary.getByText('Saved to library', { exact: true })).toBeVisible()
    await skillSummary.press('Enter')
    await expect(skillCard.getByText('47 Skills added / Not enabled from this card')).toBeVisible()
    expect((await snapshot()).settings!.global.plugins).toHaveLength(47)
    expect(notes.requests.concat(tracker.requests)).toEqual([])
    await skillCard.scrollIntoViewIfNeeded()
    await capture('05-skill-selection-saved.png')

    await resize(1280, 900)
    await setAppearance(page, 'light')
    const mcpCards = page.getByLabel('Connect 2 MCP services', { exact: true })
    const mcpCard = mcpCards.first()
    await mcpCard.getByRole('button', { name: 'Review MCP services' }).click()
    const mcpPanel = page.getByRole('region', { name: 'Add MCP services', exact: true })
    const reviewNotes = mcpPanel.getByRole('button', { name: 'Connect and check Release Notes' })
    const reviewTracker = mcpPanel.getByRole('button', {
      name: 'Connect and check Release Tracker',
    })
    const credential = mcpPanel.getByLabel('Authorization for Release Tracker', { exact: true })
    const enableServices = mcpPanel.getByRole('button', { name: 'Add and enable for Reviewer' })
    await expect(enableServices).toBeDisabled()
    await expect(
      mcpPanel.getByRole('button', { name: 'Add all 2 MCP services to library' }),
    ).toBeEnabled()
    expect(notes.requests.concat(tracker.requests)).toEqual([])
    await capture('06-mcp-review.png')
    await reviewNotes.click()
    await expect(mcpPanel.getByText('2/2 selected / 1 verified')).toBeVisible()
    await expect(enableServices).toBeDisabled()
    expect(tracker.requests).toEqual([])
    await capture('07-mcp-first-service-verified.png')
    await credential.fill('Bearer synthetic-original')
    await expect(credential).toHaveAttribute('type', 'password')
    await reviewTracker.click()
    await expect(enableServices).toBeEnabled()
    await credential.fill('Bearer synthetic-edited')
    await expect(enableServices).toBeDisabled()
    await setAppearance(page, 'dark')
    await resize(900, 620)
    await credential.scrollIntoViewIfNeeded()
    await expect(enableServices).toBeInViewport()
    await capture('08-mcp-credential-edited-dark.png')
    await credential.fill('Bearer synthetic-original')
    await reviewTracker.click()
    await expect(mcpPanel.getByText('2/2 selected / 2 verified')).toBeVisible()
    await resize(1280, 900)
    await setAppearance(page, 'light')
    await mcpPanel.getByText('2/2 selected / 2 verified').scrollIntoViewIfNeeded()
    await expect(enableServices).toBeEnabled()
    await capture('09-mcp-batch-ready.png')
    await enableServices.click()
    await expect(mcpPanel).toBeHidden()
    await expect(mcpCard).toHaveJSProperty('open', false)
    await mcpCard.locator('summary').click()
    await expect(skillCard).toHaveJSProperty('open', true)
    await expect(
      mcpCard.getByText('2 MCP services added / 2/2 connections verified / Enabled for Reviewer'),
    ).toBeVisible()
    expect(notes.requests.concat(tracker.requests)).not.toContain('tools/call')
    expect((await snapshot()).approvals).toEqual([])
    expect(
      (await snapshot()).projects[0]!.team.members.find(({ id }) => id === 'reviewer')?.plugins,
    ).toHaveLength(2)
    await mcpCard.scrollIntoViewIfNeeded()
    await capture('10-mcp-batch-enabled.png')

    await send(
      'Add every Skill from team-workflows that is not already saved.',
      'The collection is ready to review again.',
      collection,
    )
    await skillCards.last().getByRole('button', { name: 'Review Skill collection' }).click()
    await expect(skillPanel.getByText('47 already in library', { exact: true })).toBeVisible()
    await expect(addAll).toBeEnabled()
    await capture('11-skill-add-all-review.png')
    await addAll.click()
    await expect(skillPanel).toBeHidden({ timeout: 45_000 })
    await expect(skillCards.last()).toHaveJSProperty('open', false)
    await skillCards.last().locator('summary').click()
    const receipt = skillCards
      .last()
      .getByText('1 Skill added / 47 already in library / Enabled for Reviewer')
    await expect(receipt).toBeVisible()
    await receipt.scrollIntoViewIfNeeded()
    const saved = await snapshot()
    const savedSkills = saved.settings!.global.plugins.filter(
      ({ plugin }) => plugin.type === 'skill',
    )
    expect(savedSkills).toHaveLength(48)
    expect(new Set(savedSkills.map(({ plugin }) => plugin.name)).size).toBe(48)
    expect(savedSkills.every(({ source }) => source.revision === revision)).toBe(true)
    const team = saved.projects[0]!.team
    expect(team.plugins).toHaveLength(50)
    const reviewer = team.members.find(({ id }) => id === 'reviewer')!
    const enabled = effectivePluginIds(team, reviewer)
    expect(savedSkills.every(({ plugin }) => enabled.has(plugin.id))).toBe(true)
    expect(enabled.size).toBe(50)
    await capture('12-skill-add-all-saved.png')

    const connectionRequests = notes.requests.length + tracker.requests.length
    await send(
      'Save Notes Archive and Release Calendar to the library only.',
      'Both service definitions are ready to add without connecting.',
      {
        type: 'mcp-batch',
        services: [
          { name: 'Notes Archive', url: proposals[0]!.url },
          { name: 'Release Calendar', url: proposals[1]!.url },
        ],
      },
    )
    const libraryOnly = mcpCards.filter({ hasText: 'Library only' })
    await libraryOnly.getByRole('button', { name: 'Review MCP services' }).click()
    await expect(mcpPanel.getByText('2/2 selected / 0 verified')).toBeVisible()
    await capture('13-mcp-library-only-review.png')
    await mcpPanel.getByRole('button', { name: 'Add all 2 MCP services', exact: true }).click()
    await expect(mcpPanel).toBeHidden()
    await expect(libraryOnly).toHaveJSProperty('open', false)
    await libraryOnly.locator('summary').click()
    await expect(
      libraryOnly.getByText(
        '2 MCP services added / 0/2 connections verified / Not enabled from this card',
      ),
    ).toBeVisible()
    expect(notes.requests.length + tracker.requests.length).toBe(connectionRequests)
    expect((await snapshot()).projects[0]!.team.plugins).toHaveLength(50)
    await libraryOnly.scrollIntoViewIfNeeded()
    await capture('14-mcp-library-only-saved.png')
  } finally {
    await Promise.all([model.close(), notes.close(), tracker.close()])
  }
})

test('conversation imports a Skill, connects MCP, and recovers or removes failed tools on the real desktop', async ({
  application,
  directory,
}, info) => {
  test.setTimeout(180_000)
  const tracker = await trackerFixture()
  const source = 'https://github.com/cohort-demo/release-review'
  const endpoint = 'https://tracker.example.test/mcp'
  const revision = '1234567890abcdef1234567890abcdef12345678'
  const tree = '9876543210abcdef9876543210abcdef98765432'
  const skill =
    '---\nname: release-review\ndescription: Check release notes and flag missing verification before shipping.\n---\nReview the release against the test plan.\n'
  const gitBlob = createHash('sha1')
    .update(`blob ${Buffer.byteLength(skill)}\0${skill}`)
    .digest('hex')
  let requested: { tool: string | RegExp; args: object; response: string } | undefined
  let text = ''
  const model = await codexServer((request, count): CodexResponseItem[] => {
    if (requested) {
      const action = requested
      requested = undefined
      text = action.response
      const tool = request.tools.find(({ name }) =>
        typeof action.tool === 'string' ? name === action.tool : name && action.tool.test(name),
      )
      if (!tool?.name) throw new Error(`Missing expected tool: ${String(action.tool)}`)
      return [
        {
          type: 'function_call',
          id: `item-${count}`,
          call_id: `call-${count}`,
          name: tool.name,
          arguments: JSON.stringify(action.args),
        },
      ]
    }
    return [codexResponse(text)]
  })
  try {
    await application.evaluate(
      ({ BrowserWindow }, input) => {
        // Route only the reserved synthetic endpoints in this isolated test process.
        const nativeFetch = globalThis.fetch
        globalThis.fetch = (resource, options) => {
          const url = resource instanceof Request ? resource.url : String(resource)
          if (url === input.endpoint) return nativeFetch(input.localEndpoint, options)
          if (url === 'https://api.github.com/repos/cohort-demo/release-review')
            return Promise.resolve(Response.json({ default_branch: 'main' }))
          if (url === 'https://api.github.com/repos/cohort-demo/release-review/commits/main')
            return Promise.resolve(
              Response.json({ sha: input.revision, commit: { tree: { sha: input.tree } } }),
            )
          if (
            url ===
            `https://api.github.com/repos/cohort-demo/release-review/git/trees/${input.tree}?recursive=1`
          )
            return Promise.resolve(
              Response.json({
                sha: input.tree,
                truncated: false,
                tree: [
                  {
                    path: 'SKILL.md',
                    mode: '100644',
                    type: 'blob',
                    sha: input.gitBlob,
                    size: Buffer.byteLength(input.skill),
                  },
                ],
              }),
            )
          if (
            url ===
            `https://raw.githubusercontent.com/cohort-demo/release-review/${input.revision}/SKILL.md`
          )
            return Promise.resolve(new Response(input.skill))
          if (url.includes('/cohort-demo/release-review'))
            throw new Error('Unexpected request to the synthetic Skill repository.')
          return nativeFetch(resource, options)
        }
        BrowserWindow.getAllWindows()[0]?.setSize(1280, 900)
      },
      { endpoint, localEndpoint: tracker.url, revision, tree, gitBlob, skill },
    )
    const page = await application.firstWindow()
    const projectRoot = join(directory, 'Release workspace')
    await mkdir(projectRoot)
    await writeFile(join(projectRoot, 'CHANGELOG.md'), '# Release 2.4\n')
    await application.evaluate(({ dialog }, root) => {
      Reflect.set(globalThis, 'originalConversationPluginDialog', dialog.showOpenDialog)
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [root] })
    }, projectRoot)
    try {
      await page.evaluate(() => window.cohort.openProject())
    } finally {
      await application.evaluate(({ dialog }) => {
        dialog.showOpenDialog = Reflect.get(globalThis, 'originalConversationPluginDialog')
        Reflect.deleteProperty(globalThis, 'originalConversationPluginDialog')
      })
    }
    const project = (await page.evaluate(() => window.cohort.bootstrap())).projects[0]!
    const configured = await page.evaluate(
      async ({ baseUrl, project }) => {
        const { profile: provider } = await window.cohort.saveProvider({
          name: 'Release Model',
          provider: { type: 'openai', wireApi: 'responses', baseUrl, apiKeyEnv: 'DEMO_MODEL_KEY' },
          environment: [{ name: 'DEMO_MODEL_KEY', value: 'synthetic-only' }],
        })
        return window.cohort.command({
          type: 'save-team',
          projectId: project.id,
          team: {
            ...project.team,
            defaults: {
              ...project.team.defaults,
              provider: { type: 'profile', id: provider.id },
              model: 'gpt-5.3-codex',
            },
            members: [
              ...project.team.members,
              {
                id: 'reviewer',
                name: 'Reviewer',
                role: 'reviewer',
                prompt: 'Review releases.',
                model: null,
                plugins: [],
              },
            ],
            tools: { builtins: [], permissions: {} },
          },
        })
      },
      { baseUrl: model.url, project },
    )
    expect(configured.projects[0]!.team.members).toHaveLength(2)
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'New discussion', exact: true })
      .click()
    const snapshot = () => page.evaluate(() => window.cohort.bootstrap())
    const discussion = (await snapshot()).discussions.find((item) => item.projectId === project.id)!
    await page.evaluate(
      (discussionId) =>
        window.cohort.command({
          type: 'rename-discussion',
          discussionId,
          title: 'Release review setup',
        }),
      discussion.id,
    )
    const composer = page.getByRole('textbox', { name: 'Message', exact: true })
    const composerNode = await composer.elementHandle()
    const send = async (message: string) => {
      await composer.fill(message)
      await page.getByRole('button', { name: 'Send message', exact: true }).click()
    }
    const idle = async () =>
      expect
        .poll(
          async () => (await snapshot()).discussions.find(({ id }) => id === discussion.id)?.status,
          { timeout: 45_000 },
        )
        .toBe('idle')
    const capture = async (name: string) => {
      await page.screenshot({ path: info.outputPath(name), animations: 'disabled', scale: 'css' })
    }
    const receipts = page.getByRole('list', { name: 'Your choices', exact: true })
    const checkDock = async (title: string) => {
      const panel = page.getByRole('region', { name: title, exact: true })
      await expect(panel).toBeVisible()
      await expect(page.locator('dialog:modal')).toHaveCount(0)
      const geometry = await panel.evaluate((element) => {
        const bounds = element.getBoundingClientRect()
        const input = element.nextElementSibling!.getBoundingClientRect()
        return {
          gap: input.top - bounds.bottom,
          aligned: input.left === bounds.left && input.right === bounds.right,
          overflow: document.documentElement.scrollWidth > innerWidth,
        }
      })
      expect(geometry).toEqual({ gap: expect.closeTo(8, 2), aligned: true, overflow: false })
      await expect(composer).toBeInViewport()
      return panel
    }

    requested = {
      tool: 'cohort_propose_plugin_setup',
      args: { type: 'skill', source: { type: 'github', value: source }, memberId: 'reviewer' },
      response: 'The Skill draft is ready. Review the pinned source before adding it.',
    }
    await send(`Import the release review Skill from ${source} for Reviewer.`)
    const skillCard = page.getByRole('region', { name: 'Import a Skill', exact: true })
    const reviewSkill = skillCard.getByRole('button', { name: 'Review Skill import' })
    await expect(reviewSkill).toBeVisible()
    await expect(skillCard.getByRole('img', { name: 'Skill', exact: true })).toBeVisible()
    await expect(skillCard.getByText('Add', { exact: true })).toBeVisible()
    await idle()
    expect((await snapshot()).settings!.global.plugins).toHaveLength(0)
    await reviewSkill.scrollIntoViewIfNeeded()
    await capture('00-skill-review-card.png')
    await reviewSkill.click()
    const skillPanel = await checkDock('Add Skill')
    await expect(skillPanel.locator('header').getByRole('button')).toHaveCount(0)
    await expect(skillPanel).toBeFocused()
    expect(
      await composer.evaluate((textarea, previous) => textarea === previous, composerNode),
    ).toBe(true)
    await composer.fill('Draft stays in chat while I review this Skill.')
    await expect(composer).toBeFocused()
    await expect(skillPanel).toBeVisible()
    await capture('01-docked-skill-source.png')
    await skillPanel.press('Escape')
    await expect(skillPanel).toBeHidden()
    await expect(reviewSkill).toBeFocused()
    await reviewSkill.click()
    await skillPanel.getByRole('button', { name: 'Preview Skills' }).click()
    await expect(skillPanel.getByText(revision, { exact: true })).toBeVisible()
    await expect(receipts).toHaveCount(0)
    await expect(skillPanel.getByRole('button', { name: 'Cancel', exact: true })).toBeInViewport()
    await capture('02-docked-skill-preview.png')
    await skillPanel.getByRole('button', { name: 'Add and enable for Reviewer' }).click()
    await expect(skillPanel).toBeHidden()
    await expect(composer).toHaveValue('Draft stays in chat while I review this Skill.')
    const savedSkill = page.getByRole('group', { name: 'release-review', exact: true })
    const savedSkillSummary = savedSkill.locator('summary')
    const skillChoices = savedSkill.getByRole('list', { name: 'Your choices' })
    await expect(savedSkill).toHaveJSProperty('open', false)
    await expect(savedSkillSummary).toBeFocused()
    await expect(savedSkillSummary.getByRole('img', { name: 'Skill', exact: true })).toBeVisible()
    await expect(savedSkillSummary.getByText('Enabled', { exact: true })).toBeVisible()
    await expect(skillChoices).toBeHidden()
    await savedSkillSummary.scrollIntoViewIfNeeded()
    await capture('03-skill-saved-collapsed.png')
    await savedSkillSummary.press('Enter')
    await expect(savedSkill.getByText('Added to library / Enabled for Reviewer')).toBeVisible()
    await expect(skillChoices.getByRole('listitem')).toHaveCount(1)
    await expect(skillChoices).toContainText('Added to the library and enabled for this Agent.')
    await expect(skillChoices.locator('time')).toHaveAttribute('datetime', /^\d{4}-\d\d-\d\dT/)
    await savedSkill.scrollIntoViewIfNeeded()
    await capture('04-skill-choice-history.png')

    requested = {
      tool: 'cohort_propose_plugin_setup',
      args: {
        type: 'mcp',
        name: 'Release Tracker',
        url: endpoint,
        authentication: true,
        memberId: 'reviewer',
      },
      response:
        'The connection draft is ready. Enter the token in the protected form, not in chat.',
    }
    await send(
      `Connect Release Tracker at ${endpoint} for Reviewer. It requires an authorization header.`,
    )
    const mcpCard = page.getByRole('region', { name: 'Connect Release Tracker', exact: true })
    await expect(mcpCard.getByRole('img', { name: 'MCP service', exact: true })).toBeVisible()
    await expect(mcpCard.getByText('Add', { exact: true })).toBeVisible()
    await mcpCard.scrollIntoViewIfNeeded()
    await capture('13-mcp-add-card.png')
    const reviewMcp = mcpCard.getByRole('button', { name: 'Review MCP setup' })
    await reviewMcp.click()
    expect(tracker.requests).toHaveLength(0)
    const mcpPanel = await checkDock('Connect third-party tools')
    await expect(mcpPanel.locator('header').getByRole('button')).toHaveCount(0)
    const serviceAddress = mcpPanel.getByLabel('Service address')
    const cancelMcp = mcpPanel.getByRole('button', { name: 'Cancel', exact: true })
    await setAppearance(page, 'dark')
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setSize(900, 620),
    )
    await expect(cancelMcp).toBeInViewport({ ratio: 1 })
    await serviceAddress.fill(`${endpoint}-draft`)
    await idle()
    await capture('14-docked-mcp-cancel-dark.png')
    await cancelMcp.click()
    await expect(mcpPanel).toBeHidden()
    await expect(reviewMcp).toBeFocused()
    await expect(mcpCard.getByRole('list', { name: 'Your choices' })).toHaveCount(0)
    expect(tracker.requests).toHaveLength(0)
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setSize(1280, 900),
    )
    await setAppearance(page, 'light')
    await reviewMcp.click()
    await expect(serviceAddress).toHaveValue(endpoint)
    await expect(mcpPanel.getByLabel('Connection', { exact: true })).toHaveCount(0)
    await mcpPanel.getByRole('button', { name: 'Preview tool services' }).click()
    const enable = mcpPanel.getByRole('button', { name: 'Add and enable for Reviewer' })
    await expect(enable).toBeDisabled()
    const tokenField = 'COHORT_PLUGIN_AUTHORIZATION for Release Tracker'
    await mcpPanel.getByLabel(tokenField).fill('Bearer synthetic-original')
    await mcpPanel.getByRole('button', { name: 'Connect and check' }).click()
    const discovery = mcpPanel.getByText('Connected and discovered tools. No tools were called.')
    await expect(discovery).toBeVisible()
    await discovery.scrollIntoViewIfNeeded()
    await expect(mcpCard.getByRole('list', { name: 'Your choices' })).toHaveCount(0)
    await idle()
    await expect(enable).toBeEnabled()
    await capture('04-docked-mcp-verified.png')
    await enable.click()
    await expect(mcpPanel).toBeHidden()
    const savedMcp = page.getByRole('group', { name: 'Release Tracker', exact: true })
    await expect(savedMcp).toHaveJSProperty('open', false)
    const savedMcpSummary = savedMcp.locator('summary')
    await expect(savedMcpSummary).toBeFocused()
    await savedMcpSummary.click()
    await expect(
      savedMcp.getByText('Added to library / Connection verified / Enabled for Reviewer'),
    ).toBeVisible()
    expect(tracker.requests).not.toContain('tools/call')
    const plugin = (await snapshot()).settings!.global.plugins.find(
      (item) => item.plugin.name === 'Release Tracker',
    )!.plugin

    await page.getByRole('tab', { name: 'Reviewer', exact: true }).click()
    tracker.rotate('Bearer synthetic-replaced')
    const connectionReply = 'Release Tracker is unavailable. Use the connection card to recover it.'
    text = connectionReply
    await send('Check whether Release Tracker is available.')
    const connectionCard = page.getByRole('group', { name: 'Release Tracker', exact: true })
    const connectionSummary = connectionCard.locator('summary')
    const originalFailure = connectionCard.getByText(
      'The service did not accept the current credentials.',
    )
    const updateCredentials = connectionCard.getByRole('button', { name: 'Update credentials' })
    await expect(connectionSummary.getByRole('img', { name: 'MCP service' })).toBeVisible()
    await expect(connectionSummary.getByText('Auth', { exact: true })).toBeVisible()
    await expect(connectionSummary.getByText('MCP needs attention')).toBeVisible()
    await expect(connectionSummary.getByText('Reviewer')).toBeVisible()
    await expect(connectionCard).toHaveJSProperty('open', false)
    await expect(originalFailure).toBeHidden()
    await expect(updateCredentials).toBeHidden()
    await idle()
    expect((await snapshot()).pluginChecks?.find(({ id }) => id === plugin.id)?.issue).toBe(
      'credentials-rejected',
    )
    const expectGapBeforeReply = async () => {
      const { following, gap } = await connectionCard.evaluate((card) => ({
        following: card.nextElementSibling?.textContent,
        gap:
          (card.nextElementSibling?.getBoundingClientRect().top ?? 0) -
          card.getBoundingClientRect().bottom,
      }))
      expect(following).toContain(connectionReply)
      expect(gap).toBeGreaterThanOrEqual(12)
    }
    await expectGapBeforeReply()
    await connectionSummary.press('Enter')
    await expect(originalFailure).toBeVisible()
    await expectGapBeforeReply()
    await updateCredentials.click()
    const recovery = await checkDock('Update credentials for Release Tracker')
    await recovery.getByRole('button', { name: 'Cancel' }).click()
    await expect(recovery).toBeHidden()
    await expect(updateCredentials).toBeFocused()

    await updateCredentials.click()
    await connectionSummary.click()
    await expect(updateCredentials).toBeHidden()
    await expect(recovery).toBeVisible()
    await recovery.getByRole('button', { name: 'Cancel' }).click()
    await expect(recovery).toBeHidden()
    await expect(connectionSummary).toBeFocused()
    await connectionSummary.click()
    await updateCredentials.click()
    const credential = recovery.getByLabel(tokenField)
    await credential.fill('Bearer synthetic-do-not-carry')
    await page.getByRole('tab', { name: 'Coordinator', exact: true }).click()
    await expect(recovery).toHaveCount(0)
    await page.getByRole('tab', { name: 'Reviewer', exact: true }).click()
    await expect(recovery).toHaveCount(0)
    await expect(connectionCard).toHaveJSProperty('open', true)
    await updateCredentials.click()
    await expect(credential).toHaveValue('')
    await expect(credential).toHaveAttribute('type', 'password')
    await expect(connectionCard.getByRole('list', { name: 'Your choices' })).toHaveCount(0)
    await credential.fill('Bearer synthetic-rejected')
    await setAppearance(page, 'dark')
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setSize(900, 620),
    )
    await checkDock('Update credentials for Release Tracker')
    await openWorkspaceTool(page, 'Files')
    await expect(recovery).toBeHidden()
    await page.getByRole('button', { name: 'Back to conversation', exact: true }).click()
    await expect(credential).toHaveValue('Bearer synthetic-rejected')
    await expect(recovery.getByRole('button', { name: 'Save and check' })).toBeInViewport()
    await credential.scrollIntoViewIfNeeded()
    await capture('05-docked-credentials-dark.png')
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setSize(1280, 900),
    )
    await setAppearance(page, 'light')
    await recovery.getByRole('button', { name: 'Save and check' }).click()
    await expect(recovery.getByRole('alert')).toContainText(
      'Credentials saved, but the connection could not be verified.',
    )
    const connectionChoices = connectionCard.getByRole('list', { name: 'Your choices' })
    await expect(connectionChoices.getByRole('listitem')).toHaveCount(1)
    await expect(connectionChoices).toContainText(
      'Credentials saved, but the connection could not be verified.',
    )
    await expect(credential).toHaveValue('')
    await recovery.getByRole('button', { name: 'Cancel' }).click()
    await expect(recovery).toBeHidden()
    await connectionCard.scrollIntoViewIfNeeded()
    await capture('06-credential-choice-partial.png')
    await updateCredentials.click()
    await credential.fill('Bearer synthetic-replaced')
    await recovery.getByRole('button', { name: 'Save and check' }).click()
    await expect(recovery).toBeHidden()
    await expect(connectionChoices.getByRole('listitem')).toHaveCount(2)
    await expect(connectionChoices).toContainText(
      'Credentials saved. Connection verified. No tools were called.',
    )
    const recoveryRecord = (await snapshot()).activities.find(
      (entry) => entry.mcpIssue?.pluginId === plugin.id,
    )!
    expect(recoveryRecord.mcpIssue?.kind).toBe('credentials-rejected')
    expect(recoveryRecord.pluginChoices?.map(({ action, outcome }) => [action, outcome])).toEqual([
      ['save-credentials', 'credentials-saved-not-verified'],
      ['save-credentials', 'credentials-saved-verified'],
    ])
    expect(tracker.requests).not.toContain('tools/call')
    expect(
      await readFile(join(directory, 'data', 'plugins', 'credentials.json'), 'utf8'),
    ).not.toContain('synthetic-replaced')
    expect(JSON.stringify(await snapshot())).not.toMatch(
      /synthetic-(replaced|rejected|do-not-carry)/,
    )
    await connectionCard.scrollIntoViewIfNeeded()
    await capture('07-credential-choice-recovered.png')

    const toolReply = 'The release lookup did not complete.'
    requested = {
      tool: /__lookup_release$/,
      args: {},
      response: toolReply,
    }
    await send('Look up the current release.')
    await page.getByRole('button', { name: 'Allow once', exact: true }).click()
    const toolCard = page.getByRole('group', { name: 'Release Tracker / lookup_release' })
    const toolSummary = toolCard.locator('summary')
    const reviewerReply = page.getByText(toolReply, { exact: true })
    const captureToolCard = async (name: string) => {
      await toolCard.scrollIntoViewIfNeeded()
      await reviewerReply.scrollIntoViewIfNeeded()
      await expect(toolCard).toBeInViewport({ ratio: 1 })
      await page.mouse.move(0, 0)
      await capture(name)
    }
    await expect(toolCard).toHaveJSProperty('open', false)
    await expect(toolSummary.getByRole('img', { name: 'MCP tool' })).toBeVisible()
    await expect(toolSummary.getByText('Auth', { exact: true })).toBeVisible()
    await idle()
    await captureToolCard('10-tool-recovery-collapsed.png')
    await toolSummary.click()
    await expect(
      toolCard.getByText('The service requires permissions that the current credential lacks.'),
    ).toBeVisible()
    await expect(toolCard.getByRole('button', { name: 'Turn off this tool' })).toBeEnabled()
    await captureToolCard('11-tool-recovery-expanded.png')
    await setAppearance(page, 'dark')
    await application.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0]?.setSize(940, 780),
    )
    const checkConnection = toolCard.getByRole('button', { name: 'Check connection' })
    tracker.setAvailable(false)
    await checkConnection.click()
    await expect(toolSummary.getByText('Check', { exact: true })).toBeVisible()
    await expect(toolSummary.getByText('Auth', { exact: true })).toBeHidden()
    tracker.setAvailable(true)
    await checkConnection.click()
    await expect(
      toolCard.getByText(
        'Connection verified, but this tool and its permissions were not tested. No tools were called.',
      ),
    ).toBeVisible()
    await toolCard.getByRole('button', { name: 'Turn off this tool' }).click()
    await expect(toolCard.getByText('Tool stopped for this Agent')).toBeVisible()
    const toolChoices = toolCard.getByRole('list', { name: 'Your choices' })
    await expect(toolChoices.getByRole('listitem')).toHaveCount(3)
    await expect(toolChoices).toContainText('Tool turned off for this Agent only.')
    await captureToolCard('08-tool-choice-disabled-dark.png')
    await toolSummary.press('Space')
    await expect(toolChoices).toBeHidden()
    await expect(toolSummary.getByText('Remove', { exact: true })).toBeVisible()
    await expect(toolSummary.getByRole('img', { name: 'MCP tool' })).toBeVisible()
    await expect(toolSummary.getByText('Tool stopped for this Agent')).toBeVisible()
    await captureToolCard('12-tool-recovery-collapsed-dark.png')
    await toolSummary.press('Space')
    await expect(toolChoices.getByText('Tool turned off for this Agent only.')).toBeVisible()
    let team = (await snapshot()).projects[0]!.team
    let reviewer = team.members.find((member) => member.id === 'reviewer')!
    expect(reviewer.tools?.disabled).toEqual([expect.stringMatching(/\/lookup_release$/)])
    expect(effectivePluginIds(team, reviewer)).toContain(plugin.id)

    tracker.rotate('Bearer synthetic-revoked-again')
    text = 'The connection now needs attention.'
    await send('Check the tracker connection again.')
    const currentIssue = connectionCard.filter({
      hasText: 'MCP needs attention',
    })
    await expect(currentIssue).toBeVisible()
    await idle()
    await currentIssue.locator('summary').click()
    await expect(
      currentIssue.getByRole('button', { name: 'Remove service from Agent' }),
    ).toBeEnabled()
    await currentIssue.getByRole('button', { name: 'Remove service from Agent' }).click()
    const detached = connectionCard.filter({ hasText: 'Service detached from this Agent' }).last()
    await expect(detached).toBeVisible()
    await expect(detached.locator('summary').getByText('Remove', { exact: true })).toBeVisible()
    await expect(detached.getByRole('list', { name: 'Your choices' })).toContainText(
      'Service detached from this Agent only.',
    )
    team = (await snapshot()).projects[0]!.team
    reviewer = team.members.find((member) => member.id === 'reviewer')!
    expect(effectivePluginIds(team, reviewer)).not.toContain(plugin.id)
    expect(
      (await snapshot()).settings!.global.plugins.some((entry) => entry.plugin.id === plugin.id),
    ).toBe(true)
    expect(tracker.requests.filter((method) => method === 'tools/call')).toHaveLength(1)
    await detached.scrollIntoViewIfNeeded()
    await capture('09-service-choice-detached.png')
    const historyPath = new StoragePaths(join(directory, 'data')).history(project.id, discussion.id)
    const history = await readFile(historyPath, 'utf8')
    expect(history).not.toMatch(/synthetic-(original|replaced|rejected|do-not-carry)/)
    expect(JSON.parse(history).activities).toContainEqual(
      expect.objectContaining({
        id: recoveryRecord.id,
        pluginChoices: recoveryRecord.pluginChoices,
      }),
    )
  } finally {
    await Promise.all([model.close(), tracker.close()])
  }
})
