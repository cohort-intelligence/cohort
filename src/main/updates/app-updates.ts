import { z } from 'zod'
import {
  compareSemver,
  httpsUrlSchema,
  initialUpdateState,
  releaseAssetSchema,
  selectPlatformAsset,
  UPDATE_STATUS,
  type AppInfo,
  type ReleaseAsset,
  type UpdateRelease,
  type UpdateState,
} from '../../shared/app-updates'
import { GITHUB_REPOSITORY } from '../../shared/brand'
import { readResponseBody } from '../network/response-body'

const MAX_RESPONSE_BYTES = 512 * 1024
const TIMEOUT_MESSAGE = 'The update check timed out. Try again or open GitHub Releases.'

// Validate the fields we use without depending on unrelated GitHub API metadata.
const githubReleaseSchema = z.object({
  tag_name: z.string().min(1),
  name: z.string().nullish(),
  body: z.string().nullish(),
  published_at: z.string().nullish(),
  html_url: z.string(),
  draft: z.boolean(),
  prerelease: z.boolean(),
  assets: z.array(
    z.object({
      name: releaseAssetSchema.shape.name,
      browser_download_url: z.unknown(),
      size: releaseAssetSchema.shape.size,
    }),
  ),
})

function readGithubBody(response: Response): Promise<Buffer> {
  return readResponseBody(response, MAX_RESPONSE_BYTES, {
    empty: 'GitHub Releases returned an empty response.',
    tooLarge: 'The GitHub Releases response exceeded 512 KiB.',
  })
}

function discardBody(response: Response): void {
  void response.body?.cancel().catch(() => {
    // The response body may already have been canceled by an abort.
  })
}

async function responseError(response: Response, signal: AbortSignal): Promise<Error> {
  const { status, headers } = response
  let rateLimited =
    status === 429 ||
    (status === 403 && (headers.get('x-ratelimit-remaining') === '0' || headers.has('retry-after')))
  if (status === 403 && !rateLimited) {
    // GitHub secondary rate limits may only be identified in the response message.
    try {
      const payload = JSON.parse((await readGithubBody(response)).toString('utf8')) as unknown
      const result = z.object({ message: z.string() }).safeParse(payload)
      rateLimited = result.success && /\brate limit\b/i.test(result.data.message)
    } catch {
      signal.throwIfAborted()
    }
  } else {
    discardBody(response)
  }
  if (!rateLimited) return new Error(`GitHub Releases returned HTTP ${status}.`)
  const seconds = headers.get('x-ratelimit-reset')
  const reset = seconds && /^[0-9]+$/.test(seconds) ? new Date(Number(seconds) * 1000) : null
  const retry = reset && Number.isFinite(reset.getTime()) ? `after ${reset.toUTCString()}` : 'later'
  return new Error(
    `GitHub Releases rate limit reached. Try again ${retry} or open GitHub Releases.`,
  )
}

interface AppUpdateServiceOptions {
  info: AppInfo
  owner?: string
  repo?: string
  apiBaseUrl?: string
  timeoutMs?: number
  fetch?: typeof fetch
  now?: () => number
  onDiagnostic?: (message: string, error?: unknown) => void
}

interface CheckContext {
  controller: AbortController
  timer: ReturnType<typeof setTimeout>
  silent: boolean
}

export class AppUpdateService {
  readonly info: AppInfo
  private readonly fetcher: typeof fetch
  private readonly now: () => number
  private readonly onDiagnostic?: AppUpdateServiceOptions['onDiagnostic']
  private readonly endpoint: string
  private readonly repositoryPath: string
  private readonly timeoutMs: number
  private readonly listeners = new Set<(state: UpdateState) => void>()
  private state: UpdateState
  private inFlight: { context: CheckContext; promise: Promise<UpdateState> } | null = null
  private stopped = false

  constructor({
    info,
    owner = GITHUB_REPOSITORY.owner,
    repo = GITHUB_REPOSITORY.repo,
    apiBaseUrl = 'https://api.github.com',
    timeoutMs = 15_000,
    fetch: fetcher = globalThis.fetch,
    now = Date.now,
    onDiagnostic,
  }: AppUpdateServiceOptions) {
    this.info = { ...info }
    this.fetcher = fetcher
    this.now = now
    this.onDiagnostic = onDiagnostic
    this.timeoutMs = timeoutMs
    this.endpoint = `${apiBaseUrl.replace(/\/+$/, '')}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases/latest`
    this.repositoryPath = `/${owner}/${repo}/`.toLowerCase()
    this.state = initialUpdateState(info.version)
  }

  snapshot(): UpdateState {
    return structuredClone(this.state)
  }

  subscribe(listener: (state: UpdateState) => void): () => void {
    if (!this.stopped) this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  check({ silent = false }: { silent?: boolean } = {}): Promise<UpdateState> {
    if (this.stopped) return Promise.resolve(this.snapshot())
    if (this.inFlight) {
      const { context, promise } = this.inFlight
      if (!silent && context.silent) {
        context.silent = false
        this.publishChecking()
      }
      return promise
    }

    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(new Error(TIMEOUT_MESSAGE)), this.timeoutMs)
    const context: CheckContext = { controller, timer, silent }
    const promise = this.runCheck(context)
    this.inFlight = { context, promise }
    if (!silent) this.publishChecking()
    return promise
  }

