import { createHash } from 'node:crypto'
import { relative } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { effectivePluginIds } from '../../shared/agent-settings'
import { errorMessage, type Project } from '../../shared/contracts'
import {
  pluginVersionLabel,
  type McpPlugin,
  type PluginCheck,
  type PluginLibraryEntry,
} from '../../shared/plugin-library'
import {
  canUpdatePlugin,
  PLUGIN_UPDATE_PREVIEW_UNAVAILABLE,
  type PluginUpdateItem,
  type PluginUpdatePreview,
  type PluginUpdateRequest,
  type PluginUpdateResult,
} from '../../shared/plugin-updates'
import { mcpConnectionBinding } from '../plugins/plugin-connection'
import {
  skillDescription,
  skillFingerprint,
  type SkillImporter,
  type SkillReplacement,
} from '../plugins/skill-importer'
import { MAX_SKILL_SNAPSHOT_BYTES, MAX_SKILL_SNAPSHOT_FILES } from '../plugins/skill-sources'
import { portableSkill, type ToolCapabilityImporter } from '../plugins/tool-capability-importer'
import { redactToolText } from '../tools/redaction'
import type { PluginDiscovery } from '../tools/services'

interface ProposedUpdate {
  next: PluginLibraryEntry
  skill?: SkillReplacement
  discovery?: PluginDiscovery & { authorization: string }
  connectionChanged?: boolean
  changes: string[]
}

export interface ReviewedPluginUpdate extends ProposedUpdate {
  previous: PluginLibraryEntry
  impact: string
}

interface Review {
  id: string
  updates: Map<string, ReviewedPluginUpdate>
}

function limited(values: string[], max: number): string[] {
  return values.length <= max
    ? values
    : [...values.slice(0, max - 1), `${values.length - max + 1} more`]
}

export function updateImpact(entry: PluginLibraryEntry, projects: readonly Project[]) {
  const affected: string[] = []
  const preserved: string[] = []
  const followers: Project[] = []
  const references = []
  const { plugin } = entry
  for (const project of projects) {
    const saved = project.team.plugins.find(({ id }) => id === plugin.id)
    if (!saved) continue
    const follows =
      saved.type === 'skill' && plugin.type === 'skill'
        ? !relative(saved.directory, plugin.directory)
        : saved.type === 'mcp' &&
          plugin.type === 'mcp' &&
          mcpConnectionBinding(saved) === mcpConnectionBinding(plugin)
    const agents = follows
      ? project.team.members.filter((member) =>
          effectivePluginIds(project.team, member).has(plugin.id),
        )
      : []
    if (follows) {
      followers.push(project)
      affected.push(...agents.map((member) => `${project.name} / ${member.name}`))
    } else preserved.push(project.name)
    references.push({
      id: project.id,
      name: project.name,
      saved,
      agents: agents.map(({ id, name }) => [id, name]),
      hash: project.settingsHash,
    })
  }
  return {
    followers,
    affected: limited(affected, 20),
    preserved: limited(preserved, 20),
    key: createHash('sha256').update(JSON.stringify(references)).digest('hex'),
  }
}

function connectionChanges(previous: McpPlugin, next: McpPlugin): string[] {
  const changes = []
  const address = (plugin: McpPlugin) => {
    const url = new URL(plugin.url)
    return `${url.origin}${url.pathname}${url.search ? ' (query not shown)' : ''}`
  }
  if (previous.transport !== next.transport)
    changes.push(`Transport: ${previous.transport} -> ${next.transport}`)
  if (next.transport === 'http' && previous.url !== next.url)
    changes.push(`New service address: ${address(next)}`)
  if (next.transport === 'stdio' && previous.command !== next.command)
    changes.push(`New command: ${next.command}`)
  if (!isDeepStrictEqual(previous.args, next.args)) changes.push('Command arguments changed.')
  if (previous.cwd !== next.cwd) changes.push('The working directory changed.')
  const credentialFields = [
    'environment',
    'environmentAliases',
    'headerEnvironment',
    'headerPrefixes',
  ] as const
  if (
    !changes.length ||
    credentialFields.some((key) => !isDeepStrictEqual(previous[key], next[key]))
  )
    changes.push('Connection credential fields or headers changed.')
  return changes.map((change) => redactToolText(change).slice(0, 512))
}

