import type { ToolImportCandidate } from '../../shared/tool-import'
import type { useToolImport } from './useToolImport'
import { ToolImportCandidateCard } from './ToolImportCandidateCard'
import { importStatuses, initialFilters, type ToolImportFilters } from './tool-import-filters'

export function ToolImportReview({
  form,
  visibleCandidates,
  filters,
  setFilters,
  selectedOnly,
  direct,
}: {
  form: ReturnType<typeof useToolImport>
  visibleCandidates: ToolImportCandidate[]
  filters: ToolImportFilters
  setFilters(value: ToolImportFilters): void
  selectedOnly: boolean
  direct: boolean
}) {
  const candidates = form.preview?.candidates ?? []
  const hasCandidates = candidates.length > 0
  const sources = new Map(
    candidates.flatMap((candidate) =>
      candidate.origins.map((origin) => [origin.toolId, origin.label] as const),
    ),
  )
  const filtered = filters.type !== 'all' || filters.query || filters.source || filters.status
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
      {hasCandidates && !selectedOnly && (
        <>
          <div className="tool-import-filters">
            <input
              type="search"
              aria-label="Search by name"
              placeholder="Search by name"
              value={filters.query}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault()
              }}
              onChange={(event) => setFilters({ ...filters, query: event.target.value })}
            />
            {!form.kind && (
              <select
                aria-label="Import capability type"
                value={filters.type}
                onChange={(event) => setFilters({ ...filters, type: event.target.value })}
              >
                <option value="all">All types</option>
                <option value="skill">Skills</option>
                <option value="mcp">MCP Servers</option>
              </select>
            )}
            <select
              aria-label="Filter by source"
              value={filters.source}
              onChange={(event) => setFilters({ ...filters, source: event.target.value })}
            >
              <option value="">All sources</option>
              {filters.source && !sources.has(filters.source) && (
                <option value={filters.source}>
                  {form.catalogue?.tools.find((tool) => tool.id === filters.source)?.label ??
                    'Previous source'}{' '}
                  (not in results)
                </option>
              )}
              {[...sources].map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
            <select
              aria-label="Filter by status"
              value={filters.status}
              onChange={(event) => setFilters({ ...filters, status: event.target.value })}
            >
              <option value="">All statuses</option>
              {Object.entries(importStatuses).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="tool-import-toolbar">
            <span className="muted" role="status">
              Showing {visibleCandidates.length} of {candidates.length}
            </span>
            {filtered && (
              <button
                type="button"
                className="text-link"
                onClick={() => setFilters(initialFilters)}
              >
                Clear filters
              </button>
            )}
          </div>
        </>
      )}
      {hasCandidates && selectedOnly && <strong>Selected items</strong>}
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
            : selectedOnly
              ? 'No items selected.'
              : 'No items match these filters.'}
        </p>
      )}
    </fieldset>
  )
}
