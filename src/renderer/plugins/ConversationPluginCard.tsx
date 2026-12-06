import { useId, useState, type ReactNode } from 'react'
import { ChevronRight, Puzzle, Wrench } from 'lucide-react'
import { COMMAND } from '../../shared/command-types'
import { effectivePluginIds } from '../../shared/agent-settings'
import { isPluginBatch } from '../../shared/conversation-plugins'
import {
  errorMessage,
  type Activity,
  type Project,
  type WorkspaceSnapshot,
} from '../../shared/contracts'
import {
  MCP_ISSUE_MESSAGE,
  pluginEnvironmentNames,
  type McpPlugin,
} from '../../shared/plugin-library'
import { useAsyncAction } from '../components/useAsyncAction'
import { samePluginDefinition } from './plugin-import-target'
import { PluginChoiceHistory } from './PluginChoiceHistory'
import './conversation-plugins.css'

export interface ConversationPluginActions {
  review(activity: Activity, trigger: HTMLButtonElement): void
  repair(activityId: string, plugin: McpPlugin, trigger: HTMLButtonElement): void
  panelId: string
  panelActivityId?: string
  updateSnapshot(snapshot: WorkspaceSnapshot): void
}

interface Props {
  activity: Activity
  project: Project
  snapshot: WorkspaceSnapshot
  archived: boolean
  actions: ConversationPluginActions
}

function PluginCardSummary({
  titleId,
  title,
  icon,
  status,
  target,
  action,
}: {
  titleId: string
  title: string
  icon: ReactNode
  status: string
  target: string
  action?: string
}) {
  return (
    <summary className="conversation-plugin-summary">
      <ChevronRight className="timeline-chevron" size={14} aria-hidden="true" />
      <span className="conversation-plugin-mark">{icon}</span>
      <span className="conversation-plugin-summary-text">
        <strong id={titleId}>{title}</strong>
        <span className="conversation-plugin-meta">
          {action && <span className="conversation-plugin-action">{action}</span>}
          <span>{status}</span>
        </span>
      </span>
      <span className="conversation-plugin-target">{target}</span>
    </summary>
  )
}

