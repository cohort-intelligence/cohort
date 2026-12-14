import { afterEach, describe, expect, it, vi } from 'vitest'
import { SettingsStore } from '../../../src/main/storage/settings-store'
import { AppUpdateService } from '../../../src/main/updates/app-updates'
import { WorkspaceController } from '../../../src/main/workspace/workspace-controller'
import { COMMAND } from '../../../src/shared/command-types'
import { updateAppInfo } from '../../support/app-updates'
import { temporaryDirectory } from '../../support/project'

const checkedAt = Date.UTC(2026, 11, 13, 12)
const releaseUrl = `${updateAppInfo.releasesUrl}/tag/v0.2.0`
const downloadUrl = `${updateAppInfo.releasesUrl}/download/v0.2.0`
const installer = {
  name: 'Cohort-0.2.0-win-x64-Setup.exe',
  url: `${downloadUrl}/Cohort-0.2.0-win-x64-Setup.exe`,
  size: 1_048_576,
}
const checksumsUrl = `${downloadUrl}/SHA256SUMS.txt`

function releaseResponse(overrides: Record<string, unknown> = {}) {
  const tagName = typeof overrides.tag_name === 'string' ? overrides.tag_name : 'v0.2.0'
  const tagReleaseUrl = `${updateAppInfo.releasesUrl}/tag/${encodeURIComponent(tagName)}`
  const tagDownloadUrl = `${updateAppInfo.releasesUrl}/download/${encodeURIComponent(tagName)}`
  return Response.json({
    tag_name: tagName,
    name: ' Cohort 0.2.0 ',
    body: '# Changes',
    published_at: '2026-12-13T10:00:00Z',
    html_url: tagReleaseUrl,
    draft: false,
    prerelease: false,
    assets: [
      {
        name: installer.name,
        browser_download_url: `${tagDownloadUrl}/${installer.name}`,
        size: installer.size,
      },
      {
        name: 'SHA256SUMS.txt',
        browser_download_url: `${tagDownloadUrl}/SHA256SUMS.txt`,
        size: 128,
      },
    ],
    ...overrides,
  })
}

function delayedResponse() {
  let resolve!: (response: Response) => void
  let reject!: (error: Error) => void
  const promise = new Promise<Response>((fulfill, fail) => {
    resolve = fulfill
    reject = fail
  })
  return { promise, resolve, reject }
}

function setup() {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => releaseResponse())
  const diagnostic = vi.fn()
  const service = new AppUpdateService({
    info: updateAppInfo,
    fetch,
    now: () => checkedAt,
    onDiagnostic: diagnostic,
    timeoutMs: 2_000,
  })
  return { service, fetch, diagnostic }
}

