import { useState } from 'react'
import {
  errorMessage,
  type Plugin,
  type TeamDefinition,
  type TeamMember,
} from '../../shared/contracts'
import { assignPlugin, assignPlugins } from '../../shared/agent-settings'
import { usePluginLibrary } from '../plugins/PluginLibraryContext'
import { selectImportedPlugins, type CapabilityDraftSave } from '../plugins/plugin-import-target'
import { AgentCapabilityPicker } from './AgentCapabilityPicker'
import { AgentCapabilityImportActions } from './AgentCapabilityImportActions'

interface Props {
  projectId: string
  team: TeamDefinition
  member: TeamMember
  saveLabel: Exclude<CapabilityDraftSave, 'Create Agent'>
  blocked?: boolean
  change(team: TeamDefinition, member: TeamMember): void
}

export function AgentDraftCapabilities({
  projectId,
  team,
  member,
  saveLabel,
  blocked,
  change,
}: Props) {
  const { entries } = usePluginLibrary()
  const [error, setError] = useState<string | null>(null)
  const selectAll = (plugins: Plugin[]) => {
    try {
      const next = selectImportedPlugins(team, member, plugins)
      change(next.team, next.member)
      setError(null)
    } catch (failure) {
      setError(errorMessage(failure))
    }
  }
  const toggle = (id: string, selected: boolean) => {
    setError(null)
    if (!selected || team.plugins.some((plugin) => plugin.id === id)) {
      change(team, assignPlugin(team, member, id, selected))
      return
    }
    const entry = entries?.find((entry) => entry.plugin.id === id)
    if (!entry) {
      setError('This capability is no longer in the library.')
      return
    }
    selectAll([entry.plugin])
  }
  return (
    <>
      <AgentCapabilityPicker
        team={team}
        member={member}
        saveLabel={saveLabel}
        toggle={toggle}
        selectAll={selectAll}
        clearAll={(ids) => {
          setError(null)
          change(team, assignPlugins(team, member, ids, false))
        }}
      />
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <AgentCapabilityImportActions
        projectId={projectId}
        team={team}
        member={member}
        saveLabel={saveLabel}
        blocked={blocked}
        showLibraryLink
        change={(team, member) => {
          change(team, member)
          setError(null)
        }}
      />
    </>
  )
}
