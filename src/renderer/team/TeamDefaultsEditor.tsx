import type { TeamDefinition, WorkspaceSnapshot } from '../../shared/contracts'
import { effectiveModel } from '../../shared/agent-settings'
import { COPILOT_PROVIDER } from '../../shared/model-provider'
import { useProviderProfiles } from '../providers/ProviderContext'
import { resolveProvider } from '../providers/provider-settings'
import { withTeamProvider } from '../providers/runtime-settings'
import { ProviderFields } from '../providers/ProviderFields'
import { ModelSelect } from '../providers/ModelSelect'

interface Props {
  team: TeamDefinition
  connection: WorkspaceSnapshot['connection']
  change(team: TeamDefinition): void
}

export function TeamDefaultsEditor({ team, connection, change }: Props) {
  const profiles = useProviderProfiles()
  const provider = team.defaults.provider ?? COPILOT_PROVIDER
  const direct = resolveProvider(provider, profiles)
  return (
    <section aria-label="Team runtime defaults">
      <h3>Runtime defaults</h3>
      <ProviderFields
        value={provider}
        change={(provider) => change(withTeamProvider(team, provider))}
      />
      <p className="muted capability-note">Changing Provider resets the default model.</p>
      <ModelSelect
        provider={provider}
        connection={connection}
        value={team.defaults.model}
        label="Default model"
        emptyLabel={direct?.type === 'copilot' ? 'Copilot runtime default' : 'No Team default'}
        change={(model) => {
          const next = { ...team, defaults: { ...team.defaults, model } }
          change({
            ...next,
            members: team.members.map((member) =>
              member.contextTier && effectiveModel(team, member) !== effectiveModel(next, member)
                ? { ...member, contextTier: undefined }
                : member,
            ),
          })
        }}
      />
    </section>
  )
}
