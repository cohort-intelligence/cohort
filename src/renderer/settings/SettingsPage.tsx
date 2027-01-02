import {
  ArrowLeft,
  FileText,
  Info,
  KeyRound,
  Monitor,
  Puzzle,
  RefreshCw,
  Users,
} from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useNativeDialog } from '../components/useNativeDialog'
import type { Project } from '../../shared/contracts'
import { SURFACE_TRANSPARENCY } from '../../shared/settings'
import { navigateTabs } from '../components/navigateTabs'
import { AppearanceSelector } from '../workspace/AppearanceSelector'
import type { useAppearance } from '../workspace/useAppearance'
import { TerminalFontSetting } from './TerminalFontSetting'
import type { useSettingsNavigation } from './useSettingsNavigation'
import './settings.css'

interface Props {
  navigation: ReturnType<typeof useSettingsNavigation>
  appearance: ReturnType<typeof useAppearance>
  terminalFontFamily: string | null
  saveTerminalFont(family: string | null): Promise<boolean>
  project: Project | undefined
  globalPath: string | undefined
  globalError: string | null | undefined
  providers: ReactNode
  plugins: ReactNode
  agents: ReactNode
  about: ReactNode
  updateAvailable?: boolean
  updateVersion?: string
  team: ReactNode
  busy: boolean
  reloadPending: boolean
  reloadGlobal(): void
  reloadRepository(): void
  running: number
  approvals: number
  returnToActivity(): void
  errorBanner?: ReactNode
  personal?: boolean
  backLabel?: string
}

function SettingsPathDialog({
  path,
  label,
  close,
}: {
  path: string
  label: string
  close(): void
}) {
  const dialog = useNativeDialog()
  const title = useId()
  const [status, setStatus] = useState('')
  async function copy() {
    try {
      await window.cohort.copy(path)
      setStatus('Path copied')
    } catch {
      setStatus('Copy failed. Select the path and copy it manually.')
    }
  }
  return (
    <dialog
      ref={dialog}
      className="modal agent-create-dialog"
      aria-labelledby={title}
      onClose={close}
    >
      <header className="agent-create-header">
        <h2 id={title}>{label} path</h2>
      </header>
      <div className="agent-create-body">
        <code className="settings-full-path">{path}</code>
        <div role="status">{status}</div>
      </div>
      <footer className="agent-create-footer">
        <div className="actions">
          <button onClick={() => dialog.current?.close()}>Close</button>
          <button className="primary" onClick={() => void copy()}>
            Copy path
          </button>
        </div>
      </footer>
    </dialog>
  )
}

