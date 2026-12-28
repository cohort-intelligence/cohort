import { useRef, useState } from 'react'
import { Plus, SlidersHorizontal } from 'lucide-react'
import { errorMessage, type Plugin, type TeamMember } from '../../shared/contracts'
import { agentDraftDirty, createAgentCardDraft } from '../../shared/agent-drafts'
import { assignPlugin, assignPlugins } from '../../shared/agent-settings'
import { isPersonal } from '../../shared/personal'
import type { ToolCatalogEntry } from '../../shared/tool-settings'
import type { AgentCardProps } from './AgentCard'
import { AgentMcpToolGroup, AgentToolSelection } from './AgentToolSelection'
import { AgentCapabilityPicker } from './AgentCapabilityPicker'
import { usePluginLibrary } from '../plugins/PluginLibraryContext'

type Props = Pick<
  AgentCardProps,
  'project' | 'member' | 'draft' | 'changeDraft' | 'save' | 'toolCatalog'
> & { section: 'plugins' | 'tools' }

export function AgentOptions({
  project,
  member,
  draft,
  changeDraft,
  save,
  toolCatalog = [],
  section,
}: Props) {
  const [pendingMember, setPendingMember] = useState<TeamMember | null>(null)
  const library = usePluginLibrary()
  const inFlight = useRef(false)
  const target = { projectId: project.id, memberId: member.id }
  const enablePlugins = async (ids: string[], write: () => Promise<boolean>): Promise<void> => {
    if (inFlight.current || draft.saving) return
    inFlight.current = true
    setPendingMember(assignPlugins(project.team, member, ids, true))
    changeDraft((current) => ({ ...current, saving: true, error: null }))
    try {
      if (!(await write())) {
        changeDraft((current) => ({
          ...current,
          error:
            'Capability choices were not saved. See the workspace error for the backend reason and try again.',
        }))
      }
    } catch (failure) {
      changeDraft((current) => ({ ...current, error: errorMessage(failure) }))
    } finally {
      inFlight.current = false
      setPendingMember(null)
      changeDraft((current) => ({ ...current, saving: false }))
    }
  }
  const change = async (changed: TeamMember, kind: 'plugins' | 'tools'): Promise<void> => {
    if (inFlight.current || draft.saving) return
    const profile =
      kind === 'plugins'
        ? { ...member, plugins: changed.plugins, excludedPlugins: changed.excludedPlugins }
        : { ...member, tools: changed.tools }
    const team = {
      ...project.team,
      members: project.team.members.map((item) => (item.id === member.id ? profile : item)),
    }
    inFlight.current = true
    setPendingMember(profile)
    changeDraft((current) => ({ ...current, saving: true, error: null }))
    try {
      if (await save(team, kind === 'plugins')) {
        changeDraft((current) =>
          agentDraftDirty(current)
            ? { ...current, error: null }
            : createAgentCardDraft(team, profile),
        )
      } else {
        changeDraft((current) => ({
          ...current,
          error:
            'Agent configuration was not saved. See the workspace error for the backend reason; select the option again to retry.',
        }))
      }
    } catch (failure) {
      changeDraft((current) => ({ ...current, error: errorMessage(failure) }))
    } finally {
      inFlight.current = false
      setPendingMember(null)
      changeDraft((current) => ({ ...current, saving: false }))
    }
  }

  const togglePlugin = (id: string, selected: boolean): void => {
    if (selected && !project.team.plugins.some((plugin) => plugin.id === id))
      void enablePlugins([id], () => library.enable(id, target))
    else void change(assignPlugin(project.team, member, id, selected), 'plugins')
  }
  const selectAll = (plugins: Plugin[]): void => {
    const ids = plugins.map((plugin) => plugin.id)
    void enablePlugins(ids, () => library.enableAll(ids, target))
  }

  const profile = pendingMember ?? member
  const changeTools = (profile: TeamMember) => void change(profile, 'tools')
  const serviceTools = new Map<string, ToolCatalogEntry[]>()
  if (section === 'tools') {
    for (const entry of toolCatalog) {
      if (!entry.mcpPluginId) continue
      const tools = serviceTools.get(entry.mcpPluginId)
      if (tools) tools.push(entry)
      else serviceTools.set(entry.mcpPluginId, [entry])
    }
  }

  const personal = isPersonal(project)
  return (
    <div className="agent-options" aria-busy={draft.saving}>
      {draft.error && (
        <p className="error" role="alert">
          {draft.error}
        </p>
      )}
      <fieldset className="agent-card-fields agent-options-body" disabled={draft.saving}>
        <div className="agent-options-scroll">
          <AgentCapabilityPicker
            type={section === 'plugins' ? 'skill' : 'mcp'}
            team={project.team}
            member={member}
            toggle={togglePlugin}
            selectAll={selectAll}
            quick={{
              pendingMember,
              showAll: true,
              personal,
              renderServiceTools: (plugin) => {
                const tools = serviceTools.get(plugin.id)
                return (
                  tools && (
                    <AgentMcpToolGroup
                      name={plugin.name}
                      team={project.team}
                      member={profile}
                      catalog={tools}
                      change={changeTools}
                    />
                  )
                )
              },
            }}
          />
          {section === 'tools' && (
            <AgentToolSelection
              compact
              team={project.team}
              member={profile}
              catalog={toolCatalog}
              change={changeTools}
            />
          )}
        </div>
        <div className="agent-options-actions agent-options-footer">
          <button
            type="button"
            className="text-link"
            onClick={(event) =>
              library.add(section === 'plugins' ? 'skill' : 'mcp', target, {
                mode: 'chat',
                source: event.currentTarget,
              })
            }
          >
            <Plus size={13} aria-hidden="true" />
            <span>{section === 'plugins' ? 'Add Skill' : 'Add tools'}</span>
          </button>
          <button
            type="button"
            className="text-link agent-options-library-link"
            onClick={(event) =>
              library.manage(event.currentTarget, section === 'plugins' ? 'skill' : 'mcp')
            }
          >
            <SlidersHorizontal size={12} aria-hidden="true" />
            <span>Manage library</span>
          </button>
        </div>
      </fieldset>
    </div>
  )
}
