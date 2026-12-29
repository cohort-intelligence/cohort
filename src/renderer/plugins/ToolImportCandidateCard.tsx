import { useId, useState } from 'react'
import type { ToolImportCandidate } from '../../shared/tool-import'
import { importStatus, importStatuses } from './tool-import-filters'

export function ToolImportCandidateCard({
  candidate,
  selected,
  copyValues,
  toggle,
  copy,
  reuseExisting = false,
}: {
  candidate: ToolImportCandidate
  selected: boolean
  copyValues: boolean
  toggle(checked: boolean): void
  copy(checked: boolean): void
  reuseExisting?: boolean
}) {
  const id = useId()
  const [detailsOpen, setDetailsOpen] = useState(false)
  const fileCount = candidate.files.length
  const scriptCount = candidate.scripts.length
  const unsupported = candidate.availability === 'unsupported'
  const duplicate = candidate.duplicate === 'existing'
  const state = importStatus(candidate)
  const status =
    state === 'importable'
      ? null
      : state === 'existing' && reuseExisting
        ? 'Reuse from library'
        : importStatuses[state]
  const sourceNames = new Set(candidate.origins.map((origin) => origin.label))
  const metadata = [candidate.kind === 'skill' ? 'Skill' : 'MCP tool', ...sourceNames]
  if (!candidate.enabled && !unsupported) metadata.push('Disabled at source')

  return (
    <article className="tool-import-item" data-selected={selected} aria-label={candidate.name}>
      <label className="tool-import-candidate">
        <input
          name="capabilities"
          type="checkbox"
          value={candidate.id}
          checked={selected}
          disabled={unsupported || (duplicate && !reuseExisting)}
          aria-label={`Import ${candidate.name}`}
          aria-describedby={status ? `${id}-meta ${id}-status` : `${id}-meta`}
          onChange={(event) => toggle(event.target.checked)}
        />
        <span className="tool-import-item-name">
          <span className="tool-import-item-heading">
            <strong>{candidate.name}</strong>
            {status && (
              <span id={`${id}-status`} className="plugin-status">
                {status}
              </span>
            )}
          </span>
          <span id={`${id}-meta`} className="tool-import-item-meta muted">
            {metadata.join(' · ')}
          </span>
        </span>
      </label>
      <div className="tool-import-item-content">
        {candidate.description && (
          <p className={detailsOpen ? undefined : 'tool-import-description'}>
            {candidate.description}
          </p>
        )}
        {unsupported &&
          candidate.warnings.map((warning) => (
            <p className="error" key={warning}>
              {warning}
            </p>
          ))}
        <details
          className="tool-import-details"
          onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
        >
          <summary aria-label={`Details for ${candidate.name}`}>
            {fileCount ? `Details (${fileCount} ${fileCount === 1 ? 'file' : 'files'})` : 'Details'}
          </summary>
          {detailsOpen && (
            <dl>
              <dt>{candidate.origins.length === 1 ? 'Source' : 'Sources'}</dt>
              {candidate.origins.map((origin) => (
                <dd key={JSON.stringify(origin)}>
                  {origin.label} ·{' '}
                  {origin.scope === 'project'
                    ? 'Repository'
                    : origin.scope === 'manual'
                      ? 'Selected location'
                      : 'User'}
                  <code>{origin.location}</code>
                </dd>
              ))}
              {candidate.connection && (
                <>
                  <dt>Connection</dt>
                  <dd>
                    <code>
                      {candidate.connection.transport === 'http'
                        ? candidate.connection.url
                        : [candidate.connection.command, ...candidate.connection.args].join(' ')}
                    </code>
                  </dd>
                  {candidate.connection.cwd && (
                    <>
                      <dt>Working directory</dt>
                      <dd>
                        <code>{candidate.connection.cwd}</code>
                      </dd>
                    </>
                  )}
                </>
              )}
              {fileCount > 0 && (
                <>
                  <dt>
                    Files
                    {scriptCount > 0 &&
                      ` (${scriptCount} ${scriptCount === 1 ? 'script' : 'scripts'})`}
                  </dt>
                  <dd>
                    <ul>
                      {candidate.files.map((file) => (
                        <li key={file}>
                          <code>{file}</code>
                        </li>
                      ))}
                    </ul>
                  </dd>
                </>
              )}
              {candidate.credentialNames.length > 0 && !unsupported && !duplicate && (
                <>
                  <dt>Required variables</dt>
                  <dd>
                    <code>{candidate.credentialNames.join(', ')}</code>
                  </dd>
                </>
              )}
              {!unsupported && candidate.warnings.length > 0 && (
                <>
                  <dt>Notes</dt>
                  {candidate.warnings.map((warning) => (
                    <dd key={warning}>{warning}</dd>
                  ))}
                </>
              )}
            </dl>
          )}
        </details>
        {candidate.availableCredentialNames.length > 0 && !unsupported && !duplicate && (
          <label className="tool-import-credentials">
            <input
              name="copyConfiguredValues"
              type="checkbox"
              value={candidate.id}
              checked={copyValues}
              disabled={!selected}
              aria-label={`Copy configured values to encrypted storage for ${candidate.name}`}
              onChange={(event) => copy(event.target.checked)}
            />
            Copy configured values to encrypted storage
          </label>
        )}
      </div>
    </article>
  )
}