export function readyMcpCheck(plugin: McpPlugin, discovery: PluginDiscovery): PluginCheck {
  return {
    id: plugin.id,
    status: 'ready',
    checkedAt: Date.now(),
    message: 'Connected and discovered tools. No tools were called.',
    ...(discovery.version ? { version: discovery.version } : {}),
    tools: discovery.tools.map((tool) => ({
      id: tool.id,
      name: tool.id.slice(tool.id.lastIndexOf('/') + 1),
      description: tool.description ?? plugin.name,
    })),
  }
}

export class WorkspacePluginUpdates {
  private review?: Review
  private scan?: { id: string; abort: AbortController }
  private applying = false

  constructor(
    private readonly skills: SkillImporter,
    private readonly sources: ToolCapabilityImporter,
    private readonly shutdown: AbortSignal,
    private readonly discover: (
      plugin: McpPlugin,
      signal: AbortSignal,
    ) => Promise<NonNullable<ProposedUpdate['discovery']>>,
  ) {}

  cancel(id: string): void {
    if (this.scan?.id === id) this.scan.abort.abort()
    if (this.review?.id === id && !this.applying) this.review = undefined
  }

  clear(): void {
    this.scan?.abort.abort()
    this.review = undefined
  }

  async preview(
    request: PluginUpdateRequest,
    library: readonly PluginLibraryEntry[],
    projects: () => readonly Project[],
  ): Promise<PluginUpdatePreview> {
    if (this.scan || this.applying) throw new Error('An update check is already in progress.')
    const entries = request.pluginId
      ? library.filter(({ plugin }) => plugin.id === request.pluginId)
      : library
    if (request.pluginId && !entries.length) throw new Error('This Plugin is no longer saved.')
    if (
      request.githubRef &&
      (entries[0]?.plugin.type !== 'skill' || entries[0].source.type !== 'github')
    )
      throw new Error('Choose a branch or commit only for a GitHub Skill.')
    this.review = undefined
    const abort = new AbortController()
    this.scan = { id: request.id, abort }
    const signal = AbortSignal.any([this.shutdown, abort.signal])
    const deadline = AbortSignal.timeout(120_000)
    const updates = new Map<string, ReviewedPluginUpdate>()
    const items: PluginUpdateItem[] = []
    const readMcp = this.sources.mcpUpdateReader()
    let bytes = 0
    let files = 0
    try {
      for (const entry of entries) {
        signal.throwIfAborted()
        const { plugin } = entry
        const row = {
          id: plugin.id,
          name: plugin.name,
          currentVersion: pluginVersionLabel(entry),
          changes: [],
          affected: [],
          preserved: [],
        }
        try {
          if (!canUpdatePlugin(entry)) {
            items.push({
              ...row,
              status: 'skipped',
              message: 'No update source. cohort does not run local package upgrades.',
            })
            continue
          }
          if (entry.source.type === 'github' && !entry.source.ref && !request.githubRef) {
            items.push({
              ...row,
              status: 'skipped',
              message: 'Choose a GitHub branch or commit in the individual update review.',
            })
            continue
          }
          if (deadline.aborted) {
            items.push({
              ...row,
              status: 'skipped',
              message: 'The batch check timed out. Check this Plugin individually.',
            })
            continue
          }
          const itemSignal = AbortSignal.any([signal, deadline, AbortSignal.timeout(45_000)])
          const proposal = await this.propose(entry, readMcp, itemSignal, request)
          itemSignal.throwIfAborted()
          const { next, skill, discovery, connectionChanged } = proposal
          const changes = limited(
            proposal.changes.map((change) => change.slice(0, 512)),
            24,
          )
          const nextVersion = pluginVersionLabel(next)
          if (connectionChanged && !request.pluginId) {
            items.push({
              ...row,
              changes,
              nextVersion,
              status: 'skipped',
              message: 'Connection changed. Review this MCP service individually.',
            })
            continue
          }
          if (!changes.length && !discovery && isDeepStrictEqual(entry, next)) {
            items.push({ ...row, status: 'current', message: 'No update found.' })
            continue
          }
          const extraBytes =
            (skill?.plan.files.reduce(
              (sum, file) => sum + (file.content?.length ?? file.blob?.size ?? 0),
              0,
            ) ?? 0) + (discovery ? Buffer.byteLength(JSON.stringify(discovery)) : 0)
          const extraFiles = skill?.plan.files.length ?? 0
          if (
            bytes + extraBytes > MAX_SKILL_SNAPSHOT_BYTES ||
            files + extraFiles > MAX_SKILL_SNAPSHOT_FILES
          ) {
            items.push({
              ...row,
              status: 'skipped',
              message: 'Review size limit reached. Update this Plugin individually.',
            })
            continue
          }
          bytes += extraBytes
          files += extraFiles
          const { key, affected, preserved } = updateImpact(entry, projects())
          updates.set(plugin.id, { ...proposal, previous: entry, impact: key })
          items.push({
            ...row,
            nextVersion,
            changes,
            affected,
            preserved,
            status: 'ready',
            ...(connectionChanged ? { connectionChanged } : {}),
            message: connectionChanged
              ? 'Saved credentials and previous approvals will be cleared for the changed connection. The new connection will not be contacted.'
              : skill?.changes.length
                ? 'Replace the managed files. No Skill scripts will run.'
                : discovery
                  ? `Refresh the tool list (${discovery.tools.length} found). No tools were called.`
                  : 'Update saved source information.',
          })
        } catch (error) {
          signal.throwIfAborted()
          items.push({
            ...row,
            status: 'failed',
            message: redactToolText(errorMessage(error)).slice(0, 1024),
          })
        }
      }
      signal.throwIfAborted()
      this.review = { id: request.id, updates }
      return items
    } finally {
      this.scan = undefined
    }
  }

