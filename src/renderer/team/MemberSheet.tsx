import { useLayoutEffect, useState } from 'react'
import { effectiveModel, effectivePluginIds, effectiveProvider } from '../../shared/agent-settings'
import { createAgentCardDraft } from '../../shared/agent-drafts'
import { providerLabel, providerRuntime } from '../../shared/provider-runtime'
import { useNativeDialog } from '../components/useNativeDialog'
import { useProviderProfiles } from '../providers/ProviderContext'
import { resolveProvider } from '../providers/provider-settings'
import { AgentCard, type AgentCardProps } from './AgentCard'

interface Props extends Omit<AgentCardProps, 'draft' | 'changeDraft' | 'section'> {
  suspended: boolean
  close(): void
  reply?(): void
  remove?(): void
}

export function MemberSheet({ close, reply, remove, suspended, ...props }: Props) {
  const { project, member, run } = props
  const dialog = useNativeDialog()
  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    if (suspended && element.open) element.close()
    else if (!suspended && !element.open) element.showModal()
  }, [dialog, suspended])
  const [draft, changeDraft] = useState(() => createAgentCardDraft(project.team, member))
  const profiles = useProviderProfiles()
  const profile = draft.value.member
  const reference = effectiveProvider(project.team, profile)
  const provider = resolveProvider(reference, profiles)
  const assigned = effectivePluginIds(project.team, profile)
  const capabilities = draft.value.plugins.filter((plugin) => assigned.has(plugin.id))
  return (
    <dialog
      className="modal member-sheet"
      ref={dialog}
      aria-label={`Member details: ${member.name}`}
      onClose={(event) => {
        if (!suspended && !event.currentTarget.open) close()
      }}
      onCancel={(event) => {
        if (draft.saving) event.preventDefault()
      }}
    >
      <header className="agent-create-header">
        <h2>Project Team</h2>
        <span className="truncate muted">{project.name}</span>
        {reply && (
          <button
            type="button"
            disabled={draft.saving}
            onClick={() => {
              close()
              reply()
            }}
          >
            @ Ask
          </button>
        )}
      </header>
      <AgentCard
        {...props}
        draft={draft}
        changeDraft={changeDraft}
        summary={
          <>
            <p>
              {providerLabel(reference, profiles)} ·{' '}
              {effectiveModel(project.team, profile) ?? 'Model default'}
            </p>
            <p>
              Harness: <strong>{provider ? providerRuntime(provider) : 'Unavailable'}</strong> ·
              Selected by Provider
            </p>
            {(['skill', 'mcp'] as const).map((type) => (
              <p key={type}>
                <strong>{type === 'skill' ? 'Skills' : 'MCP'}: </strong>
                {capabilities
                  .filter((p) => p.type === type)
                  .map((p) => p.name + (p.enabled ? '' : ' (disabled)'))
                  .join(', ') || 'None'}
              </p>
            ))}
          </>
        }
        cancel={() => dialog.current?.requestClose()}
        remove={!run ? remove : undefined}
      />
    </dialog>
  )
}
