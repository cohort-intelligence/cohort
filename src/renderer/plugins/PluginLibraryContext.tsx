import { createContext, useContext } from 'react'
import type {
  McpPlugin,
  PluginCheck,
  PluginLibraryEntry,
  PluginTarget,
} from '../../shared/plugin-library'
import type { PluginImportTarget } from './plugin-import-target'

export interface PluginDialogOptions {
  mode?: 'chat'
  source?: HTMLElement
  configure?(plugin: McpPlugin): void
}

export interface PluginLibraryActions {
  entries?: readonly PluginLibraryEntry[]
  checks?: readonly PluginCheck[]
  add(type: 'skill' | 'mcp', target?: PluginImportTarget, options?: PluginDialogOptions): void
  enable(id: string, target: PluginTarget): Promise<boolean>
  enableAll(ids: string[], target: PluginTarget): Promise<boolean>
  importFromTools(
    target?: PluginImportTarget,
    options?: PluginDialogOptions & { kind?: 'skill' | 'mcp' },
  ): void
  update(pluginId?: string, source?: HTMLElement): void
  manage(source?: HTMLElement, tab?: 'skill' | 'mcp'): void
}

export const PluginLibraryContext = createContext<PluginLibraryActions | null>(null)

export function usePluginLibrary(): PluginLibraryActions {
  const context = useContext(PluginLibraryContext)
  if (!context) throw new Error('Plugin library actions are unavailable.')
  return context
}
