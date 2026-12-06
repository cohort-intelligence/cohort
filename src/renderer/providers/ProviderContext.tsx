import { createContext, useContext } from 'react'
import type { ModelProvider, ProviderProfile } from '../../shared/model-provider'
import type { ModelConnection } from '../../shared/model-connections'

export const ProviderContext = createContext<readonly ProviderProfile[]>([])

export function useProviderProfiles() {
  return useContext(ProviderContext)
}

export const ProviderModelsContext = createContext<{
  connections: readonly ModelConnection[]
  refresh(provider: ModelProvider): Promise<void>
  manage(source?: HTMLElement): void
}>({
  connections: [],
  refresh: async () => {
    throw new Error('Provider model discovery is unavailable outside the workspace.')
  },
  manage: () => {
    throw new Error('Provider settings are unavailable outside the workspace.')
  },
})

export function useProviderModels() {
  return useContext(ProviderModelsContext)
}
