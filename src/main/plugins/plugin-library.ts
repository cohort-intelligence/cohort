import { rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import {
  PLUGIN_CREDENTIAL_FIELDS_LIMIT,
  PLUGIN_LIBRARY_LIMIT,
  pluginCredentialsSchema,
  pluginEnvironmentNames,
  pluginLibraryEntrySchema,
  type PluginLibraryEntry,
  type McpPlugin,
} from '../../shared/plugin-library'
import { errorMessage } from '../../shared/contracts'
import type { GlobalSettings } from '../../shared/settings'
import { credentialCipher, type CredentialCipher } from '../storage/credential-cipher'
import { SettingsStore } from '../storage/settings-store'
import {
  atomicWrite,
  commitWithRollback,
  OperationQueue,
  readBoundedUtf8,
} from '../storage/file-operations'
import { SkillImporter } from './skill-importer'
import {
  mcpConnectionBinding as credentialBinding,
  PluginCredentialError,
} from './plugin-connection'

const credentialSchema = z
  .object({
    id: z.string().min(1).max(160),
    name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
    binding: z.string().regex(/^[a-f0-9]{64}$/),
    value: z
      .string()
      .min(4)
      .max(131072)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  })
  .strict()
const registrySchema = z
  .object({
    version: z.literal(1),
    credentials: z
      .array(credentialSchema)
      .max(PLUGIN_LIBRARY_LIMIT * PLUGIN_CREDENTIAL_FIELDS_LIMIT),
  })
  .strict()
  .refine(
    (registry) =>
      new Set(registry.credentials.map((value) => JSON.stringify([value.id, value.name]))).size ===
      registry.credentials.length,
  )
type Credential = z.infer<typeof credentialSchema>
const queues = new OperationQueue()

function requireUniqueImports(entries: PluginLibraryEntry[]): void {
  const imports = entries.flatMap(({ source: { importedFrom } }) =>
    importedFrom ? [`${importedFrom.key}:${importedFrom.fingerprint}`] : [],
  )
  if (new Set(imports).size !== imports.length)
    throw new Error(
      'This capability was already imported. Review the saved versions in the global library.',
    )
}

export class PluginLibrary {
  readonly importer: SkillImporter
  private readonly directory: string
  private readonly filename: string

  constructor(
    root: string,
    readonly settingsStore = new SettingsStore(root),
    private readonly cipher?: CredentialCipher,
    request?: typeof fetch,
  ) {
    this.directory = join(resolve(root), 'plugins')
    this.filename = join(this.directory, 'credentials.json')
    this.importer = new SkillImporter(join(this.directory, 'skills'), request)
  }

  private serialize<T>(action: () => Promise<T>): Promise<T> {
    return queues.run(this.filename, action)
  }

  private async read(): Promise<Credential[]> {
    try {
      const content = await readBoundedUtf8(this.filename, 16 * 1024 * 1024, {
        maxBytesMessage: 'Plugin credential registry exceeds 16 MiB.',
        changedMessage: 'Plugin credential registry changed while reading.',
      })
      if (content === null) return []
      return registrySchema.parse(JSON.parse(content)).credentials
    } catch (error) {
      throw new Error(`Unable to read Plugin credentials: ${errorMessage(error)}`)
    }
  }

  private async write(credentials: Credential[]): Promise<void> {
    const content = JSON.stringify(registrySchema.parse({ version: 1, credentials }))
    if (Buffer.byteLength(content) > 16 * 1024 * 1024)
      throw new Error('Plugin credential registry exceeds 16 MiB.')
    await atomicWrite(this.filename, content)
  }

  async credentialNames(): Promise<Record<string, string[]>> {
    await queues.wait(this.filename)
    const result: Record<string, string[]> = {}
    for (const credential of await this.read()) (result[credential.id] ??= []).push(credential.name)
    return result
  }

  async environment(id: string, definition?: McpPlugin): Promise<Record<string, string>> {
    await queues.wait(this.filename)
    const saved = (await this.read()).filter((entry) => entry.id === id)
    if (!saved.length) return {}
    const entry = (await this.settingsStore.global()).plugins.find(
      (entry) => entry.plugin.id === id,
    )
    if (!entry || entry.plugin.type !== 'mcp')
      throw new Error('The Plugin owning these credentials no longer exists.')
    const current = definition ?? entry.plugin
    if (saved.some((credential) => credential.binding !== credentialBinding(current)))
      throw new PluginCredentialError(
        'This Plugin connection differs from its credential binding. Re-enter its credentials before using a changed connection.',
      )
    const cipher = await credentialCipher(this.cipher, 'Plugin')
    const result: Record<string, string> = {}
    try {
      for (const entry of saved)
        result[entry.name] = z
          .string()
          .min(1)
          .max(65536)
          .parse(cipher.decryptString(Buffer.from(entry.value, 'base64')))
    } catch {
      throw new PluginCredentialError(
        'Unable to decrypt Plugin credentials. Re-enter them in Skills & MCP settings.',
      )
    }
    return result
  }

  private async encrypted(
    plugin: McpPlugin,
    values: Record<string, string>,
    previous: Credential[],
  ): Promise<Credential[]> {
    const parsed = pluginCredentialsSchema.parse(values)
    if (!Object.keys(parsed).length) return previous
    const cipher = await credentialCipher(this.cipher, 'Plugin')
    const result = previous.filter((entry) => entry.id !== plugin.id || !(entry.name in parsed))
    try {
      for (const [name, value] of Object.entries(parsed)) {
        const encrypted = cipher.encryptString(value)
        if (!encrypted.length) throw new Error('Empty encrypted credential.')
        result.push({
          id: plugin.id,
          name,
          binding: credentialBinding(plugin),
          value: encrypted.toString('base64'),
        })
      }
    } catch {
      throw new Error('Unable to encrypt Plugin credentials.')
    }
    return result
  }

  add(
    inputs: PluginLibraryEntry[],
    values: Record<string, Record<string, string>> = {},
  ): Promise<void> {
    const entries = pluginLibraryEntrySchema.array().min(1).max(PLUGIN_LIBRARY_LIMIT).parse(inputs)
    const credentials = z.record(z.string(), pluginCredentialsSchema).parse(values)
    return this.serialize(async () => {
      const current = await this.settingsStore.global()
      if (current.plugins.length + entries.length > PLUGIN_LIBRARY_LIMIT)
        throw new Error(`The Plugin library can contain at most ${PLUGIN_LIBRARY_LIMIT} entries.`)
      const ids = new Set([
        ...current.plugins.map((entry) => entry.plugin.id),
        ...(current.removedPlugins ?? []).map(({ id }) => id),
      ])
      for (const entry of entries) {
        if (ids.has(entry.plugin.id)) throw new Error('This Plugin already exists in the library.')
        ids.add(entry.plugin.id)
        const allowed = new Set(
          entry.plugin.type === 'mcp' ? pluginEnvironmentNames(entry.plugin) : [],
        )
        if (Object.keys(credentials[entry.plugin.id] ?? {}).some((name) => !allowed.has(name)))
          throw new Error('Credentials must match the Plugin configuration.')
      }
      if (Object.keys(credentials).some((id) => !entries.some((entry) => entry.plugin.id === id)))
        throw new Error('Credential values reference an unknown Plugin.')
      const previous = await this.read()
      let next = previous
      for (const entry of entries)
        if (entry.plugin.type === 'mcp')
          next = await this.encrypted(entry.plugin, credentials[entry.plugin.id] ?? {}, next)
      const updateSettings = () =>
        this.settingsStore.updateGlobal((settings) => {
          const combined = [...settings.plugins, ...entries]
          if (new Set(combined.map((entry) => entry.plugin.id)).size !== combined.length)
            throw new Error('Plugin library changed while saving. Reload and try again.')
          requireUniqueImports(combined)
          return { ...settings, plugins: combined }
        })
      if (next === previous) {
        await updateSettings()
        return
      }
      await commitWithRollback(
        () => this.write(next),
        updateSettings,
        () => this.write(previous),
        (error, rollback) =>
          new AggregateError(
            [error, rollback],
            'Plugin save and credential rollback failed. Reload settings before using Plugins.',
          ),
      )
    })
  }

  saveCredentials(
    id: string,
    values: Record<string, string>,
    clear: string[],
    expected?: McpPlugin,
  ): Promise<void> {
    const parsed = pluginCredentialsSchema.parse(values)
    return this.serialize(async () => {
      const entry = (await this.settingsStore.global()).plugins.find(
        (entry) => entry.plugin.id === id,
      )
      if (!entry || entry.plugin.type !== 'mcp')
        throw new Error('This tool service no longer exists.')
      if (
        expected &&
        (expected.id !== id || credentialBinding(expected) !== credentialBinding(entry.plugin))
      )
        throw new Error(
          'The tool service configuration changed. Reload its credential editor before saving.',
        )
      const allowed = new Set(pluginEnvironmentNames(entry.plugin))
      if ([...Object.keys(parsed), ...clear].some((name) => !allowed.has(name)))
        throw new Error('Credentials must match the tool service configuration.')
      if (clear.some((name) => name in parsed))
        throw new Error('Choose either replacement or removal for each credential, not both.')
      const previous = (await this.read()).filter(
        (entry) => entry.id !== id || !clear.includes(entry.name),
      )
      await this.write(await this.encrypted(entry.plugin, parsed, previous))
    })
  }

  replace(previous: PluginLibraryEntry, input: PluginLibraryEntry): Promise<GlobalSettings> {
    const next = pluginLibraryEntrySchema.parse(input)
    if (previous.plugin.id !== next.plugin.id || previous.plugin.type !== next.plugin.type)
      throw new Error('Updating a Plugin cannot change its identity.')
    return this.serialize(async () => {
      const current = (await this.settingsStore.global()).plugins.find(
        ({ plugin }) => plugin.id === next.plugin.id,
      )
      if (!isDeepStrictEqual(previous, current))
        throw new Error('The saved Plugin changed. Check for updates again.')
      const bindingChanged =
        previous.plugin.type === 'mcp' &&
        next.plugin.type === 'mcp' &&
        credentialBinding(previous.plugin) !== credentialBinding(next.plugin)
      const credentials = bindingChanged ? await this.read() : []
      const remaining = credentials.filter(({ id }) => id !== next.plugin.id)
      const clearCredentials = remaining.length !== credentials.length
      const updateSettings = () =>
        this.settingsStore.updateGlobal((settings) => {
          if (
            !isDeepStrictEqual(
              settings.plugins.find(({ plugin }) => plugin.id === next.plugin.id),
              previous,
            )
          )
            throw new Error('The saved Plugin changed. Check for updates again.')
          const plugins = settings.plugins.map((entry) =>
            entry.plugin.id === next.plugin.id ? next : entry,
          )
          requireUniqueImports(plugins)
          return { ...settings, plugins }
        })
      if (!clearCredentials) return updateSettings()
      return commitWithRollback(
        () => this.write(remaining),
        updateSettings,
        () => this.write(credentials),
        (error, rollback) =>
          new AggregateError(
            [error, rollback],
            'The Plugin update failed and saved credentials could not be restored.',
          ),
      )
    })
  }

  remove(id: string): Promise<GlobalSettings> {
    return this.serialize(async () => {
      const previous = await this.read()
      return commitWithRollback(
        () => this.write(previous.filter((entry) => entry.id !== id)),
        () =>
          this.settingsStore.updateGlobal((current) => {
            const entry = current.plugins.find((entry) => entry.plugin.id === id)
            if (!entry) throw new Error('This Plugin no longer exists.')
            const owned =
              entry.plugin.type === 'skill' &&
              /^[a-f0-9-]{36}$/.test(id) &&
              resolve(entry.plugin.directory) === join(this.importer.directory, id)
            return {
              ...current,
              plugins: current.plugins.filter((entry) => entry.plugin.id !== id),
              removedPlugins: [
                ...(current.removedPlugins ?? []),
                { id, ...(owned && { pendingSkill: true as const }) },
              ],
              agentTemplates: current.agentTemplates.map((template) => {
                const plugins = template.plugins.filter((plugin) => plugin.id !== id)
                return plugins.length === template.plugins.length
                  ? template
                  : { ...template, plugins, revision: template.revision + 1 }
              }),
            }
          }),
        () => this.write(previous),
        () =>
          new Error(
            'Plugin removal and credential rollback failed. Reload settings before using Plugins.',
          ),
      )
    })
  }

  async cleanupSkill(id: string): Promise<void> {
    const settings = await this.settingsStore.global()
    if (
      !/^[a-f0-9-]{36}$/.test(id) ||
      settings.plugins.some(({ plugin }) => plugin.id === id) ||
      !settings.removedPlugins?.some((entry) => entry.id === id && entry.pendingSkill)
    )
      return
    await rm(join(this.importer.directory, id), { recursive: true, force: true })
    await this.settingsStore.updateGlobal((current) => ({
      ...current,
      removedPlugins: current.removedPlugins?.map((entry) => (entry.id === id ? { id } : entry)),
    }))
  }
}
