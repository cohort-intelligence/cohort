import { expect, test } from '@playwright/test'
import { setAppearance } from '../support/settings'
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
} from '../support/workspace-fixture'

setupWorkspaceSuite()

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
