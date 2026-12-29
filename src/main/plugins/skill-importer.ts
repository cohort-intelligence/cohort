import { randomUUID } from 'node:crypto'
import { lstat, mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import {
  PLUGIN_LIBRARY_LIMIT,
  skillImportSourceSchema,
  SKILL_PREVIEW_UNAVAILABLE,
  type PluginLibraryEntry,
  type SkillImportPreview,
  type SkillImportSource,
} from '../../shared/plugin-library'
import {
  SKILL_DOWNLOAD_BATCH_SIZE,
  SkillSources,
  skillFingerprint,
  skillPreview,
  type SkillPlan,
} from './skill-sources'
import { gitBlobHash } from './source-revision'
import { redactToolText } from '../tools/redaction'

export { skillFingerprint, skillPreview, inspectSkill, type SkillPlan } from './skill-sources'

export function skillDescription(plan: SkillPlan): string {
  return redactToolText(plan.description).slice(0, 2000)
}

interface SkillCollectionReview {
  setupId: string
  library: readonly PluginLibraryEntry[]
}

interface PreparedPreview {
  plans: SkillPlan[]
  installing: boolean
  review?: { setupId: string; matches: Map<string, PluginLibraryEntry> }
}

export interface SkillReplacement {
  plan: SkillPlan
  previous: string
  changes: string[]
}

function fileHashes(plan: SkillPlan): Map<string, string> {
  return new Map(
    plan.files.map(({ path, blob, content, mode }) => {
      const hash = blob?.sha ?? (content && gitBlobHash(content))
      if (!hash) throw new Error('The Skill snapshot is missing file contents.')
      const executable = process.platform !== 'win32' && (mode & 0o111) !== 0
      return [path, `${hash}:${executable}`]
    }),
  )
}

function collectionMatches(plans: readonly SkillPlan[], library: readonly PluginLibraryEntry[]) {
  const identity = (source: PluginLibraryEntry['source']) =>
    JSON.stringify([
      source.type,
      source.type === 'github' ? source.location.toLowerCase() : source.location,
      source.subdirectory ?? '',
      source.skillContentHash,
    ])
  const saved = new Map<string, PluginLibraryEntry>()
  for (const entry of library)
    if (entry.plugin.type === 'skill' && entry.source.skillContentHash) {
      const key = identity(entry.source)
      if (!saved.has(key)) saved.set(key, entry)
    }
  const matches = new Map<string, PluginLibraryEntry>()
  for (const plan of plans) {
    const entry = saved.get(identity(plan.source))
    if (entry) matches.set(plan.id, entry)
  }
  return matches
}

export class SkillImporter {
  private readonly sources: SkillSources
  private readonly previews = new Map<string, PreparedPreview>()
  private readonly prepared = new WeakSet<SkillPlan>()

  constructor(
    readonly directory: string,
    request: typeof fetch = (...args) => fetch(...args),
  ) {
    this.sources = new SkillSources(request)
  }

  async preview(
    source: SkillImportSource,
    signal: AbortSignal,
    collection?: SkillCollectionReview,
  ): Promise<SkillImportPreview> {
    const parsed = skillImportSourceSchema.parse(source)
    const plans = await (parsed.type === 'local'
      ? this.sources.local(parsed.value, signal)
      : this.sources.remote(parsed.value, signal))
    if (!plans.length)
      throw new Error('No Skills found. Choose a folder containing SKILL.md files.')
    if (this.previews.size >= 3) {
      const available = [...this.previews].find(([, preview]) => !preview.installing)
      if (!available)
        throw new Error('Finish an active Skill import before previewing another source.')
      this.previews.delete(available[0])
    }
    const id = randomUUID()
    for (const plan of plans) {
      plan.source.skillContentHash ??= skillFingerprint(plan)
      this.prepared.add(plan)
    }
    const review = collection && {
      setupId: collection.setupId,
      matches: collectionMatches(plans, collection.library),
    }
    this.previews.set(id, { plans, installing: false, review })
    return {
      id,
      skills: plans.map((plan) => ({
        ...skillPreview(plan),
        existingPluginId: review?.matches.get(plan.id)?.plugin.id,
      })),
    }
  }

  async prepareLocalSkill(directory: string, signal: AbortSignal): Promise<SkillPlan> {
    const plans = await this.sources.local(directory, signal, true)
    if (plans.length !== 1) throw new Error('Choose a directory containing exactly one Skill.')
    const plan = plans[0]!
    this.prepared.add(plan)
    return plan
  }

  private async installed(entry: PluginLibraryEntry, signal: AbortSignal): Promise<SkillPlan> {
    const { plugin } = entry
    const directory = resolve(this.directory, plugin.id)
    if (
      plugin.type !== 'skill' ||
      !/^[a-f0-9-]{36}$/.test(plugin.id) ||
      relative(plugin.directory, directory) ||
      !(await lstat(directory)).isDirectory() ||
      relative(join(await realpath(this.directory), plugin.id), await realpath(directory))
    )
      throw new Error('Only cohort-managed Skill files can be replaced.')
    const [plan] = await this.sources.local(directory, signal, false, false)
    if (!plan || plan.relativeDirectory !== '')
      throw new Error('The installed Skill manifest is missing.')
    return plan
  }

  async prepareReplacement(
    entry: PluginLibraryEntry,
    signal: AbortSignal,
    githubRef?: string,
  ): Promise<SkillReplacement> {
    const source = entry.source
    let plan: SkillPlan | undefined
    if (source.type === 'github') {
      const ref = githubRef ?? source.ref
      if (!ref) throw new Error('Choose a GitHub branch or commit.')
      plan = (
        await this.sources.remote(source.location, signal, {
          ref,
          subdirectory: source.subdirectory ?? '',
        })
      ).at(0)
    } else if (source.type === 'local') {
      plan = (await this.sources.local(source.location, signal, !!source.importedFrom)).at(0)
      if (plan && relative(source.location, plan.source.location))
        throw new Error('The original Skill directory moved or is no longer at its saved path.')
    }
    if (!plan) throw new Error('The Skill manifest is no longer at its original source path.')
    plan.source.skillContentHash ??= skillFingerprint(plan)
    const installed = await this.installed(entry, signal)
    const previous = fileHashes(installed)
    const next = fileHashes(plan)
    const changes: string[] = []
    for (const [path, hash] of next)
      if (previous.get(path) !== hash)
        changes.push(`${previous.has(path) ? 'Changed' : 'Added'}: ${path}`)
    for (const path of previous.keys()) if (!next.has(path)) changes.push(`Removed: ${path}`)
    this.prepared.add(plan)
    return { plan, previous: skillFingerprint(installed), changes }
  }

  async replace(
    entry: PluginLibraryEntry,
    replacement: SkillReplacement,
    signal: AbortSignal,
    save: () => Promise<void>,
  ): Promise<void> {
    if (!this.prepared.has(replacement.plan)) throw new Error('The Skill was not previewed.')
    const verifyInstalled = async () => {
      if (skillFingerprint(await this.installed(entry, signal)) !== replacement.previous)
        throw new Error('The installed Skill changed after review. Check for updates again.')
      signal.throwIfAborted()
    }
    if (!replacement.changes.length) {
      await verifyInstalled()
      return save()
    }
    const directory = join(this.directory, entry.plugin.id)
    const staging = join(this.directory, `.update-${randomUUID()}`)
    const backup = `${staging}-previous`
    await mkdir(staging)
    let moved = false
    let installed = false
    try {
      await this.writeFiles(replacement.plan, staging, signal)
      await verifyInstalled()
      await rename(directory, backup)
      moved = true
      await rename(staging, directory)
      installed = true
      await save()
    } catch (error) {
      if (moved) {
        try {
          if (installed) await rename(directory, staging)
          await rename(backup, directory)
        } catch (rollback) {
          throw new AggregateError(
            [error, rollback],
            `Skill update rollback failed. The previous files are at ${backup}.`,
          )
        }
      }
      throw error
    } finally {
      await rm(staging, { recursive: true, force: true }).catch((error: unknown) => {
        console.warn('Staged Skill files could not be removed.', error)
      })
    }
    await rm(backup, { recursive: true, force: true }).catch((error: unknown) => {
      console.warn('Updated Skill backup could not be removed.', error)
    })
  }

  async install(
    previewId: string,
    selected: string[],
    signal: AbortSignal,
    save: (entries: PluginLibraryEntry[]) => Promise<void>,
    collection?: SkillCollectionReview & {
      validate(newCount: number, reused: PluginLibraryEntry[]): void
    },
  ): Promise<PluginLibraryEntry[]> {
    const preview = this.previews.get(previewId)
    if (!preview || preview.review?.setupId !== collection?.setupId)
      throw new Error(SKILL_PREVIEW_UNAVAILABLE)
    if (preview.installing)
      throw new Error('This Skill import is already in progress. Wait before retrying.')
    const ids = new Set(selected)
    const plans = preview.plans.filter((item) => ids.has(item.id))
    if (!selected.length || ids.size !== selected.length || plans.length !== ids.size)
      throw new Error('Select valid Skills from the preview.')
    preview.installing = true
    try {
      const reused: PluginLibraryEntry[] = []
      let pending = plans
      if (collection && preview.review) {
        const matches = collectionMatches(plans, collection.library)
        pending = plans.filter((plan) => {
          const existing = matches.get(plan.id)
          if (existing?.plugin.id !== preview.review?.matches.get(plan.id)?.plugin.id)
            throw new Error(`The library changed. ${SKILL_PREVIEW_UNAVAILABLE}`)
          if (existing) reused.push(existing)
          return !existing
        })
        collection.validate(pending.length, reused)
      }
      signal.throwIfAborted()
      const entries = pending.length ? await this.installPrepared(pending, signal, save) : []
      this.previews.delete(previewId)
      return [...entries, ...reused]
    } finally {
      preview.installing = false
    }
  }

  async installPrepared(
    plans: readonly SkillPlan[],
    signal: AbortSignal,
    save: (entries: PluginLibraryEntry[]) => Promise<void>,
  ): Promise<PluginLibraryEntry[]> {
    if (
      !plans.length ||
      plans.length > PLUGIN_LIBRARY_LIMIT ||
      plans.some((plan) => !this.prepared.has(plan))
    )
      throw new Error(`Install between 1 and ${PLUGIN_LIBRARY_LIMIT} verified Skill snapshots.`)
    const created: string[] = []
    const entries: PluginLibraryEntry[] = []
    try {
      await mkdir(this.directory, { recursive: true })
      for (const plan of plans) {
        signal.throwIfAborted()
        const id = randomUUID()
        const directory = join(this.directory, id)
        await mkdir(directory)
        created.push(directory)
        await this.writeFiles(plan, directory, signal)
        entries.push({
          plugin: { id, type: 'skill', name: plan.name, enabled: true, directory },
          source: plan.source,
          skillDescription: skillDescription(plan),
          addedAt: Date.now(),
          ...(plan.version ? { version: plan.version } : {}),
        })
      }
      signal.throwIfAborted()
      await save(entries)
      return entries
    } catch (error) {
      const cleanup = await Promise.allSettled(
        created.map((path) => rm(path, { recursive: true, force: true })),
      )
      const failures = cleanup.filter((result) => result.status === 'rejected')
      if (failures.length)
        throw new AggregateError(
          [error, ...failures.map((failure) => failure.reason)],
          `Skill import failed and temporary file cleanup failed: ${String(error)}`,
        )
      throw error
    }
  }

  private async writeFiles(plan: SkillPlan, directory: string, signal: AbortSignal): Promise<void> {
    for (let offset = 0; offset < plan.files.length; offset += SKILL_DOWNLOAD_BATCH_SIZE) {
      signal.throwIfAborted()
      const batch = plan.files.slice(offset, offset + SKILL_DOWNLOAD_BATCH_SIZE)
      const downloads = await Promise.allSettled(
        batch.map(async (file) => {
          if (file.content) return
          if (!plan.repository || !plan.source.revision || !file.blob)
            throw new Error(`${file.path}: the preview is missing file contents.`)
          file.content = await this.sources.remoteFile(
            plan.repository,
            plan.source.revision,
            `${plan.source.subdirectory ? `${plan.source.subdirectory}/` : ''}${file.path}`,
            file.blob,
            signal,
          )
        }),
      )
      const failure = downloads.find((result) => result.status === 'rejected')
      if (failure) throw failure.reason
      for (const file of batch) {
        signal.throwIfAborted()
        if (!file.content) throw new Error(`${file.path}: the preview is missing file contents.`)
        const path = join(directory, ...file.path.split('/'))
        await mkdir(dirname(path), { recursive: true })
        await writeFile(path, file.content, { flag: 'wx', mode: file.mode })
      }
    }
  }

  clear(): void {
    this.previews.clear()
  }
}
