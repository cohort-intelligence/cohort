import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'

import { errorMessage, type WorkspaceSnapshot } from '../../shared/contracts'
import { COMMAND } from '../../shared/command-types'
import { parseMcpConfiguration, type McpImportDraft } from '../../shared/plugin-config'
import {
  CONVERSATION_MCP_AUTHORIZATION,
  conversationMcpUrl,
  isPluginBatch,
  type PluginProposal,
} from '../../shared/conversation-plugins'
import {
  mcpPluginSchema,
  PLUGIN_LIBRARY_LIMIT,
  SKILL_PREVIEW_UNAVAILABLE,
  type PluginCheck,
  type SkillImportPreview,
  type SkillImportSource,
} from '../../shared/plugin-library'

import { useAsyncAction } from '../components/useAsyncAction'
import { pluginError } from './plugin-errors'
import {
  applyImportedPlugins,
  pluginTargetError,
  pluginTargetState,
  type PluginImportTarget,
} from './plugin-import-target'

export function inferSkillSource(raw: string): SkillImportSource {
  const trimmed = raw.trim()
  if (/^https?:\/\//i.test(trimmed)) return { type: 'github', value: trimmed }
  if (/^github\.com\//i.test(trimmed)) return { type: 'github', value: `https://${trimmed}` }
  return { type: 'local', value: trimmed }
}

interface PluginImportContext {
  type: 'skill' | 'mcp'
  target?: PluginImportTarget
  setup?: { id: string; proposal: PluginProposal }
  direct: boolean
  snapshot: WorkspaceSnapshot
  updateSnapshot(snapshot: WorkspaceSnapshot): void
  added(): void
}
export function usePluginImport({
  type,
  target,
  setup,
  direct,
  snapshot,
  updateSnapshot,
  added,
}: PluginImportContext) {
  const collection =
    setup?.proposal.type === 'skill' && setup.proposal.collection ? setup.proposal : undefined
  const batch = isPluginBatch(setup?.proposal)
  const [error, setError] = useState<string | null>(null)
  const [value, setSourceValue] = useState(
    setup?.proposal.type === 'skill' ? setup.proposal.source.value : '',
  )
  const [preview, setPreview] = useState<SkillImportPreview | null>(null)
  const approvedSkill = useRef<SkillImportPreview | null>(null)
  const setValue = (next: string): void => {
    if (next !== value) approvedSkill.current = null
    setSourceValue(next)
  }
  const [needsRefresh, setNeedsRefresh] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const [method, setMethod] = useState<'http' | 'config' | 'stdio'>('http')
  const [name, setName] = useState(
    setup?.proposal.type === 'mcp' ? setup.proposal.name : 'Third-party tools',
  )
  const [url, setUrl] = useState(setup?.proposal.type === 'mcp' ? setup.proposal.url : '')
  const [command, setCommand] = useState('')
  const [args, setArgs] = useState('')
  const [environment, setEnvironment] = useState('')
  const [configuration, setConfiguration] = useState('')
  const [authentication, setAuthentication] = useState(
    setup?.proposal.type === 'mcp' && Boolean(setup.proposal.authentication),
  )
  const [header, setHeader] = useState('Authorization')
  const [headerVariable, setHeaderVariable] = useState(CONVERSATION_MCP_AUTHORIZATION)
  const parseMcpSource = useCallback((): McpImportDraft[] => {
    if (method === 'config') return parseMcpConfiguration(configuration)
    if (setup) conversationMcpUrl.parse(url)
    return [
      {
        plugin: mcpPluginSchema.parse({
          id: crypto.randomUUID(),
          type: 'mcp',
          name,
          enabled: true,
          transport: method,
          command: method === 'stdio' ? command : '',
          args: method === 'stdio' ? args.split('\n').filter(Boolean) : [],
          url: method === 'http' ? url : '',
          environment:
            method === 'stdio'
              ? environment
                  .split('\n')
                  .map((value) => value.trim())
                  .filter(Boolean)
              : [],
          ...(method === 'http'
            ? { headerEnvironment: authentication ? { [header]: headerVariable } : {} }
            : {}),
        }),
        credentials: {},
      },
    ]
  }, [
    args,
    authentication,
    command,
    configuration,
    environment,
    header,
    headerVariable,
    method,
    name,
    setup,
    url,
  ])
  const mcpInputReady =
    method === 'config'
      ? Boolean(configuration.trim())
      : Boolean(
          name.trim() &&
          (method === 'stdio'
            ? command.trim()
            : url.trim() && (!authentication || (header.trim() && headerVariable.trim()))),
        )
  const inlineSource = useMemo(() => {
    if (!direct || type !== 'mcp' || !mcpInputReady) return null
    try {
      return { drafts: parseMcpSource(), error: null }
    } catch (failure) {
      return { drafts: [], error: errorMessage(failure) }
    }
  }, [direct, type, mcpInputReady, parseMcpSource])
  const [previousSource, setPreviousSource] = useState(inlineSource)
  const [drafts, setDrafts] = useState<McpImportDraft[]>(() =>
    setup?.proposal.type === 'mcp-batch'
      ? setup.proposal.services.map((service) => ({
          plugin: mcpPluginSchema.parse({
            id: crypto.randomUUID(),
            type: 'mcp',
            name: service.name,
            enabled: true,
            transport: 'http',
            url: service.url,
            headerEnvironment: service.authentication
              ? { Authorization: CONVERSATION_MCP_AUTHORIZATION }
              : {},
          }),
          credentials: {},
        }))
      : [],
  )
  const [selected, setSelected] = useState(() => drafts.map(({ plugin }) => plugin.id))
  const [checks, setChecks] = useState<Record<string, PluginCheck>>({})
  const [checkingId, setCheckingId] = useState<string | null>(null)
  if (inlineSource !== previousSource) {
    // Checks and credentials only apply to the exact source that produced these drafts.
    setPreviousSource(inlineSource)
    setDrafts(inlineSource?.drafts ?? [])
    setSelected(inlineSource?.drafts.map((draft) => draft.plugin.id) ?? [])
    setChecks({})
    setError(null)
  }
  const previousImport = snapshot.activities.find((item) => item.id === setup?.id)?.pluginSetup
    ?.result
  const [imported, setImported] = useState<string[] | null>(previousImport?.pluginIds ?? null)
  const importedRef = useRef<string[] | null>(previousImport?.pluginIds ?? null)
  const project = snapshot.projects.find((project) => project.id === target?.projectId)
  const destination = target ? pluginTargetState(snapshot, target) : undefined
  const member = destination?.member
  const selectedIds = new Set(selected)
  const existingIds = new Set(
    preview?.skills.flatMap((skill) =>
      skill.existingPluginId && selectedIds.has(skill.id) ? [skill.existingPluginId] : [],
    ),
  )
  const library = snapshot.settings?.global.plugins ?? []
  const newCount = selected.length - existingIds.size
  const librarySlots = PLUGIN_LIBRARY_LIMIT - library.length
  const libraryError =
    newCount > librarySlots
      ? `The library has ${librarySlots} ${librarySlots === 1 ? 'slot' : 'slots'} left. Select fewer to add.`
      : null
  const targetError =
    pluginTargetError(snapshot, target) ??
    (batch &&
    destination &&
    library.some(({ plugin }) => existingIds.has(plugin.id) && !plugin.enabled)
      ? 'A selected Skill is disabled in the library. Deselect it or add to the library only.'
      : null)
  const ready = !imported && (type === 'skill' ? Boolean(preview) : drafts.length > 0)
  const canAdd =
    direct && type === 'skill'
      ? Boolean(value.trim())
      : !needsRefresh && selected.length > 0 && !libraryError
  const verifiedCount = drafts.filter(
    ({ plugin }) => selectedIds.has(plugin.id) && checks[plugin.id]?.status === 'ready',
  ).length
  const checked = type === 'skill' || verifiedCount === selected.length
  const availableCount = preview?.skills.length ?? drafts.length
  const blocked = Boolean(snapshot.settings?.globalError)
  const { busy, execute } = useAsyncAction({
    onStart: () => {
      setError(null)
      setNotice(null)
    },
    onError: (failure) => {
      let message = errorMessage(failure)
      if (!importedRef.current && type === 'skill' && message.includes(SKILL_PREVIEW_UNAVAILABLE)) {
        if (direct) {
          approvedSkill.current = null
          message = 'The Skill source snapshot is no longer available. Try adding it again.'
        } else if (preview) {
          setNeedsRefresh(true)
          message = `${SKILL_PREVIEW_UNAVAILABLE} Your source and selections have been kept.`
        }
      }
      setError(
        pluginError(
          importedRef.current
            ? `Capabilities are saved in the library, but were not ${setup ? 'enabled' : 'selected'} for the Agent. Retry without importing again. ${message}`
            : message,
          drafts.map((draft) => draft.credentials),
        ),
      )
    },
  })
  const prepare = (refresh = false): void => {
    void execute(async () => {
      if (type === 'skill') {
        const previous =
          refresh && preview
            ? new Set(
                preview.skills
                  .filter((skill) => selected.includes(skill.id))
                  .map((skill) => JSON.stringify([skill.source, skill.name])),
              )
            : null
        const result = await window.cohort.previewSkills(
          collection?.source ?? inferSkillSource(value),
          collection ? setup?.id : undefined,
        )
        setPreview(result)
        setSelected(
          result.skills
            .filter(
              (skill) => !previous || previous.has(JSON.stringify([skill.source, skill.name])),
            )
            .map((skill) => skill.id),
        )
        setNeedsRefresh(false)
        if (refresh)
          setNotice(
            'Preview refreshed. Selections were kept where possible. Review the Skills before adding.',
          )
      } else {
        const result = parseMcpSource()
        setDrafts(result)
        setSelected(result.map((draft) => draft.plugin.id))
        setChecks({})
      }
    })
  }
  const readCollection = useEffectEvent(prepare)
  const startedCollection = useRef(false)
  useEffect(() => {
    if (!collection || imported || startedCollection.current) return
    startedCollection.current = true
    readCollection()
  }, [collection, imported])
  const add = (enable: boolean): void => {
    void execute(async () => {
      if (enable && targetError) throw new Error(targetError)
      let next = snapshot
      let ids = importedRef.current
      const needsAssignment = !setup || Boolean(ids)
      if (!ids) {
        if (libraryError) throw new Error(libraryError)
        if (!canAdd) throw new Error('Provide a source and select at least one capability to add.')
        if (enable && target && !target.draft && !checked)
          throw new Error('Check the selected tool services before enabling them.')
        const skillPreview =
          type === 'skill'
            ? direct
              ? (approvedSkill.current ??= await window.cohort.previewSkills(
                  inferSkillSource(value),
                ))
              : preview
            : null
        if (type === 'skill' && !skillPreview)
          throw new Error('Read the Skill source before adding it.')
        if (direct && skillPreview && skillPreview.skills.length > librarySlots)
          throw new Error(
            `The library has room for ${librarySlots} more Plugins. Use the global library to select fewer Skills.`,
          )
        const requestId = crypto.randomUUID()
        const proposed = setup ? { setupId: setup.id, setupEnable: enable } : {}
        try {
          next = skillPreview
            ? await window.cohort.command({
                type: COMMAND.importSkills,
                requestId,
                ...proposed,
                previewId: skillPreview.id,
                selected: direct ? skillPreview.skills.map((skill) => skill.id) : selected,
              })
            : await window.cohort.command({
                type: COMMAND.addMcpPlugins,
                requestId,
                ...proposed,
                plugins: drafts.filter((draft) => selected.includes(draft.plugin.id)),
              })
        } catch (failure) {
          const current = await window.cohort.bootstrap()
          updateSnapshot(current)
          if (current.pluginImportResult?.requestId === requestId) {
            importedRef.current = current.pluginImportResult.pluginIds
            setImported(importedRef.current)
          }
          throw failure
        }
        updateSnapshot(next)
        if (next.pluginImportResult?.requestId !== requestId)
          throw new Error(
            'The import did not return its saved resource IDs. Check the library before retrying.',
          )
        ids = next.pluginImportResult.pluginIds
        importedRef.current = ids
        setImported(ids)
      } else {
        next = await window.cohort.bootstrap()
        updateSnapshot(next)
      }
      if (enable && target && needsAssignment)
        await applyImportedPlugins(next, ids, target, updateSnapshot, setup?.id)
      added()
    })
  }
  const toggle = (id: string, enabled: boolean): void =>
    setSelected((current) =>
      enabled ? [...new Set([...current, id])] : current.filter((item) => item !== id),
    )
  const check = (draft: McpImportDraft): void => {
    void execute(async () => {
      setCheckingId(draft.plugin.id)
      try {
        const result = await window.cohort.checkPlugin(draft)
        setChecks((current) => ({ ...current, [draft.plugin.id]: result }))
      } finally {
        setCheckingId(null)
      }
    })
  }
  return {
    error,
    batch,
    availableCount,
    verifiedCount,
    libraryError,
    conversationSetup: Boolean(setup),
    setError,
    value,
    setValue,
    preview,
    setPreview,
    needsRefresh,
    setNeedsRefresh,
    notice,
    setNotice,
    selected,
    setSelected,
    method,
    setMethod,
    name,
    setName,
    url,
    setUrl,
    command,
    setCommand,
    args,
    setArgs,
    environment,
    setEnvironment,
    configuration,
    setConfiguration,
    authentication,
    setAuthentication,
    header,
    setHeader,
    headerVariable,
    setHeaderVariable,
    drafts,
    setDrafts,
    checks,
    checkingId,
    setChecks,
    project,
    member,
    ready,
    canAdd,
    sourceError: inlineSource?.error,
    checked,
    imported,
    targetError,
    blocked,
    busy,
    execute,
    prepare,
    add,
    toggle,
    check,
  }
}
export type PluginImportState = ReturnType<typeof usePluginImport>
