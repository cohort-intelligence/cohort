import type { ToolImportCandidate } from '../../shared/tool-import'
import type { useToolImport } from './useToolImport'
import { ToolImportCandidateCard } from './ToolImportCandidateCard'

export type ToolImportFilter = 'all' | 'skill' | 'mcp' | 'selected'

export function ToolImportReview({
  form,
  visibleCandidates,
  filter,
  setFilter,
  direct,
}: {
  form: ReturnType<typeof useToolImport>
  visibleCandidates: ToolImportCandidate[]
  filter: ToolImportFilter
  setFilter(value: ToolImportFilter): void
  direct: boolean
}) {
  const hasCandidates = Boolean(form.preview?.candidates.length)
  return (
    <fieldset
      className={`plugin-form${direct ? ' tool-import-inline' : ''}`}
      disabled={form.busy || form.selectionPending}
    >
      <legend className="tool-import-legend">Items to import</legend>
      {form.preview?.issues.map((issue, index) => {
        const source = form.catalogue?.sources.find((entry) => entry.id === issue.sourceId)
        const name =
          source?.scope === 'manual'
            ? (source.displayPath?.relative ?? source.label)
            : source?.label
        return (
          <p className="warning" role="status" key={`${issue.sourceId}:${index}`}>
            {name && (
              <>
                <bdi>{name}</bdi>:{' '}
              </>
            )}
            {issue.message}
          </p>
        )
      })}
      {hasCandidates && !form.kind && (
        <div className="tool-import-toolbar">
          <select
            name="capabilityType"
            aria-label="Import capability type"
            value={filter}
            onChange={(event) => {
              const value = event.target.value
              setFilter(
                value === 'skill' || value === 'mcp' || value === 'selected' ? value : 'all',
              )
            }}
          >
            <option value="all">All items</option>
            <option value="skill">Skills</option>
            <option value="mcp">MCP tools</option>
            <option value="selected">Selected items</option>
          </select>
          <div className="plugin-selection-summary">
            <span className="muted">{form.selected.length} selected</span>
          </div>
        </div>
      )}
      {visibleCandidates.map((candidate) => (
        <ToolImportCandidateCard
          key={candidate.id}
          candidate={candidate}
          selected={form.selected.includes(candidate.id)}
          copyValues={form.copyConfiguredValues.includes(candidate.id)}
          toggle={(checked) => form.toggleCandidate(candidate.id, checked)}
          copy={(checked) => form.toggleCredentials(candidate.id, checked)}
          reuseExisting={form.reuseExisting}
        />
      ))}
      {!visibleCandidates.length && (hasCandidates || !form.preview?.issues.length) && (
        <p className="tool-import-empty muted">
          {!hasCandidates
            ? 'No items found in the selected sources.'
            : filter === 'selected'
              ? 'No items selected.'
              : filter === 'skill'
                ? 'No Skills found.'
                : 'No MCP tools found.'}
        </p>
      )}
    </fieldset>
  )
}
