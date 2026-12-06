import { useId, useState, type ReactNode } from 'react'
import { effectiveAgentTools, effectivePluginIds } from '../../shared/agent-settings'
import type { AgentCardProps } from './AgentCard'
import { AgentOptions } from './AgentOptions'
import { AgentRuntimeSettings } from './AgentRuntimeSettings'
import './agent-settings.css'

type Props = Omit<AgentCardProps, 'section' | 'manageTeam'>

const settingsTabs = [
  { id: 'model', label: 'Model' },
  { id: 'plugins', label: 'Skills' },
  { id: 'tools', label: 'Tools' },
] as const
type Section = (typeof settingsTabs)[number]['id']

export function AgentSettingsControls(props: Props) {
  const { project, member } = props
  const [section, setSection] = useState<Section>('model')
  return (
    <AgentRuntimeSettings
      key={`${project.id}:${member.id}`}
      {...props}
      tabs={{
        reset: () => setSection('model'),
        render: (model) => (
          <AgentSettingsTabs settings={props} model={model} section={section} select={setSection} />
        ),
      }}
    />
  )
}

function AgentSettingsTabs({
  settings,
  model,
  section,
  select,
}: {
  settings: Props
  model: ReactNode
  section: Section
  select(section: Section): void
}) {
  const tabId = useId()
  const { project, member } = settings
  const assigned = effectivePluginIds(project.team, member)
  const skillCount = project.team.plugins.filter(
    (plugin) => plugin.type === 'skill' && assigned.has(plugin.id),
  ).length
  const mcpCount = project.team.plugins.filter(
    (plugin) => plugin.type === 'mcp' && assigned.has(plugin.id),
  ).length
  const builtinCount = effectiveAgentTools(project.team, member).settings.builtins.length
  const counts: Record<Section, number> = {
    model: 0,
    plugins: skillCount,
    tools: mcpCount + builtinCount,
  }
  return (
    <>
      <div
        className="agent-settings-tabs"
        role="tablist"
        aria-label="Agent settings"
        onKeyDown={(event) => {
          if (event.altKey || event.ctrlKey || event.metaKey || event.nativeEvent.isComposing)
            return
          const tabs = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button'))
          const index = tabs.findIndex((tab) => tab === event.target)
          if (index < 0) return
          const next =
            event.key === 'Home'
              ? 0
              : event.key === 'End'
                ? tabs.length - 1
                : event.key === 'ArrowLeft'
                  ? (index + tabs.length - 1) % tabs.length
                  : event.key === 'ArrowRight'
                    ? (index + 1) % tabs.length
                    : -1
          if (next < 0) return
          event.preventDefault()
          tabs[next]?.focus()
        }}
      >
        {settingsTabs.map(({ id, label }) => (
          <button
            key={id}
            id={`${tabId}-${id}`}
            type="button"
            role="tab"
            aria-controls={`${tabId}-${id}-panel`}
            aria-selected={section === id}
            tabIndex={section === id ? 0 : -1}
            autoFocus={section === id}
            onFocus={() => select(id)}
            onClick={() => select(id)}
          >
            <span>{label}</span>
            {counts[id] > 0 && (
              <span className="agent-settings-tab-count" aria-hidden="true">
                {counts[id]}
              </span>
            )}
          </button>
        ))}
      </div>
      {settingsTabs.map(({ id }) => (
        <div
          key={id}
          id={`${tabId}-${id}-panel`}
          role="tabpanel"
          aria-labelledby={`${tabId}-${id}`}
          className="agent-settings-panel"
          hidden={section !== id}
        >
          {id === 'model' ? model : <AgentOptions {...settings} section={id} />}
        </div>
      ))}
    </>
  )
}
