import { Plus, Trash2 } from 'lucide-react'
import type { Plugin, TeamDefinition } from '../../shared/contracts'
import { MCP_TRANSPORT, PLUGIN_TYPE } from '../../shared/team-values'
import { newPlugin, removePlugin } from './team-editor'
import { HeaderEnvironmentEditor } from './HeaderEnvironmentEditor'

interface Props {
  team: TeamDefinition
  change(team: TeamDefinition): void
}

export function PluginEditor({ team, change }: Props) {
  const update = (plugin: Plugin): void =>
    change({
      ...team,
      plugins: team.plugins.map((item) => (item.id === plugin.id ? plugin : item)),
    })
  const add = (type: Plugin['type']): void => {
    const plugin = newPlugin(type)
    change({ ...team, plugins: [...team.plugins, plugin] })
  }
  return (
    <div className="plugin-editor">
      {team.plugins.map((plugin) => (
        <article className="plugin-card" key={plugin.id}>
          <div className="section-heading">
            <span className="eyebrow">{plugin.type} definition</span>
            <button
              className="icon-button"
              aria-label={`Delete Plugin ${plugin.name}`}
              onClick={() => change(removePlugin(team, plugin.id))}
            >
              <Trash2 size={14} />
            </button>
          </div>
          <label className="field">
            Plugin name
            <input
              value={plugin.name}
              onChange={(event) => update({ ...plugin, name: event.target.value })}
            />
          </label>
          {plugin.type === PLUGIN_TYPE.skill ? (
            <label className="field">
              Skill directory
              <input
                value={plugin.directory}
                onChange={(event) => update({ ...plugin, directory: event.target.value })}
              />
            </label>
          ) : (
            <>
              <label className="field">
                MCP transport
                <select
                  aria-label="MCP transport"
                  value={plugin.transport}
                  onChange={(event) =>
                    update({
                      ...plugin,
                      transport:
                        event.target.value === MCP_TRANSPORT.http
                          ? MCP_TRANSPORT.http
                          : MCP_TRANSPORT.stdio,
                    })
                  }
                >
                  <option value={MCP_TRANSPORT.stdio}>Local process (stdio)</option>
                  <option value={MCP_TRANSPORT.http}>HTTP service</option>
                </select>
              </label>
              {plugin.transport === MCP_TRANSPORT.stdio ? (
                <>
                  <label className="field">
                    MCP command
                    <input
                      value={plugin.command}
                      onChange={(event) => update({ ...plugin, command: event.target.value })}
                    />
                  </label>
                  <label className="field">
                    Arguments (one per line)
                    <textarea
                      rows={3}
                      value={plugin.args.join('\n')}
                      onChange={(event) =>
                        update({ ...plugin, args: event.target.value.split('\n') })
                      }
                    />
                  </label>
                </>
              ) : (
                <>
                  <label className="field">
                    MCP URL
                    <input
                      value={plugin.url}
                      onChange={(event) => update({ ...plugin, url: event.target.value })}
                    />
                  </label>
                  <HeaderEnvironmentEditor
                    value={plugin.headerEnvironment ?? {}}
                    change={(headerEnvironment) => update({ ...plugin, headerEnvironment })}
                  />
                </>
              )}
              {plugin.transport === MCP_TRANSPORT.stdio && (
                <label className="field">
                  Environment variable names (one per line; no secrets)
                  <textarea
                    rows={2}
                    value={plugin.environment.join('\n')}
                    onChange={(event) =>
                      update({ ...plugin, environment: event.target.value.split('\n') })
                    }
                  />
                </label>
              )}
            </>
          )}
          <label className="checkbox">
            <input
              type="checkbox"
              checked={plugin.enabled}
              onChange={(event) => update({ ...plugin, enabled: event.target.checked })}
            />
            Enabled
          </label>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={team.defaults.plugins.includes(plugin.id)}
              onChange={(event) =>
                change({
                  ...team,
                  defaults: {
                    ...team.defaults,
                    plugins: event.target.checked
                      ? [...team.defaults.plugins, plugin.id]
                      : team.defaults.plugins.filter((id) => id !== plugin.id),
                  },
                })
              }
            />
            Assign to Team defaults
          </label>
        </article>
      ))}
      <div className="actions">
        <button onClick={() => add(PLUGIN_TYPE.skill)}>
          <Plus size={14} />
          Add skill
        </button>
        <button onClick={() => add(PLUGIN_TYPE.mcp)}>
          <Plus size={14} />
          Add MCP
        </button>
      </div>
    </div>
  )
}
