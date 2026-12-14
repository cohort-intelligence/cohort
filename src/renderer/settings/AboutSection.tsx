import { Check, Copy, Download, ExternalLink, RefreshCw } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  formatDiagnosticsSummary,
  httpsUrlSchema,
  UPDATE_STATUS,
  type AppInfo,
  type UpdateState,
} from '../../shared/app-updates'
import { BRAND, PRODUCT_LINKS } from '../../shared/brand'
import { errorMessage } from '../../shared/contracts'
import { BrandMark } from '../components/BrandMark'

export interface AboutSectionProps {
  appInfo?: AppInfo
  update?: UpdateState
  checkForUpdatesOnStartup: boolean
  globalError?: string | null
  busy: boolean
  onCheckForUpdates(): Promise<void>
  onToggleCheckOnStartup(enabled: boolean): Promise<boolean>
}

function formatVersion(version: string): string {
  return `v${version.replace(/^v/i, '')}`
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

function formatPublishDate(value: string | null): string | null {
  if (!value) return null
  const parsed = Date.parse(value)
  if (Number.isNaN(parsed)) return null
  return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(parsed)
}

function formatCheckedAt(timestamp: number | null): string | null {
  if (timestamp === null || !Number.isFinite(timestamp)) return null
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  }).format(timestamp)
}

