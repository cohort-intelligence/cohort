import { useState } from 'react'
import { CodeXml, FolderOpen } from 'lucide-react'
import { MODEL_PROVIDER } from '../../shared/model-provider'
import type { ToolImportSource, ToolImportSourceRoot } from '../../shared/tool-import'
import { ProviderLogo } from '../providers/ProviderLogo'
import githubMark from './github.svg'
import type { useToolImport } from './useToolImport'

function ToolSourceIcon({ toolId }: { toolId: string }) {
  const size = 16
  switch (toolId) {
    case 'codex':
      return <ProviderLogo provider={MODEL_PROVIDER.codex} size={size} />
    case 'claude':
      return <ProviderLogo provider={MODEL_PROVIDER.claudeCode} size={size} />
    case 'cursor':
      return <ProviderLogo provider={MODEL_PROVIDER.cursor} size={size} />
    case 'copilot-cli':
      return (
        <span
          className="provider-logo provider-logo-mask"
          aria-hidden="true"
          style={{ inlineSize: size, blockSize: size, maskImage: `url("${githubMark}")` }}
        />
      )
    case 'copilot-vscode':
      return <CodeXml size={size} aria-hidden="true" />
    default:
      return null
  }
}

function ToolSourceHeading({
  nameId,
  toolId,
  label,
  sources,
}: {
  nameId: string
  toolId: string
  label: string
  sources: ToolImportSource[]
}) {
  const [open, setOpen] = useState(false)
  const directories = new Map<string, ToolImportSourceRoot>()
  for (const { displayPath } of sources) {
    const root = displayPath?.root
    if (root && !directories.has(root.directory)) directories.set(root.directory, root)
  }
  const panelId = `${nameId}-directories`
  const title = (
    <>
      <ToolSourceIcon toolId={toolId} />
      <span id={nameId}>{label}</span>
    </>
  )

  if (!directories.size)
    return (
      <legend>
        <span className="tool-import-source-title">{title}</span>
      </legend>
    )

  return (
    <>
      <legend>
        <button
          type="button"
          className="icon-button tool-import-source-title"
          {...{ interestfor: panelId }}
          popoverTarget={panelId}
          popoverTargetAction="show"
          aria-label={`Source folders for ${label}`}
          aria-controls={panelId}
          aria-expanded={open}
        >
          {title}
          <FolderOpen className="muted" size={13} aria-hidden="true" />
        </button>
      </legend>
      <div
        id={panelId}
        className="tool-import-source-directories"
        popover="hint"
        role="tooltip"
        onToggle={(event) => setOpen(event.newState === 'open')}
      >
        <dl>
          {[...directories.values()].map(({ directory, label }) => (
            <div key={directory}>
              <dt>{label}</dt>
              <dd>
                <code>
                  <bdi dir="ltr">{directory}</bdi>
                </code>
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </>
  )
}

export function ToolImportSources({
  id,
  form,
}: {
  id: string
  form: ReturnType<typeof useToolImport>
}) {
  const catalogue = form.catalogue
  const groups =
    catalogue?.tools.flatMap((tool) => {
      const sources = catalogue.sources.filter(
        (source) => source.toolId === tool.id && source.status !== 'not-found',
      )
      return sources.length ? [{ tool, sources }] : []
    }) ?? []

  return (
    <fieldset className="plugin-form" disabled={form.busy}>
      <legend className="tool-import-legend">Sources</legend>
      {groups.map(({ tool, sources }) => (
        <fieldset
          className="tool-import-source-group"
          key={tool.id}
          aria-labelledby={`${id}-${tool.id}-name`}
        >
          <ToolSourceHeading
            nameId={`${id}-${tool.id}-name`}
            toolId={tool.id}
            label={tool.label}
            sources={sources}
          />
          {(['user', 'project', 'manual'] as const).map((scope) => {
            const scoped = sources.filter((source) => source.scope === scope)
            if (!scoped.length) return null
            return (
              <div
                key={scope}
                className="tool-import-scope"
                role="group"
                aria-labelledby={`${id}-${tool.id}-${scope}`}
              >
                <strong className="muted" id={`${id}-${tool.id}-${scope}`}>
                  {scope === 'user'
                    ? 'User'
                    : scope === 'project'
                      ? 'This repository'
                      : 'Selected location'}
                </strong>
                <div>
                  {scoped.map((source) => {
                    const sourceId = `${id}-${source.id}`
                    return source.status === 'error' ? (
                      <p key={source.id} className="error" role="alert">
                        {source.label}: {source.message}
                      </p>
                    ) : (
                      <label key={source.id} className="tool-import-source-line">
                        <input
                          name="sourceLocations"
                          type="checkbox"
                          value={source.id}
                          aria-labelledby={`${sourceId}-name`}
                          aria-describedby={source.displayPath ? `${sourceId}-path` : undefined}
                          checked={form.sourceIds.includes(source.id)}
                          onChange={(event) => form.toggleSource(source.id, event.target.checked)}
                        />
                        <span>
                          <span id={`${sourceId}-name`}>
                            {source.label.replace(/ user (Skills|MCP)$/, ' $1')}
                          </span>
                          {source.displayPath && (
                            <code id={`${sourceId}-path`} className="muted">
                              <bdi dir="ltr">{source.displayPath.relative}</bdi>
                            </code>
                          )}
                        </span>
                      </label>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </fieldset>
      ))}
      {catalogue && groups.length === 0 && (
        <p className="tool-import-empty muted">
          {form.kind === 'skill'
            ? 'No Skill sources found. Choose a folder to continue.'
            : form.kind === 'mcp'
              ? 'No MCP sources found. Choose a file to continue.'
              : 'No local sources found. Choose a Skill folder or MCP file to continue.'}
        </p>
      )}
      {catalogue && (
        <div className="tool-import-manual actions">
          {form.kind !== 'mcp' && (
            <button type="button" onClick={() => form.browse('skill')}>
              Choose Skill folder
            </button>
          )}
          {form.kind !== 'skill' && (
            <button type="button" onClick={() => form.browse('mcp')}>
              Choose MCP file
            </button>
          )}
        </div>
      )}
    </fieldset>
  )
}
