import { createHash, randomUUID } from 'node:crypto'
import { realpath } from 'node:fs/promises'
import { dirname } from 'node:path'
import { parseDocument } from 'yaml'
import {
  PLUGIN_LIBRARY_LIMIT,
  pluginEnvironmentNames,
  type McpPlugin,
  type PluginLibraryEntry,
} from '../../shared/plugin-library'
import {
  TOOL_IMPORT_PREVIEW_UNAVAILABLE,
  toolImportCommitSchema,
  type ToolImportCandidate,
  type ToolImportCatalogue,
  type ToolImportCommit,
  type ToolImportPreview,
  type ToolImportProgress,
  type ToolImportSelection,
} from '../../shared/tool-import'
import { PluginLibrary } from './plugin-library'
import { SkillImporter, skillFingerprint, skillPreview, type SkillPlan } from './skill-importer'
import { MAX_SKILL_SNAPSHOT_FILES } from './skill-sources'
import {
  ManualToolSource,
  defaultToolSourceEnvironment,
  sourceError,
  sourcePathKey,
  toolSourceAdapters,
  type RegisteredToolSource,
  type ToolSourceAdapter,
  type ToolSourceContext,
  type ToolSourceEnvironment,
  type ToolSourceResource,
} from './sources'
import type { McpImportDraft } from '../../shared/plugin-config'

