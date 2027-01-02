import { createHash } from 'node:crypto'
import { parseDocument, stringify } from 'yaml'
import { z } from 'zod'
import {
  defaultGlobalSettings,
  globalSettingsSchema,
  repositorySettingsSchema,
  type GlobalSettings,
  type RepositorySettings,
} from '../../shared/settings'
import { defaultTeam } from '../../shared/team'
import { starterAgentTemplates } from '../starter-agent-templates'
import { storedGlobalSettingsSchema, storedRepositorySettingsSchema } from './team-migration'
import { globalSettingsPath, StoragePaths } from './paths'
import {
  atomicWrite,
  OperationQueue,
  parseIgnoringUnknownKeys,
  readBoundedUtf8,
} from './file-operations'

const MAX_SETTINGS_BYTES = 16 * 1024 * 1024
const queues = new OperationQueue()

export function settingsHash(settings: RepositorySettings): string {
  return createHash('sha256')
    .update(JSON.stringify(repositorySettingsSchema.parse(settings)))
    .digest('hex')
}

export class SettingsStore {
  readonly globalPath: string
  readonly paths: StoragePaths

  constructor(directory: string) {
    this.globalPath = globalSettingsPath(directory)
    this.paths = new StoragePaths(directory)
  }

  private serialize<T>(path: string, action: () => Promise<T>): Promise<T> {
    return queues.run(path, action)
  }

  private async read<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
    const content = await readBoundedUtf8(path, MAX_SETTINGS_BYTES, {
      maxBytesMessage: `Settings file exceeds 16 MiB: ${path}`,
      requireExactSize: false,
    })
    if (content === null) return null
    const document = parseDocument(content, { uniqueKeys: true })
    if (document.errors.length) {
      const failure = document.errors[0]!
      const position = failure.linePos?.[0]
      throw new Error(
        `Invalid YAML in ${path}${position ? ` at line ${position.line}, column ${position.col}` : ''}: ${failure.message.split('\n')[0]}`,
      )
    }
    try {
      return parseIgnoringUnknownKeys(schema, document.toJS({ maxAliasCount: 50 }))
    } catch (error) {
      if (error instanceof z.ZodError)
        throw new Error(
          `Invalid settings in ${path}:\n${error.issues
            .map((issue) => `${issue.path.join('.') || 'settings'}: ${issue.message}`)
            .join('\n')}`,
        )
      throw error
    }
  }

  private async write<T>(path: string, schema: z.ZodType<T>, settings: T): Promise<void> {
    const content = stringify(schema.parse(settings), { lineWidth: 100 })
    if (Buffer.byteLength(content) > MAX_SETTINGS_BYTES)
      throw new Error(`Settings file exceeds 16 MiB: ${path}`)
    await atomicWrite(path, content)
  }

  async global(): Promise<GlobalSettings> {
    await queues.wait(this.globalPath)
    return (await this.read(this.globalPath, storedGlobalSettingsSchema)) ?? defaultGlobalSettings()
  }

  initializeGlobal(): Promise<GlobalSettings> {
    return this.serialize(this.globalPath, async () => {
      const saved = await this.read(this.globalPath, storedGlobalSettingsSchema)
      if (saved?.agentLibraryInitialized) return saved
      const settings: GlobalSettings = {
        ...(saved ?? defaultGlobalSettings()),
        agentLibraryInitialized: true,
        agentTemplates: saved?.agentTemplates.length
          ? saved.agentTemplates
          : await starterAgentTemplates(),
      }
      await this.write(this.globalPath, globalSettingsSchema, settings)
      return settings
    })
  }

  updateGlobal(change: (current: GlobalSettings) => GlobalSettings): Promise<GlobalSettings> {
    return this.serialize(this.globalPath, async () => {
      const current =
        (await this.read(this.globalPath, storedGlobalSettingsSchema)) ?? defaultGlobalSettings()
      const next = globalSettingsSchema.parse(change(current))
      await this.write(this.globalPath, globalSettingsSchema, next)
      return next
    })
  }

  repository(repositoryId: string): Promise<RepositorySettings> {
    const path = this.paths.team(repositoryId)
    return this.serialize(path, async () => {
      const saved = await this.read(path, storedRepositorySettingsSchema)
      if (saved) return saved
      const settings = repositorySettingsSchema.parse({ version: 1, team: defaultTeam() })
      await this.write(path, repositorySettingsSchema, settings)
      return settings
    })
  }

  verifyRepository(repositoryId: string, expectedHash: string): Promise<void> {
    const path = this.paths.team(repositoryId)
    return this.serialize(path, () => this.verifyRepositoryFile(path, expectedHash))
  }

  private async verifyRepositoryFile(path: string, expectedHash: string): Promise<void> {
    const current = await this.read(path, storedRepositorySettingsSchema)
    if (!current || settingsHash(current) !== expectedHash)
      throw new Error(`Repository settings changed on disk. Reload settings before saving: ${path}`)
  }

  saveRepository(
    repositoryId: string,
    settings: RepositorySettings,
    expectedHash: string,
  ): Promise<string> {
    const next = repositorySettingsSchema.parse(settings)
    const path = this.paths.team(repositoryId)
    return this.serialize(path, async () => {
      await this.verifyRepositoryFile(path, expectedHash)
      await this.write(path, repositorySettingsSchema, next)
      return settingsHash(next)
    })
  }
}
