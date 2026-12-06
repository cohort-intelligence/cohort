import { join } from 'node:path'
import type { ToolImportSourceRoot } from '../../../shared/tool-import'
import type { ToolSourceLocation } from './base'

export function location(
  path: string,
  root: ToolImportSourceRoot,
  kind: 'skill' | 'mcp',
  scope: ToolSourceLocation['scope'],
  label: string,
  format?: ToolSourceLocation['format'],
  section?: string,
): ToolSourceLocation {
  return {
    location: path,
    root,
    kind,
    scope,
    label,
    ...(format ? { format } : {}),
    ...(section ? { section } : {}),
  }
}

export function sharedUserSkills(home: string): ToolSourceLocation {
  const directory = join(home, '.agents')
  return location(
    join(directory, 'skills'),
    { directory, label: 'Shared Skills' },
    'skill',
    'user',
    'Shared user Skills',
  )
}