export function ConversationPluginCard({ activity, project, snapshot, archived, actions }: Props) {
  const id = useId()
  const titleId = `${id}-title`
  const [error, setError] = useState('')
  const { busy, execute } = useAsyncAction({
    onStart: () => setError(''),
    onError: (failure) => setError(errorMessage(failure)),
  })
  const panelOpen = actions.panelActivityId === activity.id
  const otherPanel = Boolean(actions.panelActivityId) && !panelOpen
  const setup = activity.pluginSetup
  const issue = activity.mcpIssue
  if (setup) {
    const { proposal, result } = setup
    const batch = isPluginBatch(proposal)
    const Icon = proposal.type === 'skill' ? Puzzle : Wrench
    const member = project.team.members.find((entry) => entry.id === proposal.memberId)
    const target =
      member?.name ?? (proposal.memberId ? 'Original Agent unavailable' : 'Library only')
    const savedNames =
      !batch && result
        ? result.pluginIds.flatMap(
            (id) =>
              snapshot.settings?.global.plugins.find((entry) => entry.plugin.id === id)?.plugin
                .name ?? [],
          )
        : []
    const title =
      proposal.type === 'mcp-batch'
        ? `Connect ${proposal.services.length} MCP services`
        : batch
          ? 'Import Skill collection'
          : savedNames.length
            ? savedNames.join(', ')
            : proposal.type === 'skill'
              ? 'Import a Skill'
              : `Connect ${proposal.name}`
    const icon = (
      <Icon size={17} role="img" aria-label={proposal.type === 'skill' ? 'Skill' : 'MCP service'} />
    )
    const source = proposal.type !== 'mcp-batch' && (
      <code className="conversation-plugin-source">
        {proposal.type === 'skill' ? proposal.source.value : proposal.url}
      </code>
    )
    const retry = result?.enableRequested && !result.enabled
    const review = !archived && (!result || retry) && (
      <footer className="conversation-plugin-actions">
        <button
          type="button"
          className="primary"
          disabled={otherPanel}
          aria-expanded={panelOpen}
          aria-controls={panelOpen ? actions.panelId : undefined}
          onClick={(event) => actions.review(activity, event.currentTarget)}
        >
          {retry
            ? 'Retry enabling'
            : proposal.type === 'skill'
              ? batch
                ? 'Review Skill collection'
                : 'Review Skill import'
              : batch
                ? 'Review MCP services'
                : 'Review MCP setup'}
        </button>
      </footer>
    )
    const choices = <PluginChoiceHistory choices={activity.pluginChoices} />
    if (result) {
      const added = result.pluginIds.length - (result.reused ?? 0)
      const addedLabel =
        proposal.type === 'skill'
          ? added === 1
            ? 'Skill'
            : 'Skills'
          : added === 1
            ? 'MCP service'
            : 'MCP services'
      const status = retry ? 'Saved, not enabled' : result.enabled ? 'Enabled' : 'Saved to library'
      return (
        <details
          id={id}
          className="conversation-plugin-card"
          aria-labelledby={titleId}
          data-issue={retry || undefined}
        >
          <PluginCardSummary
            titleId={titleId}
            title={title}
            icon={icon}
            status={status}
            target={target}
          />
          <div className="conversation-plugin-body">
            {batch && source}
            <p className="muted" role="status">
              {[
                ...(!batch ? ['Added to library'] : added ? [`${added} ${addedLabel} added`] : []),
                ...(result.reused ? [`${result.reused} already in library`] : []),
                ...(proposal.type === 'mcp'
                  ? [result.checked ? 'Connection verified' : 'Connection not checked']
                  : []),
                ...(proposal.type === 'mcp-batch'
                  ? [`${result.verified ?? 0}/${result.pluginIds.length} connections verified`]
                  : []),
                result.enabled ? `Enabled for ${target}` : 'Not enabled from this card',
              ].join(' / ')}
            </p>
            {review}
            {choices}
          </div>
        </details>
      )
    }

    return (
      <section id={id} className="conversation-plugin-card" aria-labelledby={titleId} tabIndex={-1}>
        <header className="conversation-plugin-heading">
          <span className="conversation-plugin-mark">{icon}</span>
          <div>
            <h2 id={titleId}>{title}</h2>
            <div className="conversation-plugin-meta">
              <span className="conversation-plugin-action">Add</span>
              <span>Review required</span>
            </div>
          </div>
          <span className="conversation-plugin-target">{target}</span>
        </header>
        {source}
        <p className="muted" role="status">
          Nothing has been installed or enabled.
        </p>
        {review}
        {choices}
      </section>
    )
  }
  if (!issue) return null

  const member = project.team.members.find((entry) => entry.id === activity.memberId)
  const plugin = project.team.plugins.find(
    (entry) => entry.id === issue.pluginId && entry.type === 'mcp',
  )
  const libraryPlugin = snapshot.settings?.global.plugins.find(
    (entry) => entry.plugin.id === issue.pluginId,
  )?.plugin
  const service = plugin?.name ?? libraryPlugin?.name ?? 'MCP service'
  const attached =
    member && plugin?.type === 'mcp' && effectivePluginIds(project.team, member).has(plugin.id)
  const disabled = Boolean(issue.tool && member?.tools?.disabled?.includes(issue.tool.id))
  const removed = issue.removed || !attached || disabled
  const kind = issue.check?.kind ?? issue.kind
  const credentialIssue =
    kind === 'credentials-rejected' ||
    kind === 'credentials-required' ||
    kind === 'insufficient-scope'
  const canRepair =
    credentialIssue &&
    plugin?.type === 'mcp' &&
    libraryPlugin?.type === 'mcp' &&
    samePluginDefinition(libraryPlugin, plugin) &&
    pluginEnvironmentNames(plugin).length > 0
  const title = issue.tool ? `${service} / ${issue.tool.name}` : service
  const action = removed ? 'Remove' : credentialIssue || kind === 'forbidden' ? 'Auth' : 'Check'
  const state = removed
    ? issue.tool
      ? 'Tool stopped for this Agent'
      : 'Service detached from this Agent'
    : issue.check?.ready
      ? issue.tool
        ? 'Tool still unverified'
        : 'Connection verified'
      : 'MCP needs attention'
  const run = (type: typeof COMMAND.checkMcpIssue | typeof COMMAND.removeMcpIssueCapability) =>
    void execute(async () =>
      actions.updateSnapshot(await window.cohort.command({ type, activityId: activity.id })),
    )

  return (
    <details
      id={id}
      className="conversation-plugin-card conversation-plugin-recovery"
      data-issue={(!removed && !issue.check?.ready) || undefined}
      aria-labelledby={titleId}
    >
      <PluginCardSummary
        titleId={titleId}
        title={title}
        icon={<Wrench size={17} role="img" aria-label={issue.tool ? 'MCP tool' : 'MCP service'} />}
        action={action}
        status={state}
        target={member?.name ?? 'Original Agent'}
      />
      <div className="conversation-plugin-body">
        <p className="muted">Original failure: {MCP_ISSUE_MESSAGE[issue.kind]}</p>
        {removed && (
          <p className="muted">
            The library entry and other Agents are unchanged. You can re-enable it from Tools.
          </p>
        )}
        {!activity.pluginChoices?.length && issue.check?.ready && (
          <p className="muted">
            {issue.tool
              ? 'Connection verified, but this tool and its permissions were not tested. No tools were called.'
              : 'Connection verified. No tools were called.'}
          </p>
        )}
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {!archived && !removed && (
          <>
            {plugin?.type === 'mcp' && plugin.transport === 'stdio' && (
              <p className="muted">
                Checking runs <code>{JSON.stringify([plugin.command, ...plugin.args])}</code> on
                this device.
              </p>
            )}
            <footer className="conversation-plugin-actions">
              {canRepair && (
                <button
                  type="button"
                  className="primary"
                  disabled={busy || otherPanel}
                  aria-expanded={panelOpen}
                  aria-controls={panelOpen ? actions.panelId : undefined}
                  onClick={(event) =>
                    actions.repair(activity.id, libraryPlugin, event.currentTarget)
                  }
                >
                  Update credentials
                </button>
              )}
              <button
                type="button"
                disabled={busy || panelOpen}
                onClick={() => run(COMMAND.checkMcpIssue)}
              >
                {busy
                  ? 'Working…'
                  : plugin?.type === 'mcp' && plugin.transport === 'stdio'
                    ? 'Start and check'
                    : 'Check connection'}
              </button>
              <button
                type="button"
                disabled={busy || panelOpen}
                onClick={() => run(COMMAND.removeMcpIssueCapability)}
              >
                {issue.tool ? 'Turn off this tool' : 'Remove service from Agent'}
              </button>
            </footer>
          </>
        )}
        <PluginChoiceHistory choices={activity.pluginChoices} tool={Boolean(issue.tool)} />
      </div>
    </details>
  )
}