export function AboutSection({
  appInfo,
  update,
  checkForUpdatesOnStartup,
  globalError,
  busy,
  onCheckForUpdates,
  onToggleCheckOnStartup,
}: AboutSectionProps) {
  const [checkingLocal, setCheckingLocal] = useState(false)
  const [checkError, setCheckError] = useState<string | null>(null)
  const [pendingStartup, setPendingStartup] = useState<boolean | null>(null)
  const [startupError, setStartupError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [copyError, setCopyError] = useState<string | null>(null)
  const [linkError, setLinkError] = useState<string | null>(null)
  const copyTimer = useRef<number | null>(null)

  useEffect(
    () => () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
    },
    [],
  )

  const openExternal = useCallback(async (url: string): Promise<void> => {
    setLinkError(null)
    try {
      await window.cohort.openExternal(url)
    } catch (failure) {
      setLinkError(errorMessage(failure))
    }
  }, [])

  const markdownComponents = useMemo<Components>(
    () => ({
      a: ({ href, children }) => {
        const safeHref = href && httpsUrlSchema.safeParse(href).success ? href : null
        if (!safeHref) return <span>{children}</span>
        return (
          <a
            href={safeHref}
            className="text-link"
            onClick={(event) => {
              event.preventDefault()
              void openExternal(safeHref)
            }}
          >
            {children}
          </a>
        )
      },
    }),
    [openExternal],
  )

  const name = appInfo?.name ?? BRAND.displayName
  const rawVersion = appInfo?.version ?? update?.currentVersion ?? ''
  const versionLabel = rawVersion ? formatVersion(rawVersion) : null
  const license = appInfo?.license ?? PRODUCT_LINKS.license
  const repositoryUrl = appInfo?.repositoryUrl ?? PRODUCT_LINKS.repositoryUrl
  const releasesUrl = appInfo?.releasesUrl ?? PRODUCT_LINKS.releasesUrl
  const issuesUrl = appInfo?.issuesUrl ?? PRODUCT_LINKS.issuesUrl
  const licenseUrl = appInfo?.licenseUrl ?? PRODUCT_LINKS.licenseUrl

  const status = update?.status ?? UPDATE_STATUS.idle
  const checking = checkingLocal || status === UPDATE_STATUS.checking
  const latest = update?.latest ?? null
  const publishedDate = latest ? formatPublishDate(latest.publishedAt) : null
  const checkedAt = update ? formatCheckedAt(update.checkedAt) : null
  const updateAvailable = !checking && status === UPDATE_STATUS.available && latest !== null
  const releaseNotes = useMemo(() => {
    const text = latest?.notes
    if (!text?.trim()) return null
    return (
      <div className="about-release-notes" tabIndex={0} aria-label="Release notes">
        <div className="markdown">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={markdownComponents}>
            {text}
          </ReactMarkdown>
        </div>
      </div>
    )
  }, [latest?.notes, markdownComponents])
  const displayedCheckError =
    checkError ??
    (!checking && status === UPDATE_STATUS.error
      ? (update?.error ?? 'Could not check for updates.')
      : null)
  const savingStartup = pendingStartup !== null

  const handleCheckForUpdates = async (): Promise<void> => {
    if (checking || busy) return
    setCheckError(null)
    setCheckingLocal(true)
    try {
      await onCheckForUpdates()
    } catch (failure) {
      setCheckError(errorMessage(failure))
    } finally {
      setCheckingLocal(false)
    }
  }

  const handleToggleStartup = async (enabled: boolean): Promise<void> => {
    if (savingStartup || busy || globalError) return
    setStartupError(null)
    setPendingStartup(enabled)
    try {
      const saved = await onToggleCheckOnStartup(enabled)
      if (!saved) setStartupError('Could not save startup update preference.')
    } catch (failure) {
      setStartupError(errorMessage(failure))
    } finally {
      setPendingStartup(null)
    }
  }

  const handleCopyDiagnostics = async (): Promise<void> => {
    if (!appInfo) return
    setCopyError(null)
    try {
      await window.cohort.copy(formatDiagnosticsSummary(appInfo))
      setCopied(true)
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
      copyTimer.current = window.setTimeout(() => {
        copyTimer.current = null
        setCopied(false)
      }, 2000)
    } catch (failure) {
      setCopied(false)
      setCopyError(errorMessage(failure))
    }
  }

  return (
    <div className="about-section">
      <h2>About</h2>
      <div className="about-header">
        <span className="about-brand-icon" aria-hidden="true">
          <BrandMark symbol />
        </span>
        <div className="about-header-info">
          <div className="about-title-row">
            <strong className="about-name">{name}</strong>
            {versionLabel && <span className="about-version mono">{versionLabel}</span>}
            {appInfo?.packaged === false && <span className="about-badge">Dev</span>}
          </div>
          <p className="about-tagline">{PRODUCT_LINKS.tagline}</p>
          <p className="about-meta">License: {license}</p>
        </div>
      </div>

      <div className="setting-item">
        <h3>Updates</h3>
        <div className={updateAvailable ? 'about-update-card' : undefined}>
          <div role="status">
            {checking && <p className="muted">Checking for updates...</p>}
            {updateAvailable && (
              <div className="about-update-heading">
                <strong>Update available: {formatVersion(latest.version)}</strong>
                {publishedDate && <span className="muted">{publishedDate}</span>}
              </div>
            )}
            {!checking && status === UPDATE_STATUS.upToDate && (
              <p className="muted">
                {name} is up to date.{latest === null ? ' No published releases yet.' : ''}
                {checkedAt ? ` Last checked ${checkedAt}.` : ''}
              </p>
            )}
          </div>
          {updateAvailable && releaseNotes}
        </div>
        {!checking && status === UPDATE_STATUS.idle && !displayedCheckError && (
          <p className="muted">Check GitHub Releases for new versions.</p>
        )}
        {displayedCheckError && (
          <p className="error" role="alert">
            {displayedCheckError}
          </p>
        )}

        <div className="about-actions">
          <button
            type="button"
            disabled={checking || busy}
            onClick={() => void handleCheckForUpdates()}
          >
            <RefreshCw size={14} aria-hidden="true" />
            Check for updates
          </button>
          {updateAvailable && latest.recommendedAsset && (
            <button
              type="button"
              className="primary"
              onClick={() => void openExternal(latest.recommendedAsset!.url)}
            >
              <Download size={14} aria-hidden="true" />
              Download {latest.recommendedAsset.name} ({formatBytes(latest.recommendedAsset.size)})
            </button>
          )}
          {updateAvailable && (
            <button type="button" onClick={() => void openExternal(latest.releaseUrl)}>
              <ExternalLink size={14} aria-hidden="true" />
              View release on GitHub
            </button>
          )}
          {updateAvailable && latest.checksumsUrl && (
            <button type="button" onClick={() => void openExternal(latest.checksumsUrl!)}>
              SHA-256 checksums
            </button>
          )}
        </div>

        <label className="checkbox about-startup-toggle">
          <input
            type="checkbox"
            checked={pendingStartup ?? checkForUpdatesOnStartup}
            disabled={Boolean(globalError) || savingStartup || busy}
            onChange={(event) => void handleToggleStartup(event.currentTarget.checked)}
          />
          Check for updates on startup
        </label>
        {savingStartup && (
          <p className="setting-hint muted" role="status">
            Saving...
          </p>
        )}
        {startupError && (
          <p className="error" role="alert">
            {startupError}
          </p>
        )}
      </div>

      {appInfo && (
        <div className="setting-item">
          <h3>Environment</h3>
          <dl className="about-diagnostics">
            <dt>Version</dt>
            <dd>
              {formatVersion(appInfo.version)}
              {appInfo.packaged ? '' : ' (dev)'}
            </dd>
            <dt>Platform</dt>
            <dd>
              {appInfo.platform} / {appInfo.arch}
            </dd>
            <dt>OS</dt>
            <dd>{appInfo.osRelease}</dd>
            <dt>Electron</dt>
            <dd>{appInfo.electron}</dd>
            <dt>Chromium</dt>
            <dd>{appInfo.chromium}</dd>
            <dt>Node.js</dt>
            <dd>{appInfo.node}</dd>
          </dl>
          <div className="about-actions">
            <button type="button" onClick={() => void handleCopyDiagnostics()}>
              {copied ? (
                <Check size={14} aria-hidden="true" />
              ) : (
                <Copy size={14} aria-hidden="true" />
              )}
              {copied ? 'Copied' : 'Copy diagnostics'}
            </button>
            <span className="sr-only" role="status">
              {copied ? 'Diagnostics copied to clipboard.' : ''}
            </span>
          </div>
          {copyError && (
            <p className="error" role="alert">
              {copyError}
            </p>
          )}
        </div>
      )}

      <div className="setting-item">
        <h3>Links</h3>
        <div className="about-links">
          <button type="button" onClick={() => void openExternal(repositoryUrl)}>
            <ExternalLink size={14} aria-hidden="true" />
            GitHub repository
          </button>
          <button type="button" onClick={() => void openExternal(releasesUrl)}>
            <ExternalLink size={14} aria-hidden="true" />
            Releases
          </button>
          <button type="button" onClick={() => void openExternal(issuesUrl)}>
            <ExternalLink size={14} aria-hidden="true" />
            Report an issue
          </button>
          <button type="button" onClick={() => void openExternal(licenseUrl)}>
            <ExternalLink size={14} aria-hidden="true" />
            License ({license})
          </button>
        </div>
        {linkError && (
          <p className="error" role="alert">
            {linkError}
          </p>
        )}
      </div>
    </div>
  )
}
