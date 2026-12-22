import { expect, test } from '@playwright/test'
import { mkdir, open, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { StoragePaths } from '../../src/main/storage/paths'
import { WorkspaceStore } from '../../src/main/workspace/store'
import { setAppearance } from '../support/settings'
import { addWorkspaceTool, setWorkspaceWidth } from '../support/workbench'
import {
  application,
  chooseComposerAttachment,
  page,
  fixtureImage,
  transferImage,
  interactionState,
  fixtureWindow,
  waitForMinimumViewport,
  setupWorkspaceSuite,
  newTopic,
  selectTopic,
  project,
  directory,
  data,
  launch,
} from '../support/workspace-fixture'

setupWorkspaceSuite()

async function writePreviewFixture(path: string, bytes: Buffer) {
  await writeFile(path, bytes)
  // Some Windows volumes update ctime on the first read-only open after creation.
  if (process.platform === 'win32') await (await open(path, 'r')).close()
}

test('local image links resize with both chat dimensions and reuse the right-side preview', async ({}, testInfo) => {
  await newTopic('Image preview')
  const base = await page.evaluate(() => window.cohort.bootstrap())
  const currentProject = base.projects.find((item) => item.id === base.activeProjectId)!
  const discussion = base.discussions.find((item) => item.title === 'Image preview')!
  const scope = {
    discussionId: discussion.id,
    sourceId: currentProject.workspace?.id ?? currentProject.id,
  }
  const filename = 'launch overview.png'
  const file = join(project, filename)
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 3840
    canvas.height = 2160
    const context = canvas.getContext('2d')!
    context.fillStyle = '#182a34'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.fillStyle = '#6bd6ba'
    context.fillRect(240, 240, 96, 1680)
    context.fillStyle = '#f1f5f4'
    context.font = 'bold 248px sans-serif'
    context.fillText('Launch overview', 460, 750)
    context.font = '112px monospace'
    context.fillText('3840 x 2160  |  DESIGN REVIEW', 464, 1050)
    context.fillStyle = '#39576a'
    context.fillRect(464, 1290, 2750, 360)
    context.fillStyle = '#6bd6ba'
    context.fillRect(464, 1290, 1800, 360)
    return canvas.toDataURL()
  })
  await writePreviewFixture(file, Buffer.from(dataUrl.split(',')[1]!, 'base64'))
  const local = pathToFileURL(file).href
  const preview = await page.evaluate(
    ({ scope, local }) =>
      window.cohort.readImagePreview(scope, { kind: 'file', path: local }, false),
    { scope, local },
  )
  if (!preview) throw new Error('The project image should have a thumbnail.')
  expect(preview).toEqual({ width: 3840, height: 2160, thumbnail: expect.any(String) })
  expect(
    await page.evaluate(
      ({ scope, filename }) =>
        window.cohort.readImagePreview(scope, { kind: 'file', path: filename }, false),
      { scope, filename },
    ),
  ).toEqual({ width: 3840, height: 2160, thumbnail: preview.thumbnail })
  const state = interactionState(base)
  const topic = state.discussions[0]!
  topic.messages = [
    {
      id: 'preview-image-message',
      role: 'assistant',
      memberId: topic.memberId,
      content: `Here is the launch overview.\n\n![Local overview](${local})\n\n[Local detail](${encodeURIComponent(filename)})`,
      createdAt: 1,
      status: 'complete',
    },
  ]
  const originalPreview = { ...preview, original: dataUrl }
  const fixture = await fixtureWindow(state, [], undefined, {
    imagePreviews: { [local]: originalPreview, [filename]: originalPreview },
  })
  try {
    await setWorkspaceWidth(fixture, 1350)
    await setAppearance(fixture, 'light')
    const localImage = fixture.getByRole('button', { name: 'Preview Local overview', exact: true })
    const detail = fixture.getByRole('button', { name: 'Preview Local detail', exact: true })
    const tileLayout = (button: Element) => {
      const thumbnail = button.querySelector('img')!.getBoundingClientRect()
      const message = button.closest('.markdown')!.getBoundingClientRect()
      const history = button.closest('.conversation-scroll')!.getBoundingClientRect()
      return {
        width: thumbnail.width,
        height: thumbnail.height,
        widthShare: thumbnail.width / message.width,
        heightShare: thumbnail.height / history.height,
        centerOffset: Math.abs(
          thumbnail.left + thumbnail.width / 2 - (message.left + message.width / 2),
        ),
      }
    }
    const thumbnail = localImage.locator('img')
    await expect(thumbnail).toBeVisible()
    const tile = await localImage.evaluate(tileLayout)
    expect(tile.heightShare).toBeCloseTo(0.35, 3)
    expect(tile.centerOffset).toBeLessThan(1)
    await expect
      .poll(() =>
        thumbnail.evaluate((image: HTMLImageElement) => [image.naturalWidth, image.naturalHeight]),
      )
      .toEqual([480, 270])
    await expect(localImage).toHaveText(filename)
    await expect(detail).toHaveText(filename)
    await fixture.screenshot({ path: testInfo.outputPath('01-height-limited-chat-light.png') })

    const normalSize = fixture.viewportSize()!
    await fixture.setViewportSize({ ...normalSize, height: 1100 })
    expect(await localImage.evaluate(tileLayout)).toMatchObject({ width: 480, height: 270 })
    await fixture.setViewportSize({ width: 900, height: 1100 })
    const narrow = await localImage.evaluate(tileLayout)
    expect(narrow.widthShare).toBeCloseTo(0.65, 3)
    expect(narrow.heightShare).toBeLessThan(0.35)
    expect(narrow.centerOffset).toBeLessThan(1)
    await fixture.screenshot({ path: testInfo.outputPath('02-width-limited-chat-light.png') })
    await fixture.setViewportSize(normalSize)

    await addWorkspaceTool(fixture, 'Files')
    const filter = fixture.getByRole('textbox', { name: 'Filter project files' })
    await filter.fill('feature')
    await localImage.press('Enter')
    const pane = fixture.getByRole('region', { name: 'Image preview', exact: true })
    const original = pane.getByRole('img', { name: 'Local overview' })
    await expect(pane).toContainText('3840 × 2160 px')
    await expect(pane.getByRole('button', { name: 'Fit', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect
      .poll(() => original.evaluate((image: HTMLImageElement) => image.naturalWidth))
      .toBe(3840)
    await expect(filter).toBeHidden()
    expect((await localImage.evaluate(tileLayout)).centerOffset).toBeLessThan(1)
    await fixture.screenshot({ path: testInfo.outputPath('03-right-preview-fit-light.png') })

    await setAppearance(fixture, 'dark')
    await pane.getByRole('button', { name: '100%', exact: true }).click()
    const viewport = pane.getByLabel('Image viewport')
    await expect
      .poll(() => viewport.evaluate((element) => element.scrollWidth > element.clientWidth))
      .toBe(true)
    expect((await original.boundingBox())?.width).toBe(3840)
    await fixture.screenshot({ path: testInfo.outputPath('04-right-preview-original-dark.png') })

    await viewport.hover()
    await fixture.mouse.wheel(0, -100)
    await expect.poll(async () => (await original.boundingBox())?.width).toBeGreaterThan(3840)
    await original.dispatchEvent('wheel', { deltaY: 60, ctrlKey: true })
    await expect.poll(async () => (await original.boundingBox())?.width).toBeLessThan(3840)
    await fixture.screenshot({ path: testInfo.outputPath('04b-zoom-dark.png') })
    const previous = pane.getByRole('button', { name: 'Previous image' })
    const next = pane.getByRole('button', { name: 'Next image' })
    await expect(previous).toBeDisabled()
    await next.click()
    await expect(pane.getByRole('img', { name: 'Local detail' })).toBeVisible()
    await expect(next).toBeDisabled()
    await expect(pane.getByRole('button', { name: 'Fit', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await previous.click()
    await expect(original).toBeVisible()
    await detail.click()
    await expect(pane).toHaveCount(1)
    await expect(pane.getByRole('img', { name: 'Local detail' })).toBeVisible()
    await expect(pane.getByRole('button', { name: 'Fit', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await fixture.setViewportSize({ width: 900, height: 620 })
    await waitForMinimumViewport(fixture)
    const back = fixture.getByRole('button', { name: 'Back to conversation', exact: true })
    await expect(back).toBeVisible()
    await expect(localImage).toBeHidden()
    await fixture.screenshot({ path: testInfo.outputPath('05-local-preview-compact-dark.png') })
    await back.click()
    await expect(detail).toBeFocused()
    await expect(pane).toHaveCount(0)
    const compact = await detail.evaluate(tileLayout)
    expect(compact.heightShare).toBeCloseTo(0.35, 3)
    expect(compact.height).toBeLessThan(tile.height)
    expect(compact.centerOffset).toBeLessThan(1)
    await fixture.screenshot({ path: testInfo.outputPath('06-short-chat-dark.png') })
    await setWorkspaceWidth(fixture, 1350)
    await addWorkspaceTool(fixture, 'Files')
    await expect(filter).toHaveValue('feature')
  } finally {
    await fixture.close()
  }
})

test('remote Markdown images render inline while regular image links stay links', async ({}, testInfo) => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const topic = state.discussions[1]!
  const image = 'https://images.example.test/artifact'
  const link = 'https://images.example.test/full-diagram.png'
  topic.messages = [
    {
      id: 'markdown-image-message',
      role: 'assistant',
      memberId: topic.memberId,
      content: `Here is the release overview.\n\n![Release diagram](${image})\n\n[Full diagram](${link})\n\n![HTTP image](http://images.example.test/image.png)`,
      createdAt: 1,
      status: 'complete',
    },
  ]
  const fixture = await fixtureWindow(state)
  try {
    const requests: string[] = []
    await fixture.route(/^https?:\/\/images\.example\.test\//, async (route) => {
      requests.push(route.request().url())
      await route.fulfill({
        contentType: 'image/svg+xml',
        body: `<svg xmlns="http://www.w3.org/2000/svg" width="360" height="132">
          <rect width="360" height="132" rx="8" fill="#1e343f"/>
          <text x="20" y="42" fill="#fff" font-family="sans-serif" font-size="18">Release overview</text>
          <rect x="20" y="62" width="320" height="12" rx="3" fill="#a4d9c6"/>
          <rect x="20" y="88" width="216" height="12" rx="3" fill="#5a7788"/>
        </svg>`,
      })
    })
    await setAppearance(fixture, 'light')
    await fixture
      .getByRole('navigation', { name: 'Project discussions' })
      .getByRole('button', { name: topic.title, exact: true })
      .click()

    const inline = fixture.locator('.markdown').getByRole('img', { name: 'Release diagram' })
    const external = fixture.getByRole('button', { name: 'Full diagram', exact: true })
    const commands = () => fixture.evaluate(() => Reflect.get(window.cohort, 'commands')())
    await expect(inline).toHaveAttribute('src', image)
    await expect.poll(() => inline.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(360)
    await expect(external).toBeVisible()
    await expect(fixture.getByText('HTTP image', { exact: true })).toBeVisible()
    await expect(fixture.locator('.markdown .conversation-image')).toHaveCount(0)
    await fixture.screenshot({ path: testInfo.outputPath('01-remote-markdown-light.png') })

    await setAppearance(fixture, 'dark')
    await fixture.setViewportSize({ width: 900, height: 620 })
    await expect(inline).toBeInViewport()
    await fixture.screenshot({ path: testInfo.outputPath('02-remote-markdown-compact-dark.png') })
    await external.click()
    expect(await commands()).toContainEqual({ type: 'open-url', url: link })
    expect(await commands()).not.toContainEqual(expect.objectContaining({ type: 'read-image' }))
    expect(requests).toEqual([image])
    await expect(fixture.getByRole('region', { name: 'Image preview', exact: true })).toHaveCount(0)
  } finally {
    await fixture.close()
  }
})

test('composer links are validated, scoped, retained on failure and opened only on request', async ({}, testInfo) => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const fixture = await fixtureWindow(state, [], undefined, { retainSnapshot: true })
  const reference = 'https://example.com/pull/42?tab=files#changes'
  const extra = `https://example.org/design?reference=${'sample-'.repeat(100)}`
  try {
    const trigger = fixture.getByRole('button', { name: 'Add attachment', exact: true })
    const menu = fixture.getByRole('dialog', { name: 'Add attachments', exact: true })
    const editor = fixture.getByRole('dialog', { name: 'Add link', exact: true })
    const address = editor.getByRole('textbox', { name: 'HTTPS URL', exact: true })
    const linkChoice = menu.getByRole('button', { name: 'Link', exact: true })
    const links = fixture.getByRole('group', { name: 'Attached links', exact: true })
    const send = fixture.getByRole('button', { name: 'Send message', exact: true })
    const message = fixture.getByRole('textbox', { name: 'Message', exact: true })
    const commands = () => fixture.evaluate(() => Reflect.get(window.cohort, 'commands')())
    const openEditor = async () => {
      await trigger.click()
      await linkChoice.click()
      await expect(address).toBeFocused()
    }

    await setAppearance(fixture, 'light')
    await expect(fixture.getByRole('button', { name: 'Images', exact: true })).toHaveCount(0)
    await trigger.press('Enter')
    await expect(menu.getByRole('button', { name: 'Context files', exact: true })).toBeFocused()
    await expect(menu.getByRole('button', { name: 'Images', exact: true })).toBeVisible()
    await fixture.screenshot({
      path: testInfo.outputPath('composer-attachments-light.png'),
      animations: 'disabled',
    })
    await linkChoice.click()
    await address.press('Escape')
    await expect(editor).toBeHidden()
    await expect(trigger).toBeFocused()

    await openEditor()
    await address.fill('http://example.com/unsafe')
    await address.press('Enter')
    await expect(editor.getByRole('alert')).toContainText('valid HTTPS URL')
    await expect(address).toHaveValue('http://example.com/unsafe')
    await expect(send).toBeDisabled()
    await address.fill(reference)
    await address.press('Enter')
    await expect(links).toContainText(reference)
    const nativeWindow = await application.browserWindow(fixture)
    await nativeWindow.evaluate((window) => window.setSize(900, 620))
    await waitForMinimumViewport(fixture)
    await setAppearance(fixture, 'dark')
    await openEditor()
    await address.fill(reference)
    await expect(editor).toBeInViewport({ ratio: 1 })
    await expect
      .poll(() => fixture.evaluate(() => document.documentElement.scrollWidth - innerWidth))
      .toBe(0)
    await fixture.screenshot({
      path: testInfo.outputPath('composer-link-dark.png'),
      animations: 'disabled',
    })
    await address.press('Enter')
    await expect(editor.getByRole('alert')).toContainText('already attached')
    await address.fill(extra)
    await address.press('Enter')
    await expect
      .poll(() =>
        links
          .getByText(extra, { exact: true })
          .evaluate((label) => label.scrollWidth > label.clientWidth),
      )
      .toBe(true)
    await links.getByRole('button', { name: `Remove link ${extra}`, exact: true }).click()
    await expect(links).not.toContainText(extra)

    await fixture.getByRole('tab', { name: 'Reviewer', exact: true }).click()
    await expect(links).toHaveCount(0)
    await fixture.getByRole('tab', { name: 'Coordinator', exact: true }).click()
    await expect(links).toContainText(reference)
    await expect(message).toHaveValue('')
    await expect(send).toBeEnabled()
    await fixture.evaluate(() => {
      Reflect.get(window.cohort, 'setSendBlocked')(true)
      Reflect.get(window.cohort, 'setSendError')('Link send rejected')
    })
    await send.click()
    const preview = fixture
      .locator('article[data-sending]')
      .getByRole('button', { name: reference, exact: true })
    await expect(preview).toBeVisible()
    await expect(links).toHaveCount(0)
    await fixture.evaluate(() => Reflect.get(window.cohort, 'setSendBlocked')(false))
    await expect(fixture.getByRole('alert')).toContainText('Link send rejected')
    await expect(preview).toHaveCount(0)
    await expect(links).toContainText(reference)

    await fixture.reload()
    await expect(links).toContainText(reference)
    await send.click()
    await expect(links).toHaveCount(0)
    const storedLink = fixture
      .locator('.conversation-scroll')
      .getByRole('button', { name: reference, exact: true })
    await expect(storedLink).toBeVisible()
    expect(await commands()).toEqual([
      expect.objectContaining({ type: 'send', content: `<${reference}>` }),
    ])
    await storedLink.click()
    expect(await commands()).toContainEqual({ type: 'open-url', url: reference })
  } finally {
    await fixture.close()
  }
})

test('UX image attachments support native multiselect, previews and image-only sends with retained drafts', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const screenshot = fixtureImage('a', 'screenshot.png')
  const design = fixtureImage('b', 'design.png')
  const fixture = await fixtureWindow(state, [], undefined, {
    retainSnapshot: true,
    attachments: [screenshot, design],
  })
  try {
    await fixture.evaluate(
      (attachments) => Reflect.get(window.cohort, 'setFileSelection')({ paths: [], attachments }),
      [screenshot.attachment, design.attachment],
    )
    await chooseComposerAttachment(fixture, 'Images')
    const draftImages = fixture.locator('.composer .attachment-item.image')
    await expect(draftImages).toHaveCount(2)
    await fixture.getByRole('button', { name: 'Preview screenshot.png', exact: true }).click()
    const preview = fixture.getByRole('dialog', { name: 'Preview screenshot.png', exact: true })
    await expect(preview).toBeVisible()
    await expect
      .poll(() =>
        preview.getByRole('img').evaluate((image) => (image as HTMLImageElement).naturalWidth),
      )
      .toBe(1)
    await fixture.keyboard.press('Escape')
    await fixture.getByRole('button', { name: 'Remove attachment design.png', exact: true }).click()
    await expect(draftImages).toHaveCount(1)
    const send = fixture.getByRole('button', { name: 'Send message', exact: true })
    await expect(send).toBeEnabled()
    await fixture.evaluate(() => Reflect.get(window.cohort, 'setSendError')('Image send rejected'))
    await send.click()
    await expect(fixture.getByRole('alert')).toContainText('Image send rejected')
    await expect(draftImages).toHaveCount(1)
    await fixture.reload()
    await expect(draftImages).toHaveCount(1)
    await expect(fixture.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('')
    await send.click()
    await expect(draftImages).toHaveCount(0)
    const stored = await fixture.evaluate(() => window.cohort.bootstrap())
    expect(stored.discussions[0]!.messages.at(-1)).toMatchObject({
      content: '',
      attachments: [screenshot.attachment],
    })
    await expect(
      fixture
        .locator('.conversation-scroll')
        .getByRole('button', { name: 'Preview screenshot.png', exact: true }),
    ).toBeVisible()
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([
      expect.objectContaining({
        type: 'send',
        content: '',
        attachmentIds: [screenshot.attachment.id],
      }),
    ])
  } finally {
    await fixture.close()
  }
})

test('UX image input accepts paste and drop and isolates late imports and recipient drafts', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const chosen = fixtureImage('a', 'chosen.png')
  const fixture = await fixtureWindow(state, [], undefined, {
    retainSnapshot: true,
    attachments: [chosen],
  })
  try {
    const draftImages = fixture.locator('.composer .attachment-item.image')
    const message = fixture.getByRole('textbox', { name: 'Message', exact: true })
    const pastedNormally = await message.evaluate((element) => {
      const transfer = new DataTransfer()
      transfer.setData('text/plain', 'Ordinary pasted text')
      return element.dispatchEvent(
        new ClipboardEvent('paste', {
          clipboardData: transfer,
          bubbles: true,
          cancelable: true,
        }),
      )
    })
    expect(pastedNormally).toBe(true)
    await transferImage(fixture, 'paste', 'pasted.png')
    await expect(draftImages).toHaveCount(1)
    await transferImage(fixture, 'drop', 'dropped.png')
    await expect(draftImages).toHaveCount(2)
    await transferImage(fixture, 'drop', 'unsupported.gif', 'image/gif')
    await expect(fixture.locator('.composer').getByRole('alert')).toContainText(
      'not a supported image',
    )
    await expect(draftImages).toHaveCount(2)
    await fixture.evaluate((attachment) => {
      Reflect.get(window.cohort, 'setFileSelection')({ paths: [], attachments: [attachment] })
      Reflect.get(window.cohort, 'setChooseBlocked')(true)
    }, chosen.attachment)
    await chooseComposerAttachment(fixture, 'Images')
    await expect(fixture.locator('.composer').getByRole('status')).toContainText('Preparing images')
    await fixture.getByRole('tab', { name: 'Reviewer', exact: true }).click()
    await expect(draftImages).toHaveCount(0)
    await fixture.evaluate(() => Reflect.get(window.cohort, 'setChooseBlocked')(false))
    await expect(draftImages).toHaveCount(0)
    await transferImage(fixture, 'paste', 'reviewer.png')
    await expect(draftImages).toHaveCount(1)
    await fixture.getByRole('tab', { name: 'Coordinator', exact: true }).click()
    await expect(draftImages).toHaveCount(3)
    await fixture
      .getByRole('navigation', { name: 'Project discussions' })
      .getByRole('button', { name: 'Running UX topic', exact: true })
      .click()
    await expect(draftImages).toHaveCount(0)
    await fixture
      .getByRole('navigation', { name: 'Project discussions' })
      .getByRole('button', { name: 'Current UX topic', exact: true })
      .click()
    await fixture.getByRole('tab', { name: 'Coordinator', exact: true }).click()
    await expect(draftImages).toHaveCount(3)
    await fixture.reload()
    await expect(draftImages).toHaveCount(3)
    await fixture.getByRole('tab', { name: 'Reviewer', exact: true }).click()
    await expect(draftImages).toHaveCount(1)
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([])
  } finally {
    await fixture.close()
  }
})

test('UX image input keeps attachment overflow scrollable and send controls visible at minimum size', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const images = Array.from({ length: 20 }, (_, index) => {
    const image = fixtureImage('a', `screen-${index}.png`)
    image.attachment.id = index.toString(16).padStart(64, '0')
    return image
  })
  const fixture = await fixtureWindow(state, [], undefined, { attachments: images })
  try {
    const nativeWindow = await application.browserWindow(fixture)
    await nativeWindow.evaluate((window) => window.setSize(900, 620))
    await waitForMinimumViewport(fixture)
    await fixture.evaluate(
      (attachments) => Reflect.get(window.cohort, 'setFileSelection')({ paths: [], attachments }),
      images.map((image) => image.attachment),
    )
    await chooseComposerAttachment(fixture, 'Images')
    await expect(fixture.locator('.composer .attachment-item.image')).toHaveCount(20)
    const bounds = await fixture.locator('.composer > .attachment-list').evaluate((element) => ({
      height: element.clientHeight,
      contentHeight: element.scrollHeight,
    }))
    expect(bounds.height).toBeLessThanOrEqual(176)
    expect(bounds.contentHeight).toBeGreaterThan(bounds.height)
    const send = fixture.getByRole('button', { name: 'Send message', exact: true })
    await expect(send).toBeEnabled()
    const sendBounds = await send.boundingBox()
    expect(sendBounds!.y + sendBounds!.height).toBeLessThanOrEqual(
      await fixture.evaluate(() => innerHeight),
    )
    await expect(fixture.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible()
  } finally {
    await fixture.close()
  }
})

test('UX conversational goal images persist and follow model capability checks and Coordinator sends', async () => {
  const state = interactionState(await page.evaluate(() => window.cohort.bootstrap()))
  const source = state.projects[0]!
  source.team.members[0]!.model = 'text-only'
  state.connection.models = [{ id: 'text-only', name: 'Text only', supportsVision: false }]
  const screenshot = fixtureImage('a', 'goal.png')
  const omitted = fixtureImage('b', 'not-in-goal.png')
  const fixture = await fixtureWindow(state, [], undefined, {
    retainSnapshot: true,
    attachments: [screenshot, omitted],
  })
  try {
    await fixture.evaluate(
      (attachments) => Reflect.get(window.cohort, 'setFileSelection')({ paths: [], attachments }),
      [screenshot.attachment, omitted.attachment],
    )
    await chooseComposerAttachment(fixture, 'Images')
    await expect(fixture.locator('.composer .attachment-item.image')).toHaveCount(2)
    await fixture
      .getByRole('textbox', { name: 'Message', exact: true })
      .fill('Implement this screenshot')
    await expect(fixture.getByRole('button', { name: 'Send message', exact: true })).toBeDisabled()
    await expect(
      fixture
        .locator('.composer')
        .getByRole('alert')
        .filter({ hasText: 'does not support images' }),
    ).toBeVisible()
    await fixture.reload()
    const composer = fixture.locator('.composer')
    await expect(
      composer.getByRole('button', { name: 'Preview goal.png', exact: true }),
    ).toBeVisible()
    await expect(fixture.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
      'Implement this screenshot',
    )
    const current = await fixture.evaluate(() => window.cohort.bootstrap())
    current.connection.models[0]!.supportsVision = true
    await fixture.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), current)
    await composer
      .getByRole('button', { name: 'Remove attachment not-in-goal.png', exact: true })
      .click()
    await fixture.getByRole('button', { name: 'Send message', exact: true }).click()
    expect(await fixture.evaluate(() => Reflect.get(window.cohort, 'commands')())).toEqual([
      expect.objectContaining({
        type: 'send',
        memberId: source.team.members[0]!.id,
        attachmentIds: [screenshot.attachment.id],
        content: 'Implement this screenshot',
      }),
    ])
    await expect(fixture.locator('.composer .attachment-item.image')).toHaveCount(0)
    const sent = await fixture.evaluate(() => window.cohort.bootstrap())
    expect(sent.discussions[0]!.messages.at(-1)!.attachments).toEqual([screenshot.attachment])
  } finally {
    await fixture.close()
  }
})

test('discussion screenshots get thumbnails and other local images open in one click', async ({}, testInfo) => {
  const title = 'External image preview'
  await newTopic(title)
  const path = join(directory, 'sample screenshot.png')
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 800
    canvas.height = 450
    const context = canvas.getContext('2d')!
    context.fillStyle = '#172d38'
    context.fillRect(0, 0, 800, 450)
    context.fillStyle = '#9bdbc5'
    context.fillRect(40, 40, 8, 370)
    context.font = '44px sans-serif'
    context.fillText('Sample screenshot', 90, 240)
    return canvas.toDataURL()
  })
  const bytes = Buffer.from(image.split(',')[1]!, 'base64')
  await writePreviewFixture(path, bytes)

  await application.close()
  const store = new WorkspaceStore(data)
  const state = await store.load()
  const discussion = state.discussions.find((item) => item.title === title)!
  const scratch = new StoragePaths(data).discussionScratch(discussion.projectId, discussion.id)
  await mkdir(scratch, { recursive: true })
  const screenshot = join(scratch, 'discussion screenshot.png')
  await writePreviewFixture(screenshot, bytes)
  discussion.messages.push({
    id: 'outside-image-message',
    role: 'assistant',
    memberId: discussion.memberId,
    content: `![Discussion screenshot](${pathToFileURL(screenshot).href})\n\n![Sample screenshot](${pathToFileURL(path).href})`,
    createdAt: Date.now(),
    status: 'complete',
  })
  await store.save(state)
  await launch()

  await selectTopic(title)
  await setWorkspaceWidth(page, 1280)
  await setAppearance(page, 'light')
  const card = page.getByRole('button', { name: 'Preview Sample screenshot', exact: true })
  const pane = page.getByRole('region', { name: 'Image preview', exact: true })
  const generated = page.getByRole('button', { name: 'Preview Discussion screenshot' })
  await generated.scrollIntoViewIfNeeded()
  await expect(generated.locator('img')).toBeVisible()
  await expect
    .poll(() => generated.locator('img').evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(480)
  await card.scrollIntoViewIfNeeded()
  await expect(card).toContainText('Open local image')
  await expect(card).toHaveAttribute('title', pathToFileURL(path).href)
  await expect(card.locator('img')).toHaveCount(0)
  await expect(page.locator('.conversation-image .error')).toHaveCount(0)
  await page.screenshot({ path: testInfo.outputPath('01-local-images-light.png') })

  await card.dispatchEvent('click')
  await expect(pane).toHaveCount(0)
  await card.press('Enter')
  await expect(pane.getByRole('img', { name: 'Sample screenshot' })).toHaveAttribute('src', image)
  await expect(pane).toContainText('800 × 450 px')
  await expect(card.locator('img')).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('02-local-image-workbench-light.png') })

  await setAppearance(page, 'dark')
  await page.setViewportSize({ width: 900, height: 620 })
  await waitForMinimumViewport(page)
  const back = page.getByRole('button', { name: 'Back to conversation', exact: true })
  await expect(back).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath('03-local-image-compact-dark.png') })
  await back.click()
  await expect(card).toBeFocused()
  await expect(pane).toHaveCount(0)
})
