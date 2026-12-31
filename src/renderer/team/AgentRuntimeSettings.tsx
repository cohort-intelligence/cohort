import { useEffect, useId, useRef, type ReactNode } from 'react'
import { ChevronDown, SlidersHorizontal } from 'lucide-react'
import { errorMessage, teamSchema, type TeamMember } from '../../shared/contracts'
import {
  agentRuntimeDraftDirty,
  agentRuntimeDraftStale,
  syncAgentRuntimeDraft,
  type AgentCardDraft,
} from '../../shared/agent-drafts'
import {
  agentRuntimeSettings,
  effectiveModel,
  effectiveProvider,
} from '../../shared/agent-settings'
import { providerLabel } from '../../shared/provider-runtime'
import { catalogModel, providerModelConnection } from '../../shared/model-connections'
import { isNativeAccountProvider, MODEL_PROVIDER } from '../../shared/model-provider'
import { Popover } from '../components/Popover'
import { useProviderModels, useProviderProfiles } from '../providers/ProviderContext'
import { ProviderLogo } from '../providers/ProviderLogo'
import { resolveProvider } from '../providers/provider-settings'
import type { AgentCardProps } from './AgentCard'
import { effortError, MemberRuntimeFields } from './MemberRuntimeFields'
import { isPersonal } from '../../shared/personal'

type Props = Pick<
  AgentCardProps,
  'project' | 'member' | 'connection' | 'draft' | 'changeDraft' | 'save'
> & { tabs?: { render(model: ReactNode): ReactNode; reset(): void } }

