import { createElement, useId } from 'react'
import { ChevronDown } from 'lucide-react'
import type { TeamDefinition, TeamMember, WorkspaceSnapshot } from '../../shared/contracts'
import { effectiveModel, effectiveProvider } from '../../shared/agent-settings'
import {
  COPILOT_PROVIDER,
  MODEL_PROVIDER,
  isNativeAccountProvider,
  sameProvider,
  type ProviderProfile,
} from '../../shared/model-provider'
import { MODEL_REASONING_EFFORT, SESSION_REASONING_EFFORT } from '../../shared/runtime-values'
import { HARNESS_KIND } from '../../shared/team-values'
import { useProviderModels, useProviderProfiles } from '../providers/ProviderContext'
import { resolveProvider } from '../providers/provider-settings'
import { withMemberProvider } from '../providers/runtime-settings'
import { ProviderFields } from '../providers/ProviderFields'
import {
  CURSOR_DEFAULT_EFFORT_ERROR,
  GEMINI_DEFAULT_EFFORT_ERROR,
  providerRuntime,
} from '../../shared/provider-runtime'
import {
  catalogModel,
  providerModelConnection,
  type ModelConnection,
} from '../../shared/model-connections'
import { ModelSelect } from '../providers/ModelSelect'

function windowSize(tokens?: number): string {
  if (!tokens) return ''
  const size =
    tokens % 1_000_000 === 0
      ? `${tokens / 1_000_000}M`
      : tokens % 1000 === 0
        ? `${tokens / 1000}K`
        : tokens.toLocaleString('en-US')
  return ` (${size})`
}

const claudeEfforts = [
  SESSION_REASONING_EFFORT.low,
  SESSION_REASONING_EFFORT.medium,
  SESSION_REASONING_EFFORT.high,
  SESSION_REASONING_EFFORT.xhigh,
  SESSION_REASONING_EFFORT.max,
]

export function effortError(
  member: TeamMember,
  connection: WorkspaceSnapshot['connection'],
  team?: TeamDefinition,
  profiles: readonly ProviderProfile[] = [],
  connections: readonly ModelConnection[] = [],
): string | null {
  const modelId = team ? effectiveModel(team, member) : member.model
  const reference = team ? effectiveProvider(team, member) : member.provider
  const provider = reference
    ? resolveProvider(reference, profiles)
    : { type: MODEL_PROVIDER.copilot }
  if (!provider) return `${member.name}: this connection is unavailable. Choose another Provider.`
  const runtime = providerRuntime(provider)
  if (provider.type !== MODEL_PROVIDER.copilot && !modelId?.trim())
    return `${member.name}: choose a model from this Provider's list.`
  const source = reference ? providerModelConnection(reference, profiles, connections) : undefined
  const models =
    source?.models ?? (provider.type === MODEL_PROVIDER.copilot ? connection.models : [])
  const model = catalogModel(models, modelId)
  if (modelId && models.length && !model)
    return `${member.name}: choose an available model from this Provider's list.`
  if (runtime === HARNESS_KIND.cursor && member.reasoningEffort)
    return `${member.name}: ${CURSOR_DEFAULT_EFFORT_ERROR}`
  if (runtime === HARNESS_KIND.gemini && member.reasoningEffort)
    return `${member.name}: ${GEMINI_DEFAULT_EFFORT_ERROR}`
  if (
    isNativeAccountProvider(provider) &&
    member.reasoningEffort &&
    model &&
    (model.supportsReasoningEffort === false ||
      (model.supportedReasoningEfforts &&
        !model.supportedReasoningEfforts.includes(member.reasoningEffort)))
  )
    return `${member.name}: this model does not support ${member.reasoningEffort}. Use a supported effort or the model default.`
  if (runtime === HARNESS_KIND.claudeCode)
    return !member.reasoningEffort ||
      Object.values(SESSION_REASONING_EFFORT).some((effort) => effort === member.reasoningEffort)
      ? null
      : `${member.name}: Claude Code SDK effort must be low, medium, high, xhigh or max.`
  if (provider.type !== MODEL_PROVIDER.copilot) return null
  if (!member.reasoningEffort) return null
  return model?.supportsReasoningEffort === true &&
    model.supportedReasoningEfforts?.includes(member.reasoningEffort)
    ? null
    : `${member.name}: choose an explicit discovered model supporting ${member.reasoningEffort}, or use default reasoning effort.`
}

interface Props {
  team: TeamDefinition
  member: TeamMember
  connection: WorkspaceSnapshot['connection']
  change(member: TeamMember): void
  compact?: boolean
  personal?: boolean
}

