import { useMemo, type ReactNode } from 'react'
import type { ModelConnection } from '../../shared/model-connections'
import type { ModelProvider, ProviderProfile } from '../../shared/model-provider'
import { PluginLibraryContext, type PluginLibraryActions } from '../plugins/PluginLibraryContext'
import { ProviderContext, ProviderModelsContext } from '../providers/ProviderContext'

export function WorkspaceProviders({
  profiles,
  connections,
  refreshModels,
  manageModels,
  plugins,
  children,
}: {
  profiles: readonly ProviderProfile[] | undefined
  connections: readonly ModelConnection[] | undefined
  refreshModels(provider: ModelProvider): Promise<void>
  manageModels(source?: HTMLElement): void
  plugins: PluginLibraryActions
  children: ReactNode
}) {
  const providers = useMemo(() => profiles ?? [], [profiles])
  const models = useMemo<React.ContextType<typeof ProviderModelsContext>>(
    () => ({
      connections: connections ?? [],
      refresh: refreshModels,
      manage: manageModels,
    }),
    [connections, refreshModels, manageModels],
  )
  const library = useMemo(
    () => ({
      entries: plugins.entries,
      checks: plugins.checks,
      add: plugins.add,
      enable: plugins.enable,
      enableAll: plugins.enableAll,
      importFromTools: plugins.importFromTools,
      update: plugins.update,
      manage: plugins.manage,
    }),
    [
      plugins.entries,
      plugins.checks,
      plugins.add,
      plugins.enable,
      plugins.enableAll,
      plugins.importFromTools,
      plugins.update,
      plugins.manage,
    ],
  )
  return (
    <ProviderContext.Provider value={providers}>
      <ProviderModelsContext.Provider value={models}>
        <PluginLibraryContext.Provider value={library}>{children}</PluginLibraryContext.Provider>
      </ProviderModelsContext.Provider>
    </ProviderContext.Provider>
  )
}