describe('AppUpdateService', () => {
  afterEach(() => vi.useRealTimers())

  it('requests the latest GitHub release and offers the bounded notes, installer and checksums', async () => {
    const { service, fetch } = setup()
    const notes = '# Changes\n' + 'x'.repeat(63_990)
    fetch.mockResolvedValueOnce(releaseResponse({ body: `${notes}truncated` }))

    expect(await service.check()).toMatchObject({
      status: 'available',
      currentVersion: '0.1.0',
      checkedAt,
      error: null,
      latest: {
        version: '0.2.0',
        tagName: 'v0.2.0',
        name: 'Cohort 0.2.0',
        notes,
        publishedAt: '2026-12-13T10:00:00Z',
        releaseUrl,
        recommendedAsset: installer,
        checksumsUrl,
      },
    })
    expect(fetch).toHaveBeenCalledExactlyOnceWith(
      'https://api.github.com/repos/cohort-intelligence/cohort/releases/latest',
      expect.objectContaining({
        headers: {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'Cohort/0.1.0',
        },
        signal: expect.any(AbortSignal),
      }),
    )
  })

  it.each(['v0.1.0', 'v0.0.9'])('reports %s as up to date', async (tagName) => {
    const { service, fetch } = setup()
    fetch.mockResolvedValueOnce(releaseResponse({ tag_name: tagName }))
    expect(await service.check()).toMatchObject({
      status: 'up-to-date',
      latest: { tagName },
      checkedAt,
      error: null,
    })
  })

  it.each([
    ['draft', () => releaseResponse({ draft: true })],
    ['prerelease', () => releaseResponse({ prerelease: true, tag_name: 'v0.2.0-rc.1' })],
    ['HTTP 404', () => new Response(null, { status: 404 })],
  ] as const)('reports no published stable release on %s', async (_, response) => {
    const { service, fetch } = setup()
    fetch.mockResolvedValueOnce(response())
    expect(await service.check()).toMatchObject({
      status: 'up-to-date',
      latest: null,
      checkedAt,
      error: null,
    })
  })

  it.each([
    [
      403,
      { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(checkedAt / 1000) },
      {},
      `after ${new Date(checkedAt).toUTCString()}`,
    ],
    [403, {}, { message: 'You have exceeded a secondary rate limit.' }, 'later'],
    [429, {}, {}, 'later'],
  ] as const)(
    'reports an actionable rate-limit error on HTTP %s (%j)',
    async (status, headers, body, retry) => {
      const { service, fetch } = setup()
      fetch.mockResolvedValueOnce(Response.json(body, { status, headers }))
      expect(await service.check()).toMatchObject({
        status: 'error',
        error: `GitHub Releases rate limit reached. Try again ${retry} or open GitHub Releases.`,
      })
    },
  )

  it.each([
    'https://example.com/cohort-intelligence/cohort/releases/tag/v0.2.0',
    'https://github.com/cohort-intelligence/cohort-other/releases/tag/v0.2.0',
    'http://github.com/cohort-intelligence/cohort/releases/tag/v0.2.0',
    'https://github.com:8443/cohort-intelligence/cohort/releases/tag/v0.2.0',
    'https://github.com/cohort-intelligence/cohort/releases/tag/v0.1.0',
    'https://github.com/cohort-intelligence/cohort/issues/1',
  ])('rejects an untrusted or mismatched release URL: %s', async (html_url) => {
    const { service, fetch } = setup()
    fetch.mockResolvedValueOnce(releaseResponse({ html_url }))
    expect(await service.check()).toMatchObject({
      status: 'error',
      latest: null,
      error: 'GitHub Releases returned an untrusted release URL.',
    })
  })

  it('drops untrusted or cross-tag download URLs without discarding trusted assets or release URL', async () => {
    const { service, fetch } = setup()
    const fallback = {
      name: 'cohort-windows-amd64.exe',
      url: `${downloadUrl}/cohort-windows-amd64.exe`,
      size: 1024,
    }
    fetch.mockResolvedValueOnce(
      releaseResponse({
        assets: [
          {
            name: installer.name,
            browser_download_url: `${updateAppInfo.releasesUrl}/download/v0.1.0/${installer.name}`,
            size: installer.size,
          },
          {
            name: 'SHA256SUMS.txt',
            browser_download_url: `${downloadUrl}/other-file.txt`,
            size: 128,
          },
          { name: fallback.name, browser_download_url: fallback.url, size: fallback.size },
        ],
      }),
    )
    expect(await service.check()).toMatchObject({
      status: 'available',
      latest: { releaseUrl, recommendedAsset: fallback, checksumsUrl: null },
    })
  })

  it('reports unparseable release tags as an error manually and logs silently on startup', async () => {
    const { service, fetch, diagnostic } = setup()
    fetch.mockResolvedValueOnce(releaseResponse({ tag_name: 'nightly-2026' }))
    expect(await service.check({ silent: true })).toMatchObject({
      status: 'idle',
      latest: null,
      error: null,
    })
    expect(diagnostic).toHaveBeenCalledTimes(1)

    fetch.mockResolvedValueOnce(releaseResponse({ tag_name: 'nightly-2026' }))
    expect(await service.check()).toMatchObject({
      status: 'error',
      latest: null,
      error: 'Could not compare release version nightly-2026 with installed version 0.1.0.',
    })
  })

  it('rejects a response body over 512 KiB even without a Content-Length header', async () => {
    const { service, fetch } = setup()
    fetch.mockResolvedValueOnce(releaseResponse({ body: 'x'.repeat(512 * 1024 + 1) }))
    expect(await service.check()).toMatchObject({
      status: 'error',
      latest: null,
      error: 'The GitHub Releases response exceeded 512 KiB.',
    })
  })

  it('validates the release payload before offering the installer', async () => {
    const { service, fetch } = setup()
    fetch.mockResolvedValueOnce(releaseResponse({ draft: 'false' }))
    expect(await service.check()).toMatchObject({
      status: 'error',
      latest: null,
      error: 'GitHub Releases returned an invalid release.',
    })
  })

  it('reports a timed-out manual check and aborts the request', async () => {
    vi.useFakeTimers()
    const { service, fetch } = setup()
    fetch.mockImplementationOnce(() => new Promise(() => {}))
    const pending = service.check()
    await vi.advanceTimersByTimeAsync(2_000)
    expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
    expect(await pending).toMatchObject({
      status: 'error',
      error: expect.stringContaining('timed out'),
    })
  })

  it('diagnoses silent failures without losing a previous successful result or notifying listeners', async () => {
    const { service, fetch, diagnostic } = setup()
    const previous = await service.check()
    const notified = vi.fn()
    service.subscribe(notified)
    const offline = new Error('Network unavailable')
    fetch.mockRejectedValueOnce(offline)
    expect(await service.check({ silent: true })).toEqual(previous)
    expect(service.snapshot()).toEqual(previous)
    expect(notified).not.toHaveBeenCalled()
    expect(diagnostic).toHaveBeenCalledExactlyOnceWith('Could not check for updates.', offline)
  })

  it('coalesces silent and manual callers and surfaces the upgraded check failure', async () => {
    const { service, fetch, diagnostic } = setup()
    const response = delayedResponse()
    fetch.mockReturnValueOnce(response.promise)
    const notified = vi.fn()
    service.subscribe(notified)

    const startup = service.check({ silent: true })
    const background = service.check({ silent: true })
    expect(notified).not.toHaveBeenCalled()
    const manual = service.check({ silent: false })
    const secondManual = service.check()
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(notified).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ status: 'checking' }),
    )

    response.resolve(new Response(null, { status: 503 }))
    for (const result of await Promise.all([startup, background, manual, secondManual])) {
      expect(result).toMatchObject({ status: 'error', error: 'GitHub Releases returned HTTP 503.' })
    }
    expect(notified).toHaveBeenCalledTimes(2)
    expect(notified).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'error' }))
    expect(diagnostic).not.toHaveBeenCalled()
  })

  it.each([true, false])(
    'aborts immediately and suppresses late notifications on stop (silent: %s)',
    async (silent) => {
      const { service, fetch, diagnostic } = setup()
      const response = delayedResponse()
      fetch.mockReturnValueOnce(response.promise)
      const notified = vi.fn()
      service.subscribe(notified)
      const pending = service.check({ silent })
      const beforeStop = service.snapshot()
      notified.mockClear()

      service.stop()
      expect(fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(true)
      expect(await pending).toEqual(beforeStop)
      response.reject(new Error('Late network failure'))
      await service.check()
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(notified).not.toHaveBeenCalled()
      expect(diagnostic).not.toHaveBeenCalled()
    },
  )
})