  stop(): void {
    this.stopped = true
    this.listeners.clear()
    if (this.inFlight) {
      const { controller, timer } = this.inFlight.context
      clearTimeout(timer)
      controller.abort()
    }
  }

  private publishChecking(): void {
    this.publish({ ...this.state, status: UPDATE_STATUS.checking, error: null })
  }

  private publish(state: UpdateState): void {
    if (this.stopped) return
    this.state = state
    for (const listener of this.listeners) {
      try {
        listener(this.snapshot())
      } catch (error) {
        this.diagnose('Update check subscriber failed.', error)
      }
    }
  }

  private diagnose(message: string, error: unknown): void {
    if (this.stopped) return
    try {
      this.onDiagnostic?.(message, error)
    } catch (diagnosticError) {
      console.error('Could not write an update check diagnostic:', diagnosticError)
    }
  }

  private async runCheck(context: CheckContext): Promise<UpdateState> {
    const { signal } = context.controller
    let onAbort: (() => void) | undefined
    const aborted = new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason)
      signal.addEventListener('abort', onAbort, { once: true })
    })
    let nextState: UpdateState | undefined
    let diagnostic: { error: unknown } | undefined
    try {
      const latest = await Promise.race([this.fetchLatest(signal), aborted])
      signal.throwIfAborted()
      let available = false
      if (latest) {
        const comparison = compareSemver(latest.version, this.info.version)
        if (comparison === null)
          throw new Error(
            `Could not compare release version ${latest.tagName} with installed version ${this.info.version}.`,
          )
        available = comparison === 1
      }
      nextState = {
        ...this.state,
        status: available ? UPDATE_STATUS.available : UPDATE_STATUS.upToDate,
        latest,
        checkedAt: this.now(),
        error: null,
      }
    } catch (error) {
      if (!this.stopped) {
        const cause = signal.aborted ? signal.reason : error
        if (context.silent) {
          diagnostic = { error: cause }
        } else {
          nextState = {
            ...this.state,
            status: UPDATE_STATUS.error,
            error:
              cause instanceof Error && cause.message
                ? cause.message.slice(0, 2000)
                : 'Could not check for updates. Try again or open GitHub Releases.',
          }
        }
      }
    } finally {
      clearTimeout(context.timer)
      if (onAbort) signal.removeEventListener('abort', onAbort)
      this.inFlight = null
    }
    if (nextState && !this.stopped) {
      this.publish(nextState)
      return structuredClone(nextState)
    }
    if (diagnostic) this.diagnose('Could not check for updates.', diagnostic.error)
    return this.snapshot()
  }

  private isRepositoryRoute(value: unknown, expectedSuffix: string): value is string {
    const parsed = httpsUrlSchema.safeParse(value)
    if (!parsed.success) return false
    const url = new URL(parsed.data)
    if (url.origin !== 'https://github.com' || url.search || url.hash) return false
    if (url.pathname.slice(0, this.repositoryPath.length).toLowerCase() !== this.repositoryPath)
      return false
    return url.pathname.slice(this.repositoryPath.length) === expectedSuffix
  }

  private async fetchLatest(signal: AbortSignal): Promise<UpdateRelease | null> {
    const response = await this.fetcher(this.endpoint, {
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': `${this.info.name}/${this.info.version}`,
      },
      signal,
    })
    if (signal.aborted || response.status === 404) {
      discardBody(response)
      signal.throwIfAborted()
      return null
    }
    if (!response.ok) throw await responseError(response, signal)
    const body = await readGithubBody(response)
    let payload: unknown
    try {
      payload = JSON.parse(body.toString('utf8'))
    } catch (error) {
      throw new Error('GitHub Releases returned invalid JSON.', { cause: error })
    }
    const result = githubReleaseSchema.safeParse(payload)
    if (!result.success)
      throw new Error('GitHub Releases returned an invalid release.', { cause: result.error })
    const release = result.data
    if (release.draft || release.prerelease) return null
    const encodedTag = encodeURIComponent(release.tag_name)
    if (!this.isRepositoryRoute(release.html_url, `releases/tag/${encodedTag}`))
      throw new Error('GitHub Releases returned an untrusted release URL.')
    const assets: ReleaseAsset[] = []
    for (const asset of release.assets) {
      if (
        this.isRepositoryRoute(
          asset.browser_download_url,
          `releases/download/${encodedTag}/${encodeURIComponent(asset.name)}`,
        )
      )
        assets.push({ name: asset.name, size: asset.size, url: asset.browser_download_url })
    }
    return {
      version: release.tag_name.replace(/^v(?=\d)/, ''),
      tagName: release.tag_name,
      name: release.name?.trim() || release.tag_name,
      notes: release.body?.slice(0, 64_000) ?? '',
      publishedAt: release.published_at ?? null,
      releaseUrl: release.html_url,
      recommendedAsset: selectPlatformAsset(assets, this.info.platform, this.info.arch),
      checksumsUrl: assets.find((asset) => asset.name === 'SHA256SUMS.txt')?.url ?? null,
    }
  }
}
