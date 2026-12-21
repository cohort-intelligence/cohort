import { expect, test } from '@playwright/test'
import { join } from 'node:path'
import type { Message } from '../../src/shared/contracts'
import { personalProject } from '../../src/shared/personal'
import { setAppearance } from '../support/settings'
import {
  application,
  directory,
  fixtureWindow,
  interactionState,
  page,
  setupWorkspaceSuite,
  waitForMinimumViewport,
} from '../support/workspace-fixture'

setupWorkspaceSuite()

test('conversation code blocks highlight by language, copy exact code with status feedback, and survive streaming', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const topic = state.discussions[0]!
  topic.title = 'Review retry helper and migration script'

  const tsCode = [
    'export async function retryWithBackoff<T>(',
    '  task: () => Promise<T>,',
    '  attempts = 3,',
    '): Promise<T> {',
    '  // Retry transient failures with exponential backoff',
    '  for (let index = 0; index < attempts; index += 1) {',
    '    try {',
    '      return await task()',
    '    } catch (error) {',
    '      if (index === attempts - 1) throw error',
    '      await new Promise((resolve) => setTimeout(resolve, 150 * 2 ** index))',
    '    }',
    '  }',
    '  throw new Error("unreachable")',
    '}',
  ].join('\n')

  const pyCode = [
    'def normalize_slug(value: str) -> str:',
    '    """Normalize workspace identifiers."""',
    '    return "-".join(part.lower() for part in value.strip().split())',
  ].join('\n')

  const diffCode = [
    '--- a/src/retry.ts',
    '+++ b/src/retry.ts',
    '-const timeoutMs = 1000',
    '+const timeoutMs = 2000',
  ].join('\n')

  const userPrompt: Message = {
    id: 'code-user-prompt',
    role: 'user',
    memberId: null,
    recipientId: topic.memberId,
    inputSource: 'user',
    content: [
      'Can we add exponential backoff to this shell check too?',
      '',
      '```bash',
      'curl --fail --silent "https://example.invalid/health" | jq .status',
      '```',
    ].join('\n'),
    status: 'complete',
    createdAt: 1,
  }

  const assistantReply: Message = {
    id: 'code-assistant-reply',
    role: 'assistant',
    memberId: topic.memberId,
    content: [
      'Here is the updated TypeScript helper, a Python normalizer, and the config diff:',
      '',
      '```ts',
      tsCode,
      '```',
      '',
      '```python',
      pyCode,
      '```',
      '',
      '```diff',
      diffCode,
      '```',
      '',
      '```hcl',
      'resource "cohort_workspace" "main" {}',
      '```',
      '',
      '```',
      'npm run typecheck && npm run build',
      '```',
    ].join('\n'),
    status: 'complete',
    createdAt: 2,
  }

  const streamingReply: Message = {
    id: 'code-streaming-reply',
    role: 'assistant',
    memberId: topic.memberId,
    content: [
      'Streaming snippet:',
      '',
      '```ts',
      'const longConfigurationLine = "horizontal-scroll-preservation-check-0123456789-abcdefghijklmnopqrstuvwxyz-0123456789"',
      '```',
    ].join('\n'),
    status: 'streaming',
    createdAt: 3,
  }

  topic.messages = [userPrompt, assistantReply, streamingReply]

  const fixture = await fixtureWindow(state)
  try {
    await setAppearance(fixture, 'dark')
    state.settings = (await fixture.evaluate(() => window.cohort.bootstrap())).settings
    const update = () =>
      fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
    const capture = (name: string) =>
      fixture.screenshot({ path: test.info().outputPath(`${name}.png`) })

    const replyArticle = fixture.locator('[data-timeline-id="code-assistant-reply"]')
    const blocks = replyArticle.locator('.markdown-code-block')
    await expect(blocks).toHaveCount(5)

    // 1. TypeScript, Python and Diff highlight via the syntax worker and show human-readable labels.
    const tsBlock = blocks.nth(0)
    await expect(tsBlock).toHaveAttribute('data-highlighted', 'true')
    await expect(tsBlock.locator('.markdown-code-language')).toHaveText('TypeScript')
    await expect(tsBlock.locator('.markdown-code-source .hljs-keyword').first()).toBeVisible()
    expect(await tsBlock.locator('.markdown-code-source').textContent()).toBe(tsCode)

    const pyBlock = blocks.nth(1)
    await expect(pyBlock).toHaveAttribute('data-highlighted', 'true')
    await expect(pyBlock.locator('.markdown-code-language')).toHaveText('Python')
    expect(await pyBlock.locator('.markdown-code-source').textContent()).toBe(pyCode)

    const diffBlock = blocks.nth(2)
    await expect(diffBlock).toHaveAttribute('data-highlighted', 'true')
    await expect(diffBlock.locator('.markdown-code-language')).toHaveText('Diff')
    await expect(diffBlock.locator('.markdown-code-source .hljs-addition').first()).toBeVisible()
    await expect(diffBlock.locator('.markdown-code-source .hljs-deletion').first()).toBeVisible()

    // 2. Unknown language tag preserves its label without failing; unlabeled fence still provides copy.
    const unknownBlock = blocks.nth(3)
    await expect(unknownBlock).toHaveAttribute('data-highlighted', 'false')
    await expect(unknownBlock.locator('.markdown-code-language')).toHaveText('hcl')
    await expect(unknownBlock.getByRole('button', { name: 'Copy hcl code' })).toBeVisible()

    const unlabeledBlock = blocks.nth(4)
    await expect(unlabeledBlock).toHaveAttribute('data-highlighted', 'false')
    await expect(unlabeledBlock.locator('.markdown-code-language')).toHaveCount(0)
    await expect(unlabeledBlock.getByRole('button', { name: 'Copy code' })).toBeVisible()

    // User message bash block also highlights and shows Shell label.
    const userBlock = fixture.locator('[data-timeline-id="code-user-prompt"] .markdown-code-block')
    await expect(userBlock).toHaveAttribute('data-highlighted', 'true')
    await expect(userBlock.locator('.markdown-code-language')).toHaveText('Shell')

    // 3. One-click copy writes exact code without trailing newline and announces "Copied".
    await replyArticle.scrollIntoViewIfNeeded()
    const tsCopyButton = tsBlock.getByRole('button', { name: 'Copy TypeScript code' })
    const tsCopyStatus = tsBlock.locator('.markdown-code-copy-status')
    await tsCopyButton.click()
    await expect(tsCopyButton).toHaveAttribute('data-copied', '')
    await expect(tsCopyStatus).toHaveText(/Copied/)
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'copies')())).toEqual([tsCode])
    await fixture.waitForTimeout(200)
    await capture('01-code-blocks-copied-dark')

    // 4. Streaming -> complete transition preserves code block DOM identity and horizontal scroll.
    const streamingBlock = fixture.locator(
      '[data-timeline-id="code-streaming-reply"] .markdown-code-block',
    )
    await expect(streamingBlock).toHaveAttribute('data-highlighted', 'true')
    await streamingBlock.scrollIntoViewIfNeeded()
    const streamingMetrics = await streamingBlock
      .locator('.markdown-code-pre')
      .evaluate((element) => ({
        scrollWidth: element.scrollWidth,
        clientWidth: element.clientWidth,
      }))
    expect(streamingMetrics.scrollWidth).toBeGreaterThan(streamingMetrics.clientWidth)
    await streamingBlock.locator('.markdown-code-pre').evaluate((element) => {
      Reflect.set(element, '__cohortIdentity', 'preserved')
      element.scrollLeft = 40
    })
    streamingReply.status = 'complete'
    await update()
    await expect(streamingBlock).toHaveAttribute('data-highlighted', 'true')
    const preserved = await streamingBlock.locator('.markdown-code-pre').evaluate((element) => ({
      identity: Reflect.get(element, '__cohortIdentity'),
      scrollLeft: element.scrollLeft,
    }))
    expect(preserved.identity).toBe('preserved')
    expect(preserved.scrollLeft).toBeGreaterThan(0)

    // 5. Copy failure shows "Copy failed" without disabling the button, and retry succeeds.
    await fixture.evaluate(() =>
      Reflect.get(window.cohort, 'setCopyFailure')('Clipboard unavailable'),
    )
    const pyCopyButton = pyBlock.getByRole('button', { name: 'Copy Python code' })
    const pyCopyStatus = pyBlock.locator('.markdown-code-copy-status')
    await pyCopyButton.scrollIntoViewIfNeeded()
    await pyCopyButton.click()
    await expect(pyCopyButton).toHaveAttribute('data-failed', '')
    await expect(pyCopyButton).toBeEnabled()
    await expect(pyCopyStatus).toHaveText(/Copy failed/)

    await fixture.evaluate(() => Reflect.get(window.cohort, 'setCopyFailure')(null))
    await pyCopyButton.click()
    await expect(pyCopyButton).toHaveAttribute('data-copied', '')
    await expect(pyCopyStatus).toHaveText(/Copied/)
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'copies')())).toEqual([
      tsCode,
      pyCode,
    ])

    // 6. Light theme + narrow window + docked composer boundary verification.
    const layout = await fixture.evaluate(() => {
      const workArea = document.querySelector('.work-area')!.getBoundingClientRect()
      const scroll = document.querySelector('.conversation-scroll')!.getBoundingClientRect()
      const dock = document.querySelector('.conversation-dock')!.getBoundingClientRect()
      const composer = getComputedStyle(document.querySelector('.composer')!)
      const pill = getComputedStyle(document.querySelector('.composer-changes-pill')!)
      return {
        workAreaBottom: Math.round(workArea.bottom),
        scrollBottom: Math.round(scroll.bottom),
        dockTop: Math.round(dock.top),
        composerBg: composer.backgroundColor,
        composerBlur: composer.backdropFilter,
        pillBg: pill.backgroundColor,
        pillBlur: pill.backdropFilter,
      }
    })
    expect(layout.workAreaBottom).toBeLessThanOrEqual(layout.dockTop + 1)
    expect(Math.abs(layout.scrollBottom - layout.dockTop)).toBeLessThanOrEqual(1)
    expect(layout.composerBlur).toBe('blur(16px) saturate(1.4)')
    expect(layout.pillBlur).toBe('blur(16px) saturate(1.4)')
    expect(layout.composerBg).toContain('rgba(')
    expect(layout.pillBg).toContain('rgba(')

    await setAppearance(fixture, 'light')
    await expect(fixture.locator('html')).toHaveAttribute('data-theme', 'light')
    await replyArticle.scrollIntoViewIfNeeded()
    await tsCopyButton.click()
    await expect(tsCopyStatus).toHaveText(/Copied/)
    await fixture.waitForTimeout(200)
    await capture('02-code-blocks-copied-light')

    const nativeWindow = await application.browserWindow(fixture)
    await nativeWindow.evaluate((window) => window.setSize(900, 620))
    await nativeWindow.dispose()
    await waitForMinimumViewport(fixture)
    await replyArticle.scrollIntoViewIfNeeded()
    const narrowBounds = await fixture.evaluate(() => {
      const container = document.querySelector('.conversation')!.getBoundingClientRect()
      const block = document
        .querySelector('[data-timeline-id="code-streaming-reply"] .markdown-code-block')!
        .getBoundingClientRect()
      return { blockRight: block.right, containerRight: container.right }
    })
    expect(narrowBounds.blockRight).toBeLessThanOrEqual(narrowBounds.containerRight + 1)
    await capture('03-code-blocks-narrow-light')
  } finally {
    await fixture.close()
  }
})

