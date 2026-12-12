import { expect, test } from '@playwright/test'
import type { Message } from '../../src/shared/contracts'
import { setAppearance } from '../support/settings'
import {
  application,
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

    // 6. Light theme + narrow window + floating translucent composer verification.
    const translucent = await fixture.evaluate(() => {
      const workArea = document.querySelector('.work-area')!.getBoundingClientRect()
      const dock = document.querySelector('.conversation-dock')!.getBoundingClientRect()
      const composer = getComputedStyle(document.querySelector('.composer')!)
      const pill = getComputedStyle(document.querySelector('.composer-changes-pill')!)
      const body = document.querySelector('.workspace-body')!
      return {
        workAreaBottom: Math.round(workArea.bottom),
        dockBottom: Math.round(dock.bottom),
        dockHeight: parseFloat(
          getComputedStyle(body).getPropertyValue('--conversation-dock-height'),
        ),
        composerBg: composer.backgroundColor,
        composerBlur: composer.backdropFilter,
        pillBg: pill.backgroundColor,
        pillBlur: pill.backdropFilter,
      }
    })
    expect(translucent.workAreaBottom).toBeGreaterThanOrEqual(translucent.dockBottom - 1)
    expect(translucent.dockHeight).toBeGreaterThan(60)
    expect(translucent.composerBlur).toBe('blur(20px) saturate(1.35)')
    expect(translucent.pillBlur).toBe('blur(20px) saturate(1.35)')
    expect(translucent.composerBg).toContain('rgba(')
    expect(translucent.pillBg).toContain('rgba(')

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