  private async propose(
    entry: PluginLibraryEntry,
    readMcp: ReturnType<ToolCapabilityImporter['mcpUpdateReader']>,
    signal: AbortSignal,
    request: PluginUpdateRequest,
  ): Promise<ProposedUpdate> {
    const { plugin } = entry
    const next = structuredClone(entry)
    if (plugin.type === 'skill') {
      const prepared = await this.skills.prepareReplacement(entry, signal, request.githubRef)
      const { plan, changes } = prepared
      next.source = { ...plan.source }
      next.skillDescription = skillDescription(plan)
      const imported = entry.source.importedFrom
      if (imported) {
        portableSkill(plan)
        next.source.importedFrom = { ...imported, fingerprint: skillFingerprint(plan) }
      }
      if (plan.version) next.version = plan.version
      else delete next.version
      return { next, skill: prepared, changes }
    }
    let replacement = plugin
    if (entry.source.importedFrom) {
      const source = await readMcp(entry, signal)
      replacement = { ...source.plugin, id: plugin.id, name: plugin.name, enabled: plugin.enabled }
      next.source.importedFrom = { ...entry.source.importedFrom, fingerprint: source.fingerprint }
      if (source.revision) next.source.revision = source.revision
      else delete next.source.revision
    }
    if (mcpConnectionBinding(plugin) !== mcpConnectionBinding(replacement)) {
      next.plugin = replacement
      delete next.version
      return { next, connectionChanged: true, changes: connectionChanges(plugin, replacement) }
    }
    if (plugin.transport !== 'http' || !plugin.enabled) return { next, changes: [] }
    const discovery = await this.discover(plugin, signal)
    if (discovery.version) next.version = discovery.version
    else delete next.version
    return {
      next,
      discovery,
      changes: discovery.tools.map(({ id }) => `Discovered: ${id.slice(id.lastIndexOf('/') + 1)}`),
    }
  }

  async apply(
    id: string,
    commit: (update: ReviewedPluginUpdate, signal: AbortSignal) => Promise<void>,
  ): Promise<PluginUpdateResult[]> {
    const review = this.review
    if (review?.id !== id || !review.updates.size)
      throw new Error(PLUGIN_UPDATE_PREVIEW_UNAVAILABLE)
    this.applying = true
    try {
      const results: PluginUpdateResult[] = []
      for (const [pluginId, update] of review.updates) {
        const { name } = update.previous.plugin
        try {
          const signal = AbortSignal.any([this.shutdown, AbortSignal.timeout(90_000)])
          signal.throwIfAborted()
          await commit(update, signal)
          review.updates.delete(pluginId)
          results.push({
            id: pluginId,
            name,
            status: 'updated',
            message: update.discovery ? 'Tool list refreshed.' : 'Update saved.',
          })
        } catch (error) {
          results.push({
            id: pluginId,
            name,
            status: 'failed',
            message: redactToolText(errorMessage(error)).slice(0, 1024),
          })
        }
      }
      if (!review.updates.size) this.review = undefined
      return results
    } finally {
      this.applying = false
    }
  }
}