test('Mermaid previews render locally after streaming and keep the original source available', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const topic = state.discussions[0]!
  topic.title = 'Preview a delivery workflow'

  const flowchart = [
    'flowchart LR',
    '  A["接收请求"] --> B["检查本地文件"]',
    '  B --> C["显示预览"]',
  ].join('\n')
  const sequence = [
    'sequenceDiagram',
    '  participant U as 用户',
    '  participant C as cohort',
    '  U->>C: 发送图表源码',
    '  C-->>U: 显示本地预览',
  ].join('\n')
  const fenced = (lead: string, source: string) => `${lead}\n\n\`\`\`mermaid\n${source}\n\`\`\``
  const reply: Message = {
    id: 'mermaid-reply',
    role: 'assistant',
    memberId: topic.memberId,
    content: fenced('Here is the local preview workflow:', flowchart),
    status: 'streaming',
    createdAt: 2,
  }
  topic.messages = [
    {
      id: 'mermaid-user',
      role: 'user',
      memberId: null,
      recipientId: topic.memberId,
      inputSource: 'user',
      content: 'Show me how cohort previews a Mermaid diagram.',
      status: 'complete',
      createdAt: 1,
    },
    reply,
  ]

  const fixture = await fixtureWindow(state)
  try {
    await setAppearance(fixture, 'dark')
    await expect(fixture.locator('html')).toHaveAttribute('data-theme', 'dark')
    const update = async () => {
      state.settings = (await fixture.evaluate(() => window.cohort.bootstrap())).settings
      await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
    }
    const block = fixture.locator('[data-timeline-id="mermaid-reply"] [data-language="mermaid"]')
    const source = block.locator('.markdown-code-source')
    const diagram = block.getByRole('img', { name: 'Mermaid diagram' })
    const diagramButton = block.getByRole('button', { name: 'Diagram', exact: true })
    const sourceButton = block.getByRole('button', { name: 'Source', exact: true })
    const capture = async (name: string, beforeScreenshot?: () => Promise<void>) => {
      await block.scrollIntoViewIfNeeded()
      const bounds = await block.boundingBox()
      const dock = await fixture.locator('.conversation-dock').boundingBox()
      expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(dock!.y + 1)
      await beforeScreenshot?.()
      await fixture.screenshot({
        path: test.info().outputPath(`${name}.png`),
        animations: 'disabled',
        scale: 'css',
      })
    }
    const diagramSource = async () => {
      await expect(diagram).toBeVisible()
      await expect
        .poll(() =>
          diagram.evaluate((image) => image instanceof HTMLImageElement && image.naturalWidth),
        )
        .toBeGreaterThan(0)
      const src = (await diagram.getAttribute('src'))!
      expect(src).toMatch(/^data:image\/svg\+xml,/)
      return decodeURIComponent(src.slice(src.indexOf(',') + 1))
    }

    await expect(source).toBeVisible()
    await expect(source).toHaveText(flowchart)
    await expect(diagramButton).toBeDisabled()
    await expect(diagram).toHaveCount(0)
    await capture('01-mermaid-streaming')

    reply.status = 'complete'
    await update()
    const darkSvg = await diagramSource()
    expect(darkSvg).toContain('检查本地文件')
    await expect(source).toBeHidden()
    await capture('02-mermaid-diagram-dark')

    const copy = block.getByRole('button', { name: 'Copy Mermaid source' })
    await copy.click()
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'copies')())).toEqual([
      flowchart,
    ])
    await sourceButton.press('Enter')
    await expect(sourceButton).toHaveAttribute('aria-pressed', 'true')
    await expect(source).toBeVisible()
    await expect(source).toHaveText(flowchart)
    await expect(diagram).toBeHidden()
    await capture('03-mermaid-source-copied', async () => {
      await copy.click()
      await expect(block.locator('.markdown-code-copy-status')).toHaveText(/Copied/)
    })
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'copies')())).toEqual([
      flowchart,
      flowchart,
    ])

    await diagramButton.press('Enter')
    await setAppearance(fixture, 'light')
    await expect(fixture.locator('html')).toHaveAttribute('data-theme', 'light')
    await expect.poll(diagramSource).not.toBe(darkSvg)
    await capture('04-mermaid-diagram-light')

    reply.content = fenced('The same workflow as a sequence diagram:', sequence)
    await update()
    const nativeWindow = await application.browserWindow(fixture)
    await nativeWindow.evaluate((window) => window.setSize(900, 620))
    await nativeWindow.dispose()
    await waitForMinimumViewport(fixture)
    expect(await diagramSource()).toContain('发送图表源码')
    const narrow = await block.evaluate((element) => {
      const image = element.querySelector('img')!
      const view = element.querySelector('.markdown-mermaid-diagram')!
      return { imageWidth: image.clientWidth, viewWidth: view.clientWidth }
    })
    expect(narrow.imageWidth).toBeLessThanOrEqual(narrow.viewWidth)
    await capture('05-mermaid-sequence-narrow')
  } finally {
    await fixture.close()
  }
})