describe('Updates through WorkspaceController', () => {
  const controllers: WorkspaceController[] = []

  afterEach(async () => {
    try {
      await Promise.all(controllers.splice(0).map((controller) => controller.shutdown()))
    } finally {
      vi.unstubAllEnvs()
    }
  })

  async function controller(service: AppUpdateService, directory = '') {
    const instance = new WorkspaceController(
      directory || (await temporaryDirectory()),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      service,
    )
    controllers.push(instance)
    return instance
  }

  it('starts a silent check without blocking initialization or counting as active work, then aborts on shutdown', async () => {
    vi.stubEnv('COHORT_DISABLE_UPDATE_CHECK', undefined)
    const { service, fetch, diagnostic } = setup()
    const aborted = vi.fn()
    fetch.mockImplementationOnce(async (_, init) => {
      const signal = init?.signal
      expect(signal).toBeDefined()
      return new Promise((_, reject) =>
        signal?.addEventListener(
          'abort',
          () => {
            aborted()
            reject(signal.reason)
          },
          { once: true },
        ),
      )
    })
    const instance = await controller(service)
    await instance.initialize()

    expect(fetch).toHaveBeenCalledTimes(1)
    expect(instance.snapshot()).toMatchObject({
      appInfo: updateAppInfo,
      update: { status: 'idle' },
    })
    expect(instance.hasActiveWork()).toBe(false)
    expect(aborted).not.toHaveBeenCalled()
    await instance.shutdown()
    expect(aborted).toHaveBeenCalledTimes(1)
    expect(diagnostic).not.toHaveBeenCalled()
  })

  it('persists the disabling command through reload and skips the startup request on restart', async () => {
    vi.stubEnv('COHORT_DISABLE_UPDATE_CHECK', '1')
    const directory = await temporaryDirectory()
    const initial = await controller(setup().service, directory)
    await initial.initialize()
    const preference = { checkForUpdatesOnStartup: false }
    const saved = await initial.command({ type: COMMAND.saveUpdateCheck, ...preference })
    expect(saved.settings?.global).toMatchObject(preference)
    const reloaded = await initial.command({ type: COMMAND.reloadSettings })
    expect(reloaded.settings?.global).toMatchObject(preference)
    await initial.shutdown()

    vi.stubEnv('COHORT_DISABLE_UPDATE_CHECK', undefined)
    const { service, fetch } = setup()
    const restored = await controller(service, directory)
    await restored.initialize()
    expect(restored.snapshot().settings?.global).toMatchObject(preference)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('honors the environment override for startup but publishes manual check results', async () => {
    vi.stubEnv('COHORT_DISABLE_UPDATE_CHECK', '1')
    const directory = await temporaryDirectory()
    await new SettingsStore(directory).updateGlobal((global) => ({
      ...global,
      checkForUpdatesOnStartup: true,
    }))
    const { service, fetch } = setup()
    const instance = await controller(service, directory)
    await instance.initialize()
    expect(fetch).not.toHaveBeenCalled()

    const statuses: (string | undefined)[] = []
    const unsubscribe = instance.subscribe((snapshot) => statuses.push(snapshot.update?.status))
    try {
      expect(await instance.checkForUpdates()).toMatchObject({
        appInfo: updateAppInfo,
        update: { status: 'available', latest: { version: '0.2.0', recommendedAsset: installer } },
      })
      expect(statuses).toEqual(['checking', 'available'])
      expect(fetch).toHaveBeenCalledTimes(1)
    } finally {
      unsubscribe()
    }
  })
})
