import type { ToolImportCandidate } from '../../shared/tool-import'

export const importStatuses = {
  importable: 'Ready to import',
  'configuration-required': 'Needs configuration',
  existing: 'Already imported',
  changed: 'Changed / separate copy',
  unsupported: 'Unsupported',
} as const

export function importStatus(candidate: ToolImportCandidate) {
  if (candidate.availability === 'unsupported') return 'unsupported'
  return candidate.duplicate === 'new' ? candidate.availability : candidate.duplicate
}

export const initialFilters = { query: '', type: 'all', source: '', status: '' }
export type ToolImportFilters = typeof initialFilters

export function filterCandidates(candidates: ToolImportCandidate[], filters: ToolImportFilters) {
  const query = filters.query.trim().toLowerCase()
  return candidates.filter(
    (candidate) =>
      (!query || candidate.name.toLowerCase().includes(query)) &&
      (filters.type === 'all' || candidate.kind === filters.type) &&
      (!filters.source || candidate.origins.some((origin) => origin.toolId === filters.source)) &&
      (!filters.status || importStatus(candidate) === filters.status),
  )
}