test('Mermaid keeps invalid or oversized source and does not activate external diagram assets', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const personal = personalProject(join(directory, 'mermaid-instant'))
  state.personal = personal
  state.activeProjectId = null
  const topic = {
    ...state.discussions[0]!,
    projectId: personal.id,
    memberId: personal.team.members[0]!.id,
    title: 'Inspect a Mermaid preview error',
  }
  state.discussions = [topic]

  const invalid = 'flowchart LR\n  A[Missing closing bracket --> B'
  const oversized = 'flowchart LR\n  A --> B\n%% '.padEnd(16_001, 'x')
  const offline = [
    'flowchart LR',
    '  A@{ img: "https://mermaid-preview.invalid/icon.png", label: "Local preview" }',
    '  A --> B[Done]',
    '  click B "https://mermaid-preview.invalid/more"',
    '%% ',
  ]
    .join('\n')
    .padEnd(16_000, 'x')
  const reply: Message = {
    id: 'mermaid-errors',
    role: 'assistant',
    memberId: topic.memberId,
    content: `This diagram is incomplete:\n\n\`\`\`mermaid\n${invalid}\n\`\`\``,
    status: 'complete',
    createdAt: 1,
  }
  topic.messages = [reply]

  const fixture = await fixtureWindow(state)
  try {
    await fixture
      .getByRole('navigation', { name: 'Instant conversations', exact: true })
      .getByRole('button', { name: topic.title, exact: true })
      .click()
    const requests: string[] = []
    await fixture.route('https://mermaid-preview.invalid/**', (route) => {
      requests.push(route.request().url())
      return route.abort()
    })
    const update = async (source: string) => {
      reply.content = `Diagram preview:\n\n\`\`\`mermaid\n${source}\n\`\`\``
      await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
    }
    const block = fixture.locator('[data-timeline-id="mermaid-errors"] [data-language="mermaid"]')
    const source = block.locator('.markdown-code-source')
    await expect(
      block.getByText('Check the Mermaid syntax to preview this diagram. Showing source.'),
    ).toBeVisible()
    await expect(source).toBeVisible()
    await expect(source).toHaveText(invalid)
    await fixture.screenshot({
      path: test.info().outputPath('06-mermaid-syntax-fallback.png'),
      scale: 'css',
    })

    await update(oversized)
    await expect(block.getByText(/limited to 16,000 characters/)).toBeVisible()
    await expect(source).toHaveText(oversized)
    await expect(block.getByRole('img')).toHaveCount(0)

    await update(offline)
    const image = block.getByRole('img', { name: 'Mermaid diagram' })
    await expect(image).toBeVisible()
    await image.evaluate((element: HTMLImageElement) => element.decode())
    const src = (await image.getAttribute('src'))!
    expect(decodeURIComponent(src)).not.toContain('mermaid-preview.invalid')
    expect(requests).toEqual([])

    await update('flowchart LR\n  A[Check source] --> B[Render locally]')
    await expect
      .poll(async () => decodeURIComponent((await image.getAttribute('src')) ?? ''))
      .toContain('Check source')
    await image.evaluate((element: HTMLImageElement) => element.decode())
    await fixture.screenshot({
      path: test.info().outputPath('07-mermaid-instant-preview.png'),
      scale: 'css',
    })
  } finally {
    await fixture.close()
  }
})