export function AgentRuntimeSettings(props: Props) {
  const { project, member, connection, draft, tabs } = props
  const personal = isPersonal(project)
  const profiles = useProviderProfiles()
  const { connections, manage } = useProviderModels()
  const latest = useRef({ ...props, profiles, connections })
  latest.current = { ...props, profiles, connections }
  const inFlight = useRef(false)
  const savingControl = useRef<HTMLSelectElement | null>(null)
  useEffect(() => {
    if (draft.saving) return
    const control = savingControl.current
    savingControl.current = null
    if (document.activeElement === document.body && control?.closest(':popover-open'))
      control.focus({ preventScroll: true })
  }, [draft.saving])
  const edited = useRef(false)
  const composing = useRef(false)
  const feedbackId = useId()
  const stale = !draft.saving && agentRuntimeDraftStale(draft, project.team, member)
  const profile = { ...member, ...agentRuntimeSettings(draft.value.member) }
  const reference = effectiveProvider(project.team, member)
  const provider = resolveProvider(reference, profiles)
  const providerName = providerLabel(reference, [...profiles])
  const model = effectiveModel(project.team, member)
  const source = providerModelConnection(reference, profiles, connections)
  const models =
    source?.models ?? (provider?.type === MODEL_PROVIDER.copilot ? connection.models : [])
  const modelLabel = catalogModel(models, model)?.name ?? model ?? 'Choose model'
  const effort = model ? member.reasoningEffort : null
  const effortLabel = effort ? `${effort.charAt(0).toUpperCase()}${effort.slice(1)}` : null
  const runtimeLabel = `${providerName} / ${modelLabel}${effort ? ` / ${effort}` : ''}`
  const description = [
    model ? `${modelLabel}, ${providerName}.` : null,
    effortLabel ? `Reasoning effort: ${effortLabel}.` : null,
    tabs ? 'Also includes Skills and Tools settings.' : null,
  ]
    .filter(Boolean)
    .join(' ')
  const updateDraft = (update: (current: AgentCardDraft) => AgentCardDraft): void => {
    latest.current.draft = update(latest.current.draft)
    latest.current.changeDraft(update)
  }
  const change = (changed: TeamMember): void => {
    edited.current = true
    updateDraft((current) => ({
      ...current,
      value: {
        ...current.value,
        member: { ...current.value.member, ...agentRuntimeSettings(changed) },
      },
      error: null,
    }))
  }
  const submit = async (): Promise<void> => {
    const { project, member, connection, draft, profiles, connections, save } = latest.current
    if (
      !edited.current ||
      inFlight.current ||
      draft.saving ||
      composing.current ||
      !agentRuntimeDraftDirty(draft)
    )
      return
    if (agentRuntimeDraftStale(draft, project.team, member)) return
    const profile = { ...member, ...agentRuntimeSettings(draft.value.member) }
    const parsed = teamSchema.safeParse({
      ...project.team,
      members: project.team.members.map((item) => (item.id === member.id ? profile : item)),
    })
    if (!parsed.success) {
      updateDraft((current) => ({
        ...current,
        error: parsed.error.issues.map((issue) => issue.message).join('\n'),
      }))
      return
    }
    const capabilityError = effortError(profile, connection, parsed.data, profiles, connections)
    if (capabilityError) {
      updateDraft((current) => ({ ...current, error: capabilityError }))
      return
    }
    inFlight.current = true
    updateDraft((current) => ({ ...current, saving: true, error: null }))
    try {
      if (await save(parsed.data, false)) {
        const savedMember = parsed.data.members.find((item) => item.id === member.id)!
        updateDraft((current) => syncAgentRuntimeDraft(current, parsed.data, savedMember))
        edited.current = false
      } else {
        updateDraft((current) => ({
          ...current,
          error:
            'Agent configuration was not saved. See the workspace error for the backend reason; your edits remain here.',
        }))
      }
    } catch (failure) {
      updateDraft((current) => ({ ...current, error: errorMessage(failure) }))
    } finally {
      updateDraft((current) => ({ ...current, saving: false }))
      inFlight.current = false
    }
  }
  useEffect(
    () => () => {
      void submit()
    },
    [],
  )

  return (
    <Popover
      label={personal && !tabs ? 'Model settings' : 'Agent settings'}
      trigger={
        <>
          {provider && isNativeAccountProvider(provider) && (
            <ProviderLogo provider={provider.type} size={16} />
          )}
          <span className="agent-runtime-model-name">{modelLabel}</span>
          {effortLabel && <span className="agent-runtime-effort">{effortLabel}</span>}
          <ChevronDown size={12} aria-hidden="true" />
        </>
      }
      triggerProps={{
        className: 'agent-settings-trigger agent-runtime-trigger',
        'data-slash-trigger': 'model',
        'aria-label': `Configure model for ${member.name}`,
        'aria-description': description || undefined,
        title: runtimeLabel,
        onClick: tabs
          ? (event) => {
              if (!event.currentTarget.popoverTargetElement?.matches(':popover-open')) tabs.reset()
            }
          : undefined,
      }}
      className={`agent-settings-popover agent-runtime-popover${tabs ? ' agent-settings-tabbed' : ''}`}
      onClose={() => void submit()}
    >
      {() => {
        const form = (
          <form
            className="agent-runtime-options"
            noValidate
            aria-busy={draft.saving}
            onSubmit={(event) => {
              event.preventDefault()
              edited.current = true
              void submit()
            }}
            onChange={(event) => {
              if (event.target instanceof HTMLSelectElement) {
                savingControl.current =
                  event.target === document.activeElement ? event.target : null
                void submit()
              }
            }}
            onBlur={(event) => {
              if (event.target instanceof HTMLInputElement) void submit()
            }}
            onKeyDown={(event) => {
              if (
                event.target instanceof HTMLInputElement &&
                event.key === 'Enter' &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault()
                event.currentTarget.requestSubmit()
              }
            }}
            onCompositionStart={() => {
              composing.current = true
            }}
            onCompositionEnd={() => {
              composing.current = false
            }}
          >
            <div className="agent-runtime-scroll">
              <div id={feedbackId}>
                {stale ? (
                  <p className="warning" role="alert">
                    Saved runtime configuration changed elsewhere. Your draft is retained.
                    <button
                      type="button"
                      className="text-link"
                      onClick={() => {
                        edited.current = false
                        updateDraft((current) =>
                          syncAgentRuntimeDraft(current, project.team, member),
                        )
                      }}
                    >
                      Reload saved settings
                    </button>
                  </p>
                ) : draft.error ? (
                  <p className="error" role="alert">
                    {draft.error}
                    <button type="submit" className="text-link" disabled={draft.saving}>
                      Retry save
                    </button>
                  </p>
                ) : null}
              </div>
              <fieldset
                className="agent-card-fields"
                aria-label="Model configuration"
                aria-describedby={stale || draft.error ? feedbackId : undefined}
                disabled={draft.saving || stale}
              >
                <MemberRuntimeFields
                  compact
                  personal={personal}
                  team={project.team}
                  member={profile}
                  connection={connection}
                  change={change}
                />
              </fieldset>
            </div>
            <div className="agent-options-actions agent-options-footer">
              <button
                type="button"
                className="text-link agent-options-library-link"
                data-popover-return="manage-providers"
                onClick={(event) => manage(event.currentTarget)}
              >
                <SlidersHorizontal size={12} aria-hidden="true" />
                <span>Manage providers</span>
              </button>
            </div>
          </form>
        )
        return tabs ? tabs.render(form) : form
      }}
    </Popover>
  )
}