type PreparedCapability = {
  source: RegisteredToolSource['public']
  candidate: ToolImportCandidate
  key: string
  fingerprint: string
} & (
  | { kind: 'skill'; skill: SkillPlan }
  | {
      kind: 'mcp'
      draft: McpImportDraft
      revision?: string
      project?: ToolSourceContext['project']
    }
)
interface PreviewRecord {
  plans: Map<string, PreparedCapability>
  installing: boolean
}
const MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}
function sorted(value: Record<string, string> | undefined) {
  return value
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
    : undefined
}
function mcpFingerprint(draft: McpImportDraft): string {
  const { plugin } = draft
  return hash({
    transport: plugin.transport,
    command: plugin.command,
    args: plugin.args,
    cwd: plugin.cwd,
    url: plugin.url,
    enabled: plugin.enabled,
    environment: [...plugin.environment].sort(),
    environmentAliases: sorted(plugin.environmentAliases),
    headerEnvironment: sorted(plugin.headerEnvironment),
    headerPrefixes: sorted(plugin.headerPrefixes),
  })
}
function blankCandidate(resource: ToolSourceResource): ToolImportCandidate {
  return {
    id: randomUUID(),
    kind: resource.kind,
    name: resource.name,
    description: '',
    enabled: true,
    origins: [resource.origin],
    duplicate: 'new',
    availability: 'unsupported',
    warnings: [],
    files: [],
    scripts: [],
    credentialNames: [],
    availableCredentialNames: [],
  }
}
function mergeOrigins(
  candidate: ToolImportCandidate,
  origins: ToolImportCandidate['origins'],
): void {
  for (const origin of origins)
    if (
      !candidate.origins.some((existing) => JSON.stringify(existing) === JSON.stringify(origin))
    ) {
      if (candidate.origins.length >= 16) {
        const warning = 'Only the first 16 origins are shown.'
        if (!candidate.warnings.includes(warning)) candidate.warnings.push(warning)
        return
      }
      candidate.origins.push(origin)
    }
}
export function portableSkill(plan: SkillPlan): void {
  const content = plan.files.find((file) => file.path === 'SKILL.md')!.content!.toString('utf8')
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content.replace(/^\uFEFF/, ''))
  const document = parseDocument(match?.[1] ?? '')
  for (const field of [
    'context',
    'agent',
    'hooks',
    'allowed-tools',
    'disable-model-invocation',
    'user-invocable',
  ])
    if (document.has(field))
      throw new Error(
        `The Skill uses ${field}, which cannot be imported without changing its behavior.`,
      )
  if (/!`[^`]+`/.test(content))
    throw new Error(
      'Dynamic Skill command preprocessing is not supported and will not be executed.',
    )
}

async function resourceIdentity(resource: ToolSourceResource, platform: NodeJS.Platform) {
  const location =
    resource.canonicalLocation ??
    (await realpath(
      resource.kind === 'skill' && 'directory' in resource
        ? resource.directory
        : resource.origin.location,
    ))
  return hash([
    resource.kind,
    sourcePathKey(location, platform),
    ...(resource.kind === 'mcp' ? [resource.section, resource.name] : []),
  ])
}

export interface McpUpdateSource {
  plugin: McpPlugin
  fingerprint: string
  revision?: string
}

export class ToolCapabilityImporter {
  private readonly sources = new Map<string, RegisteredToolSource>()
  private readonly previews = new Map<string, PreviewRecord>()
  private readonly adapters: readonly ToolSourceAdapter[]
  private readonly manual: ManualToolSource
  private discoveryGeneration = 0
  progress: ToolImportProgress | null = null

  constructor(
    private readonly skills: SkillImporter,
    private readonly library: PluginLibrary,
    private readonly environment: ToolSourceEnvironment = defaultToolSourceEnvironment(),
    adapters = toolSourceAdapters(),
  ) {
    this.manual = new ManualToolSource(adapters)
    this.adapters = [...adapters, this.manual]
    if (new Set(this.adapters.map((adapter) => adapter.id)).size !== this.adapters.length)
      throw new Error('Import source identifiers must be unique.')
  }

  async discover(project?: ToolSourceContext['project']): Promise<ToolImportCatalogue> {
    const generation = ++this.discoveryGeneration
    this.sources.clear()
    const context = { ...this.environment, ...(project ? { project } : {}) }
    const adapters = this.adapters
    const results = await Promise.allSettled(adapters.map((adapter) => adapter.discover(context)))
    if (generation !== this.discoveryGeneration)
      throw new Error('Source discovery was superseded. Try again.')
    const catalogue: ToolImportCatalogue = {
      tools: adapters.map((adapter) => ({ id: adapter.id, label: adapter.label })),
      sources: [],
    }
    for (let index = 0; index < results.length; index++) {
      const result = results[index]!
      if (result.status === 'rejected') {
        catalogue.sources.push({
          id: randomUUID(),
          toolId: adapters[index]!.id,
          label: 'Source discovery failed',
          scope: 'user',
          location: context.home,
          displayPath: null,
          status: 'error',
          kinds: [],
          message: sourceError(result.reason),
        })
      } else {
        for (const source of result.value) {
          this.sources.set(source.public.id, source)
          catalogue.sources.push(source.public)
        }
      }
    }
    if (catalogue.sources.length > 190) {
      const omitted = catalogue.sources.splice(190)
      for (const source of omitted) this.sources.delete(source.id)
      catalogue.sources.push({
        id: randomUUID(),
        toolId: omitted[0]!.toolId,
        label: 'Source discovery limit',
        scope: 'user',
        location: context.home,
        displayPath: null,
        status: 'error',
        kinds: [],
        message: `${omitted.length} additional source locations are not shown. Choose a native file or folder manually.`,
      })
    }
    return catalogue
  }

  async registerChosenSource(
    selection: ToolImportSelection,
    path: string,
    project?: ToolSourceContext['project'],
  ) {
    const source = await this.manual.register(
      {
        location: path,
        root: { directory: dirname(path), label: 'Manually selected' },
        kind: selection.kind,
        scope: 'manual',
        label: `Selected ${selection.kind === 'skill' ? 'Skill directory' : 'MCP file'}`,
      },
      { ...this.environment, ...(project ? { project } : {}) },
    )
    if (source.public.status === 'not-found')
      throw new Error('The selected source is no longer available. Choose it again.')
    if (this.sources.size >= 200)
      throw new Error('At most 200 source locations can be selected. Reopen the importer.')
    this.sources.set(source.public.id, source)
    return source.public
  }

  mcpUpdateReader() {
    let cached: { key: string; resources: Map<string, McpUpdateSource | string> } | undefined
    return async (entry: PluginLibraryEntry, signal: AbortSignal): Promise<McpUpdateSource> => {
      const imported = entry.source.importedFrom
      if (!imported) throw new Error('This MCP service has no saved configuration source.')
      for (const origin of imported.origins) {
        signal.throwIfAborted()
        const context = { ...this.environment, project: imported.project }
        const key = JSON.stringify([origin.toolId, origin.scope, origin.location, context.project])
        if (cached?.key !== key) {
          let sources: RegisteredToolSource[] = []
          if (origin.scope === 'manual') {
            sources = [
              await this.manual.register(
                {
                  location: origin.location,
                  root: { directory: dirname(origin.location), label: origin.label },
                  label: origin.label,
                  kind: 'mcp',
                  scope: 'manual',
                },
                context,
              ),
            ]
          } else if (origin.scope === 'user' || context.project) {
            const adapter = this.adapters.find((item) => item.id === origin.toolId)
            const location = sourcePathKey(origin.location, context.platform)
            sources = ((await adapter?.discover(context)) ?? []).filter(
              (source) =>
                source.definition.kind === 'mcp' &&
                source.definition.scope === origin.scope &&
                sourcePathKey(source.definition.location, context.platform) === location,
            )
          }
          const resources = new Map<string, McpUpdateSource | string>()
          for (const source of sources) {
            if (source.public.status === 'not-found') continue
            for (const resource of await source.adapter.scan(source, signal)) {
              if (resource.kind !== 'mcp') continue
              const identity = await resourceIdentity(resource, context.platform)
              resources.set(
                identity,
                'unsupported' in resource
                  ? resource.unsupported
                  : !resource.draft.plugin.enabled
                    ? 'The saved MCP service is disabled at its source.'
                    : {
                        plugin: resource.draft.plugin,
                        fingerprint: mcpFingerprint(resource.draft),
                        revision: resource.revision,
                      },
              )
            }
          }
          cached = { key, resources }
        }
        const resource = cached.resources.get(imported.key)
        if (typeof resource === 'string') throw new Error(resource)
        if (resource) return resource
      }
      throw new Error(
        'The original MCP definition or workspace context was not found. Review or re-import its source configuration.',
      )
    }
  }

  async preview(sourceIds: string[], signal: AbortSignal): Promise<ToolImportPreview> {
    if (
      !sourceIds.length ||
      new Set(sourceIds).size !== sourceIds.length ||
      sourceIds.some((id) => !this.sources.has(id))
    )
      throw new Error('Select valid source locations from the current discovery.')
    const selectedSources = sourceIds.map((id) => ({ id, source: this.sources.get(id)! }))
    const candidates: ToolImportCandidate[] = []
    const plans = new Map<string, PreparedCapability>()
    const byIdentity = new Map<string, PreparedCapability>()
    const unsupportedByIdentity = new Map<string, ToolImportCandidate>()
    const skillSnapshots = new Map<string, SkillPlan>()
    const issues: ToolImportPreview['issues'] = []
    const settings = await this.library.settingsStore.global()
    let bytes = 0
    let files = 0
    for (const { id: sourceId, source } of selectedSources) {
      signal.throwIfAborted()
      let resources: ToolSourceResource[]
      try {
        resources = await source.adapter.scan(source, signal)
      } catch (error) {
        signal.throwIfAborted()
        issues.push({ sourceId, message: sourceError(error) })
        continue
      }
      for (const resource of resources) {
        signal.throwIfAborted()
        if (candidates.length >= PLUGIN_LIBRARY_LIMIT) {
          issues.push({
            sourceId,
            message: `Preview limit of ${PLUGIN_LIBRARY_LIMIT} items reached. Select fewer sources to see the remaining items.`,
          })
          break
        }
        let candidate = blankCandidate(resource)
        let prepared: PreparedCapability
        try {
          const key = await resourceIdentity(resource, source.context.platform)
          candidate.identity = key
          if ('unsupported' in resource) throw new Error(resource.unsupported)
          if (resource.kind === 'skill') {
            let skill = skillSnapshots.get(key)
            if (!skill) {
              skill = await this.skills.prepareLocalSkill(resource.directory, signal)
              portableSkill(skill)
              const size = skill.files.reduce(
                (total, file) => total + (file.content?.length ?? 0),
                0,
              )
              if (bytes + size > MAX_SNAPSHOT_BYTES)
                throw new Error('The combined Skill snapshot exceeds 32 MiB. Select fewer Skills.')
              if (files + skill.files.length > MAX_SKILL_SNAPSHOT_FILES)
                throw new Error(
                  `The combined Skill snapshot exceeds ${MAX_SKILL_SNAPSHOT_FILES} files. Select fewer Skills.`,
                )
              bytes += size
              files += skill.files.length
              skillSnapshots.set(key, skill)
            }
            const preview = skillPreview(skill)
            candidate = {
              ...candidate,
              name: skill.name,
              description: skill.description,
              files: preview.files,
              scripts: preview.scripts,
              availability: 'importable',
              warnings: [...resource.warnings, ...(skill.warnings ?? [])],
            }
            prepared = {
              candidate,
              key,
              source: source.public,
              fingerprint: skillFingerprint(skill),
              kind: 'skill',
              skill,
            }
          } else {
            const { draft } = resource
            const names = pluginEnvironmentNames(draft.plugin)
            const missing = names.filter(
              (name) =>
                !source.context.environment[draft.plugin.environmentAliases?.[name] ?? name],
            )
            candidate = {
              ...candidate,
              name: draft.plugin.name,
              enabled: draft.plugin.enabled,
              availability: missing.length ? 'configuration-required' : 'importable',
              credentialNames: names,
              availableCredentialNames: Object.keys(draft.credentials),
              connection: {
                transport: draft.plugin.transport,
                command: draft.plugin.command,
                args: [...draft.plugin.args],
                url: draft.plugin.url,
                ...(draft.plugin.cwd ? { cwd: draft.plugin.cwd } : {}),
              },
              warnings: [...resource.warnings],
            }
            prepared = {
              candidate,
              key,
              source: source.public,
              fingerprint: mcpFingerprint(draft),
              kind: 'mcp',
              draft,
              revision: resource.revision,
              project: source.context.project,
            }
          }
          candidate.identity = prepared.key
          const identical = byIdentity.get(`${prepared.key}:${prepared.fingerprint}`)
          if (identical) {
            mergeOrigins(identical.candidate, candidate.origins)
            continue
          }
          const previous = settings.plugins.filter(
            (entry) => entry.source.importedFrom?.key === prepared.key,
          )
          candidate.duplicate = previous.some(
            (entry) => entry.source.importedFrom?.fingerprint === prepared.fingerprint,
          )
            ? 'existing'
            : previous.length
              ? 'changed'
              : 'new'
          if (candidate.duplicate === 'changed')
            candidate.warnings.push(
              'The source changed since import. Import creates a separate copy; existing Plugins are never replaced.',
            )
          if (resource.kind === 'mcp')
            candidate.warnings.push(
              'Credential values are not compared for duplicates. Update existing credentials in Configure.',
            )
          byIdentity.set(`${prepared.key}:${prepared.fingerprint}`, prepared)
          plans.set(candidate.id, prepared)
        } catch (error) {
          signal.throwIfAborted()
          candidate.availability = 'unsupported'
          candidate.warnings = [sourceError(error)]
        }
        if (candidate.availability === 'unsupported' && candidate.identity) {
          const failureKey = hash([candidate.identity, candidate.warnings])
          const previous = unsupportedByIdentity.get(failureKey)
          if (previous) {
            mergeOrigins(previous, candidate.origins)
            continue
          }
          unsupportedByIdentity.set(failureKey, candidate)
        }
        candidates.push(candidate)
      }
    }
    if (this.previews.size >= 3) {
      const available = [...this.previews].find(([, preview]) => !preview.installing)
      if (!available) throw new Error('Finish an active import before scanning another source.')
      this.previews.delete(available[0])
    }
    const id = randomUUID()
    this.previews.set(id, { plans, installing: false })
    return { id, candidates, issues }
  }

  async commit(
    request: ToolImportCommit,
    signal: AbortSignal,
    publish: () => void,
  ): Promise<ToolImportProgress> {
    const input = toolImportCommitSchema.parse(request)
    const preview = this.previews.get(input.previewId)
    if (!preview) throw new Error(TOOL_IMPORT_PREVIEW_UNAVAILABLE)
    if (preview.installing) throw new Error('This import is already in progress.')
    if (
      new Set(input.selected).size !== input.selected.length ||
      new Set(input.copyConfiguredValues).size !== input.copyConfiguredValues.length ||
      input.selected.some((id) => !preview.plans.has(id)) ||
      input.copyConfiguredValues.some(
        (id) => !input.selected.includes(id) || preview.plans.get(id)?.kind !== 'mcp',
      )
    )
      throw new Error('Select supported capabilities and credential options from this preview.')
    preview.installing = true
    const progress: ToolImportProgress = {
      previewId: input.previewId,
      status: 'importing',
      total: input.selected.length,
      imported: [],
      resolved: [],
      skipped: [],
      message: 'Importing approved snapshots into your Plugin library.',
    }
    this.progress = progress
    publish()
    try {
      const settings = await this.library.settingsStore.global()
      const selected = input.selected.map((id) => preview.plans.get(id)!)
      const pending = selected.filter((plan) => {
        const existing = settings.plugins.find(
          (entry) =>
            entry.source.importedFrom?.key === plan.key &&
            entry.source.importedFrom.fingerprint === plan.fingerprint,
        )
        if (existing) {
          progress.skipped.push(plan.candidate.id)
          progress.resolved.push({
            candidateId: plan.candidate.id,
            pluginId: existing.plugin.id,
            name: existing.plugin.name,
            kind: plan.kind,
          })
        }
        return !existing
      })
      if (settings.plugins.length + pending.length > PLUGIN_LIBRARY_LIMIT)
        throw new Error(
          `The Plugin library would exceed ${PLUGIN_LIBRARY_LIMIT} items. Remove items or select fewer capabilities.`,
        )
      const bySource = new Map<string, PreparedCapability[]>()
      for (const plan of pending) {
        const group = bySource.get(plan.source.id)
        if (group) group.push(plan)
        else bySource.set(plan.source.id, [plan])
      }
      const failures: string[] = []
      for (const group of bySource.values()) {
        for (let offset = 0; offset < group.length; offset += 30) {
          signal.throwIfAborted()
          const batch = group.slice(offset, offset + 30)
          let imported: ToolImportProgress['imported']
          try {
            imported = await this.saveBatch(batch, input, signal)
          } catch (error) {
            signal.throwIfAborted()
            if (error instanceof AggregateError) throw error
            const source = group[0]!.source
            const label =
              source.scope === 'manual'
                ? (source.displayPath?.relative ?? source.label)
                : source.label
            failures.push(`${label}: ${sourceError(error)}`)
            break
          }
          progress.imported.push(...imported)
          progress.resolved.push(...imported)
          publish()
        }
      }
      if (failures.length) throw new Error(failures.join('; '))
      progress.status = 'complete'
      progress.message =
        'Import complete. No Agents were enabled and no tools or scripts were started.'
      this.previews.delete(input.previewId)
      publish()
      return progress
    } catch (error) {
      progress.status = 'failed'
      const retry =
        error instanceof AggregateError
          ? ''
          : ' Retry uses the same approved snapshots and skips saved items.'
      progress.message = `${progress.imported.length} imported, ${progress.skipped.length} already imported; ${progress.total - progress.imported.length - progress.skipped.length} remaining items were not saved. ${sourceError(error)}${retry}`
      publish()
      throw new Error(progress.message, { cause: error })
    } finally {
      preview.installing = false
    }
  }

  private async saveBatch(
    batch: PreparedCapability[],
    input: ToolImportCommit,
    signal: AbortSignal,
  ): Promise<ToolImportProgress['imported']> {
    const skillPlans = batch.filter((plan) => plan.kind === 'skill')
    for (const plan of skillPlans)
      plan.skill.source = {
        ...plan.skill.source,
        importedFrom: {
          key: plan.key,
          fingerprint: plan.fingerprint,
          origins: plan.candidate.origins,
        },
      }
    const mcpEntries = batch
      .filter((plan) => plan.kind === 'mcp')
      .map((plan) => ({
        plan,
        entry: {
          plugin: { ...plan.draft.plugin, id: randomUUID() },
          source: {
            type: 'local' as const,
            location: plan.candidate.origins[0]!.location,
            ...(plan.revision ? { revision: plan.revision } : {}),
            importedFrom: {
              key: plan.key,
              fingerprint: plan.fingerprint,
              origins: plan.candidate.origins,
              ...(plan.project ? { project: plan.project } : {}),
            },
          },
          addedAt: Date.now(),
        },
      }))
    const credentials = Object.fromEntries(
      mcpEntries
        .filter(({ plan }) => input.copyConfiguredValues.includes(plan.candidate.id))
        .map(({ plan, entry }) => [entry.plugin.id, plan.draft.credentials]),
    )
    let savedSkills: PluginLibraryEntry[] = []
    const persist = async (entries: PluginLibraryEntry[]) => {
      await this.library.add([...entries, ...mcpEntries.map(({ entry }) => entry)], credentials)
    }
    if (skillPlans.length)
      savedSkills = await this.skills.installPrepared(
        skillPlans.map((plan) => plan.skill),
        signal,
        persist,
      )
    else await persist([])
    const imported: ToolImportProgress['imported'] = []
    for (let index = 0; index < skillPlans.length; index++)
      imported.push({
        candidateId: skillPlans[index]!.candidate.id,
        pluginId: savedSkills[index]!.plugin.id,
        name: savedSkills[index]!.plugin.name,
        kind: 'skill',
      })
    for (const { plan, entry } of mcpEntries)
      imported.push({
        candidateId: plan.candidate.id,
        pluginId: entry.plugin.id,
        name: entry.plugin.name,
        kind: 'mcp',
      })
    return imported
  }

  discard(previewId: string): void {
    const preview = this.previews.get(previewId)
    if (preview?.installing)
      throw new Error('Wait for the active import before closing its preview.')
    this.previews.delete(previewId)
  }
  clear(): void {
    this.discoveryGeneration++
    this.sources.clear()
    for (const [id, preview] of this.previews) if (!preview.installing) this.previews.delete(id)
  }
}