export function MemberRuntimeFields({
  team,
  member,
  connection,
  change,
  compact = false,
  personal = false,
}: Props) {
  const profiles = useProviderProfiles()
  const { connections } = useProviderModels()
  const defaultProvider = team.defaults.provider ?? COPILOT_PROVIDER
  const reference = effectiveProvider(team, member)
  const provider = resolveProvider(reference, profiles)
  const runtime = provider ? providerRuntime(provider) : undefined
  const inheritedModel = effectiveModel(team, { ...member, model: null })
  const modelId = effectiveModel(team, member)
  const allowRuntimeDefault =
    (!compact || personal) && !inheritedModel && provider?.type === MODEL_PROVIDER.copilot
  const source = providerModelConnection(reference, profiles, connections)
  const models =
    source?.models ?? (provider?.type === MODEL_PROVIDER.copilot ? connection.models : [])
  const model = catalogModel(models, modelId)
  const discoveredEfforts =
    model?.supportsReasoningEffort === true ? (model.supportedReasoningEfforts ?? []) : []
  const efforts =
    !runtime || runtime === HARNESS_KIND.gemini || runtime === HARNESS_KIND.cursor
      ? []
      : provider && isNativeAccountProvider(provider)
        ? discoveredEfforts.filter((effort) => effort !== MODEL_REASONING_EFFORT.none)
        : runtime === HARNESS_KIND.claudeCode
          ? claudeEfforts
          : Object.values(SESSION_REASONING_EFFORT)
  const invalidEffort = compact
    ? null
    : effortError(member, connection, team, profiles, connections)
  const effortId = useId()
  const contextId = useId()
  const windows = isNativeAccountProvider(reference) ? model?.contextWindows : undefined
  const longVariant = modelId && windows?.longAliases?.includes(modelId)
  const effortDisabled = !member.reasoningEffort && efforts.length === 0
  const status = source ?? (provider?.type === MODEL_PROVIDER.copilot ? connection : undefined)
  return (
    <>
      <ProviderFields
        value={reference}
        compact={compact}
        status={status}
        change={(nextProvider) =>
          change(
            withMemberProvider(
              member,
              member.settingsMode !== 'explicit' && sameProvider(nextProvider, defaultProvider)
                ? undefined
                : nextProvider,
            ),
          )
        }
      />
      <ModelSelect
        accountInProvider={compact && isNativeAccountProvider(reference)}
        provider={reference}
        connection={connection}
        value={longVariant ? model!.id : modelId}
        label="Model"
        allowEmpty={allowRuntimeDefault}
        emptyLabel={allowRuntimeDefault ? 'Runtime default' : 'Choose a model'}
        required={provider?.type !== MODEL_PROVIDER.copilot && !inheritedModel}
        change={(selectedModel) => {
          const nextModel =
            inheritedModel && selectedModel === inheritedModel ? null : selectedModel
          const selected = catalogModel(models, nextModel ?? inheritedModel)
          change({
            ...member,
            model: nextModel,
            contextTier:
              isNativeAccountProvider(reference) && selected?.contextWindows
                ? member.contextTier
                : undefined,
            reasoningEffort:
              member.reasoningEffort &&
              selected?.supportsReasoningEffort &&
              selected.supportedReasoningEfforts?.includes(member.reasoningEffort)
                ? member.reasoningEffort
                : null,
          })
        }}
      />
      <div className={`field${effortDisabled ? ' field-muted' : ''}`}>
        <div className="field-label-row">
          <label htmlFor={effortId}>Reasoning effort</label>
          {effortDisabled && (
            <span className="field-hint" aria-hidden="true">
              Not configurable
            </span>
          )}
        </div>
        <select
          id={effortId}
          name="reasoningEffort"
          className="cohort-select"
          disabled={effortDisabled}
          value={member.reasoningEffort ?? ''}
          onChange={(event) =>
            change({
              ...member,
              reasoningEffort: efforts.find((item) => item === event.target.value) ?? null,
            })
          }
        >
          <button type="button" className="cohort-select-trigger">
            {createElement('selectedcontent', { className: 'cohort-select-value' })}
            <ChevronDown size={13} className="cohort-select-chevron" aria-hidden="true" />
          </button>
          <option value="">Model default</option>
          {discoveredEfforts.includes(MODEL_REASONING_EFFORT.none) && (
            <option value={MODEL_REASONING_EFFORT.none} disabled>
              none (discovery only)
            </option>
          )}
          {efforts.map((effort) => (
            <option key={effort} value={effort}>
              {effort}
            </option>
          ))}
          {member.reasoningEffort && !efforts.includes(member.reasoningEffort) && (
            <option value={member.reasoningEffort} disabled>
              {member.reasoningEffort} (unsupported)
            </option>
          )}
        </select>
      </div>
      {windows && (
        <div className="field">
          <label htmlFor={contextId}>Context window</label>
          <select
            id={contextId}
            name="contextTier"
            className="cohort-select"
            value={longVariant ? 'long' : (member.contextTier ?? '')}
            onChange={(event) =>
              change({
                ...member,
                model: longVariant ? model!.id : member.model,
                contextTier: event.target.value === 'long' ? 'long' : undefined,
              })
            }
          >
            <button type="button" className="cohort-select-trigger">
              {createElement('selectedcontent', { className: 'cohort-select-value' })}
              <ChevronDown size={13} className="cohort-select-chevron" aria-hidden="true" />
            </button>
            <option value="">Model default{windowSize(windows.defaultTokens)}</option>
            <option value="long">Long context{windowSize(windows.longTokens)}</option>
          </select>
        </div>
      )}
      {!windows && member.contextTier && (
        <button
          type="button"
          className="text-link"
          onClick={() => change({ ...member, contextTier: undefined })}
        >
          Reset unavailable model override
        </button>
      )}
      {!compact && (
        <p className="muted capability-note">
          Changing Provider resets the model and its overrides.
        </p>
      )}
      {invalidEffort && (
        <p className="warning" role="alert">
          {invalidEffort}
          {member.reasoningEffort && (
            <button
              type="button"
              className="text-link"
              onClick={() => change({ ...member, reasoningEffort: null })}
            >
              Reset effort to default
            </button>
          )}
        </p>
      )}
    </>
  )
}
