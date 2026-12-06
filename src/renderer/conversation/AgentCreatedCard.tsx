import { useId } from 'react'
import {
  ArrowRight,
  ChevronRight,
  Puzzle,
  SlidersHorizontal,
  UserRoundCog,
  UserRoundPlus,
  Wrench,
} from 'lucide-react'
import type { AgentCreation, AgentUpdate } from '../../shared/agent-setup'
import type { TeamMember } from '../../shared/contracts'
import type { PluginCheck } from '../../shared/plugin-library'
import { roleLabels } from '../team/team-editor'
import './agent-created-card.css'

const CAPABILITY_PREVIEW_LIMIT = 3
type Capability = AgentCreation['capabilities'][number]

const mcpStatusLabels: Record<PluginCheck['status'], string> = {
  unchecked: 'Not checked',
  ready: 'Last check passed',
  'configuration-required': 'Needs configuration',
  'missing-dependency': 'Missing dependency',
  'connection-failed': 'Last check failed',
}

interface Props {
  creation: AgentCreation | AgentUpdate
  kind?: 'created' | 'updated'
  member?: TeamMember
  openAgent?(memberId: string): void
  configureAgent?(memberId: string, source?: HTMLElement): void
}

export function AgentCreatedCard({
  creation,
  kind = 'created',
  member,
  openAgent,
  configureAgent,
}: Props) {
  const headingId = useId()
  const { name, role, instructionsPreview, runtime, capabilities } = creation
  const updated = kind === 'updated'
  const changedFields = 'changedFields' in creation ? creation.changedFields : []
  const runtimeSummary = runtime
    ? `${runtime.providerName} / ${runtime.model ?? 'Runtime default'}${
        runtime.reasoningEffort ? ` / ${runtime.reasoningEffort}` : ''
      }`
    : null
  const skills: Capability[] = []
  const mcpIssues: Capability[] = []
  const otherMcp: Capability[] = []
  for (const capability of capabilities) {
    const { type, status } = capability
    if (type === 'skill') skills.push(capability)
    else if (
      status === 'configuration-required' ||
      status === 'missing-dependency' ||
      status === 'connection-failed'
    )
      mcpIssues.push(capability)
    else otherMcp.push(capability)
  }
  const skillCount = skills.length
  const mcpCount = mcpIssues.length + otherMcp.length
  const counts = capabilities.length
    ? `${skillCount} ${skillCount === 1 ? 'Skill' : 'Skills'} and ${mcpCount} MCP ${mcpCount === 1 ? 'service' : 'services'}`
    : 'No Skills or MCP assigned'
  const BadgeIcon = updated ? UserRoundCog : UserRoundPlus

  return (
    <section className="conversation-agent-card" aria-labelledby={headingId}>
      <header className="conversation-agent-heading">
        <div className="conversation-agent-identity">
          <span className="conversation-agent-mark">
            <BadgeIcon size={14} aria-hidden="true" />
          </span>
          <div className="conversation-agent-summary">
            <div className="conversation-agent-title-row">
              <h2 id={headingId}>{name}</h2>
              <span className="conversation-agent-badge">
                {updated ? 'Agent updated' : 'Agent created'}
              </span>
            </div>
            <div className="conversation-agent-meta muted">
              {updated && changedFields.length > 0 && (
                <>
                  <span>Updated: {changedFields.join(', ')}</span>
                  <span className="conversation-agent-sep" aria-hidden="true">
                    ·
                  </span>
                </>
              )}
              <span>
                {roleLabels[role]} / {counts}
                {mcpIssues.length > 0 && (
                  <>
                    {' '}
                    <span className="conversation-agent-attention">
                      ({mcpIssues.length} needed attention{updated ? '' : ' at creation'})
                    </span>
                  </>
                )}
              </span>
              {runtimeSummary && (
                <>
                  <span className="conversation-agent-sep" aria-hidden="true">
                    ·
                  </span>
                  <span className="conversation-agent-runtime">{runtimeSummary}</span>
                </>
              )}
            </div>
          </div>
        </div>
        {member ? (
          <div className="conversation-agent-actions">
            {configureAgent && (
              <button
                type="button"
                className="conversation-agent-configure"
                aria-label={`Configure Agent: ${name}`}
                onClick={(event) => configureAgent(member.id, event.currentTarget)}
              >
                <SlidersHorizontal size={12} aria-hidden="true" />
                Configure
              </button>
            )}
            {openAgent && (
              <button
                type="button"
                className="conversation-agent-open"
                aria-label={`Open Agent: ${name}`}
                onClick={() => openAgent(member.id)}
              >
                Open Agent <ArrowRight size={13} aria-hidden="true" />
              </button>
            )}
          </div>
        ) : (
          <span className="conversation-agent-removed muted">No longer on this Team</span>
        )}
      </header>
      <details className="conversation-agent-details">
        <summary>
          <ChevronRight size={12} aria-hidden="true" />
          {updated ? 'Updated setup' : 'Setup at creation'}
        </summary>
        <div className="conversation-agent-setup">
          <div>
            <h3>Instructions</h3>
            <p>{instructionsPreview}</p>
          </div>
          {capabilities.length > 0 && (
            <div className="conversation-agent-capabilities">
              <CapabilityPreview type="skill" capabilities={skills} />
              <CapabilityPreview type="mcp" capabilities={[...mcpIssues, ...otherMcp]} />
            </div>
          )}
        </div>
      </details>
    </section>
  )
}

function CapabilityPreview({
  type,
  capabilities,
}: {
  type: Capability['type']
  capabilities: Capability[]
}) {
  const headingId = useId()
  if (!capabilities.length) return null
  const isSkill = type === 'skill'
  const Icon = isSkill ? Puzzle : Wrench
  const remaining = capabilities.length - CAPABILITY_PREVIEW_LIMIT

  return (
    <div>
      <h3 id={headingId}>
        <Icon size={14} aria-hidden="true" />
        {isSkill ? 'Skills' : 'MCP services'}
      </h3>
      <ul role="list" aria-labelledby={headingId}>
        {capabilities.slice(0, CAPABILITY_PREVIEW_LIMIT).map(({ id, name, status }) => (
          <li key={id}>
            {name}
            {!isSkill && (
              <>
                {' '}
                <span className="muted">{mcpStatusLabels[status]}</span>
              </>
            )}
          </li>
        ))}
      </ul>
      {remaining > 0 && <p className="conversation-agent-more muted">+{remaining} more</p>}
    </div>
  )
}