export function SettingsPage({
  navigation,
  appearance,
  terminalFontFamily,
  saveTerminalFont,
  project,
  globalPath,
  globalError,
  providers,
  plugins,
  agents,
  about,
  updateAvailable = false,
  updateVersion,
  team,
  busy,
  reloadPending,
  reloadGlobal,
  reloadRepository,
  running,
  approvals,
  returnToActivity,
  errorBanner,
  personal,
  backLabel = personal ? 'Back to chat' : 'Back to workspace',
}: Props) {
  const id = useId()
  const { scope, category } = navigation
  const global = !project || scope === 'global'
  const path = global ? globalPath : project.settingsPath
  const label = global ? 'Global settings' : 'Repository settings'
  const [showPath, setShowPath] = useState(false)
  const aboutTitle = updateAvailable
    ? updateVersion
      ? `About — Update available (v${updateVersion.replace(/^v/i, '')})`
      : 'About — Update available'
    : 'About'
  const globalContent = useRef<HTMLDivElement>(null)
  const repositoryContent = useRef<HTMLElement>(null)
  const scrollPositions = useRef(new Map<string, number>())
  const scrollKey = global
    ? `global:${category === 'plugins' ? navigation.libraryTab : category}`
    : `repository:${project?.id}`
  const scrollTop = scrollPositions.current.get(scrollKey) ?? 0
  useLayoutEffect(() => {
    if (!navigation.open) return
    const content = global ? globalContent.current : repositoryContent.current
    if (content) content.scrollTop = scrollTop
  }, [global, navigation.open, scrollKey, scrollTop])
  return (
    <section className="settings-page" hidden={!navigation.open} aria-label="Settings">
      <header className="settings-header">
        <div className="settings-heading">
          <button
            className="icon-button settings-back"
            aria-label={backLabel}
            title={`${backLabel} (Esc)`}
            disabled={busy}
            onClick={navigation.close}
          >
            <ArrowLeft size={16} aria-hidden="true" />
          </button>
          <h1 ref={navigation.heading} tabIndex={-1}>
            Settings
          </h1>
        </div>
        <div
          className="settings-scopes"
          role="tablist"
          aria-label="Settings scope"
          onKeyDown={navigateTabs}
        >
          <button
            id={`${id}-global-tab`}
            role="tab"
            aria-selected={global}
            aria-controls={`${id}-global-panel`}
            tabIndex={global ? 0 : -1}
            disabled={busy}
            onClick={() => navigation.changeScope('global')}
          >
            <span>Global</span>
          </button>
          {project && (
            <button
              id={`${id}-repository-tab`}
              role="tab"
              aria-selected={!global}
              aria-controls={`${id}-repository-panel`}
              tabIndex={global ? -1 : 0}
              disabled={busy}
              aria-label={`Repository ${project.name}`}
              title={`Settings for ${project.name}`}
              onClick={() => navigation.changeScope('repository')}
            >
              <span>Repository</span>
              <span className="settings-project-name">{project.name}</span>
            </button>
          )}
        </div>
        <div className="settings-storage">
          {path && (
            <button
              className="icon-button"
              title={path}
              aria-label={`Show ${label} path`}
              aria-haspopup="dialog"
              onClick={() => setShowPath(true)}
            >
              <FileText size={15} aria-hidden="true" />
              <code>{path.split(/[\\/]/).at(-1)}</code>
            </button>
          )}
          <button
            className="icon-button"
            title={`Reload ${label}`}
            aria-label={`Reload ${label}`}
            disabled={busy || reloadPending}
            onClick={global ? reloadGlobal : reloadRepository}
          >
            <RefreshCw size={15} aria-hidden="true" />
          </button>
        </div>
      </header>
      {showPath && path && navigation.open && (
        <SettingsPathDialog path={path} label={label} close={() => setShowPath(false)} />
      )}
      {errorBanner && <div className="settings-errors">{errorBanner}</div>}
      <div
        id={`${id}-global-panel`}
        role="tabpanel"
        aria-labelledby={`${id}-global-tab`}
        className="settings-layout"
        hidden={!global}
      >
        <nav
          className="settings-categories"
          role="tablist"
          aria-label="Global settings categories"
          aria-orientation="vertical"
          onKeyDown={navigateTabs}
        >
          <button
            id={`${id}-appearance-tab`}
            role="tab"
            aria-selected={category === 'appearance'}
            aria-controls={`${id}-appearance-panel`}
            tabIndex={category === 'appearance' ? 0 : -1}
            disabled={busy}
            onClick={() => navigation.changeCategory('appearance')}
          >
            <Monitor size={16} aria-hidden="true" />
            Appearance
          </button>
          <button
            id={`${id}-providers-tab`}
            role="tab"
            aria-selected={category === 'providers'}
            aria-controls={`${id}-providers-panel`}
            tabIndex={category === 'providers' ? 0 : -1}
            disabled={busy}
            onClick={() => navigation.changeCategory('providers')}
          >
            <KeyRound size={16} aria-hidden="true" />
            Providers
          </button>
          <button
            id={`${id}-plugins-tab`}
            role="tab"
            aria-selected={category === 'plugins'}
            aria-controls={`${id}-plugins-panel`}
            tabIndex={category === 'plugins' ? 0 : -1}
            disabled={busy}
            onClick={() => navigation.changeCategory('plugins')}
          >
            <Puzzle size={16} aria-hidden="true" />
            Skills &amp; MCP
          </button>
          <button
            id={`${id}-agents-tab`}
            role="tab"
            aria-selected={category === 'agents'}
            aria-controls={`${id}-agents-panel`}
            tabIndex={category === 'agents' ? 0 : -1}
            disabled={busy}
            onClick={() => navigation.changeCategory('agents')}
          >
            <Users size={16} aria-hidden="true" /> Agent Library
          </button>
          <button
            id={`${id}-about-tab`}
            role="tab"
            aria-selected={category === 'about'}
            aria-controls={`${id}-about-panel`}
            tabIndex={category === 'about' ? 0 : -1}
            disabled={busy}
            data-update-available={updateAvailable ? 'true' : undefined}
            title={aboutTitle}
            onClick={() => navigation.changeCategory('about')}
          >
            <Info size={16} aria-hidden="true" />
            About
            {updateAvailable && <span className="update-indicator" aria-hidden="true" />}
          </button>
        </nav>
        <div
          className="settings-content"
          ref={globalContent}
          onScroll={(event) => {
            if (navigation.open && global)
              scrollPositions.current.set(scrollKey, event.currentTarget.scrollTop)
          }}
        >
          {globalError && (
            <p className="error" role="alert">
              {globalError}
            </p>
          )}
          <section
            id={`${id}-appearance-panel`}
            role="tabpanel"
            aria-labelledby={`${id}-appearance-tab`}
            hidden={category !== 'appearance'}
          >
            <h2>Appearance</h2>
            <div className="setting-item">
              <h3>Color theme</h3>
              <AppearanceSelector
                {...appearance}
                disabled={Boolean(globalError) || appearance.saving}
              />
              {appearance.saving && (
                <p className="setting-hint muted" role="status">
                  Saving appearance...
                </p>
              )}
            </div>
            <div className="setting-item">
              <h3>Floating surfaces</h3>
              <p className="muted">
                Adjust transparency for the chatbox, approval cards, and slash command menu.
              </p>
              <div className="settings-transparency-control">
                <label htmlFor={`${id}-surface-transparency`}>Transparency</label>
                <input
                  id={`${id}-surface-transparency`}
                  type="range"
                  className="settings-transparency-slider"
                  min={SURFACE_TRANSPARENCY.min}
                  max={SURFACE_TRANSPARENCY.max}
                  step={5}
                  value={appearance.surfaceTransparency}
                  aria-valuetext={
                    appearance.reduceTransparency
                      ? 'Disabled by Reduce transparency'
                      : `${appearance.surfaceTransparency}%`
                  }
                  disabled={
                    Boolean(globalError) || appearance.reduceTransparency || appearance.saving
                  }
                  style={
                    {
                      '--control-value': appearance.surfaceTransparency,
                      '--attr-min': SURFACE_TRANSPARENCY.min,
                      '--attr-max': SURFACE_TRANSPARENCY.max,
                    } as CSSProperties
                  }
                  onChange={(event) =>
                    appearance.previewSurfaceTransparency(Number(event.currentTarget.value))
                  }
                  onPointerUp={(event) =>
                    void appearance.commitSurfaceTransparency(Number(event.currentTarget.value))
                  }
                  onKeyUp={(event) =>
                    void appearance.commitSurfaceTransparency(Number(event.currentTarget.value))
                  }
                  onBlur={(event) =>
                    void appearance.commitSurfaceTransparency(Number(event.currentTarget.value))
                  }
                />
                <output
                  htmlFor={`${id}-surface-transparency`}
                  className="settings-transparency-value"
                >
                  {appearance.reduceTransparency ? 'Off' : `${appearance.surfaceTransparency}%`}
                </output>
              </div>
              <figure className="settings-transparency-preview">
                <figcaption>Live preview</figcaption>
                <div className="settings-transparency-scene" aria-hidden="true">
                  <div className="settings-transparency-backdrop">
                    <span />
                    <span />
                  </div>
                  <span className="settings-transparency-glass">Message the team…</span>
                </div>
              </figure>
            </div>
            <TerminalFontSetting
              family={terminalFontFamily}
              save={saveTerminalFont}
              disabled={Boolean(globalError) || busy}
            />
            <div className="setting-item">
              <h3>Accessibility</h3>
              <label className="checkbox settings-transparency-toggle">
                <input
                  type="checkbox"
                  checked={appearance.reduceTransparency}
                  disabled={Boolean(globalError) || appearance.saving}
                  onChange={(event) =>
                    void appearance.changeReduceTransparency(event.currentTarget.checked)
                  }
                />
                Reduce transparency
              </label>
            </div>
          </section>
          <section
            id={`${id}-providers-panel`}
            role="tabpanel"
            aria-labelledby={`${id}-providers-tab`}
            hidden={category !== 'providers'}
          >
            <fieldset className="settings-editor-guard" disabled={Boolean(globalError)}>
              {providers}
            </fieldset>
          </section>
          <section
            id={`${id}-plugins-panel`}
            role="tabpanel"
            aria-labelledby={`${id}-plugins-tab`}
            hidden={category !== 'plugins'}
          >
            <fieldset className="settings-editor-guard" disabled={Boolean(globalError)}>
              {plugins}
            </fieldset>
          </section>
          <section
            id={`${id}-agents-panel`}
            role="tabpanel"
            aria-labelledby={`${id}-agents-tab`}
            hidden={category !== 'agents'}
          >
            <fieldset className="settings-editor-guard" disabled={Boolean(globalError)}>
              {agents}
            </fieldset>
          </section>
          <section
            id={`${id}-about-panel`}
            role="tabpanel"
            aria-labelledby={`${id}-about-tab`}
            hidden={category !== 'about'}
          >
            {about}
          </section>
        </div>
      </div>
      {project && (
        <div
          id={`${id}-repository-panel`}
          role="tabpanel"
          aria-labelledby={`${id}-repository-tab`}
          className="settings-layout"
          hidden={global}
        >
          <nav
            className="settings-categories"
            role="tablist"
            aria-label="Repository settings categories"
            aria-orientation="vertical"
          >
            <button
              id={`${id}-team-tab`}
              role="tab"
              aria-selected="true"
              aria-controls={`${id}-team-panel`}
            >
              <Users size={16} aria-hidden="true" />
              Agent Team
            </button>
          </nav>
          <section
            id={`${id}-team-panel`}
            role="tabpanel"
            aria-labelledby={`${id}-team-tab`}
            className="settings-content"
            ref={repositoryContent}
            onScroll={(event) => {
              if (navigation.open && !global)
                scrollPositions.current.set(scrollKey, event.currentTarget.scrollTop)
            }}
          >
            {project.settingsError && (
              <p className="error" role="alert">
                {project.settingsError}
              </p>
            )}
            <fieldset
              className="settings-editor-guard"
              disabled={Boolean(project.settingsError) || Boolean(globalError)}
            >
              {team}
            </fieldset>
          </section>
        </div>
      )}
      {(running > 0 || approvals > 0) && (
        <footer className="settings-activity">
          <span role="status">
            {running} running Agent{running === 1 ? '' : 's'} / {approvals} pending request
            {approvals === 1 ? '' : 's'}
          </span>
          <button disabled={busy} onClick={returnToActivity}>
            Return to activity
          </button>
        </footer>
      )}
    </section>
  )
}
