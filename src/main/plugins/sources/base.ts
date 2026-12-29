import { createHash, randomUUID } from 'node:crypto'
import { open, readdir, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { parse as parseJsonc, type ParseError } from 'jsonc-parser'
import { parse as parseToml } from 'smol-toml'
import { parseMcpServer, type McpImportDraft } from '../../../shared/plugin-config'
import { PLUGIN_LIBRARY_LIMIT, type ToolImportOrigin } from '../../../shared/plugin-library'
import type { ToolImportSource, ToolImportSourceRoot } from '../../../shared/tool-import'
import { gitBlobHash, sourceRevisionReader } from '../source-revision'

const MAX_CONFIG_BYTES = 2 * 1024 * 1024
const MAX_DIRECTORIES = 5000

export interface ToolSourceEnvironment {
  home: string
  environment: NodeJS.ProcessEnv
  platform: NodeJS.Platform
}
export interface ToolSourceContext extends ToolSourceEnvironment {
  project?: { directory: string; root: string }
}
export interface ToolSourceLocation {
  location: string
  root: ToolImportSourceRoot
  label: string
  kind: 'skill' | 'mcp'
  scope: ToolImportOrigin['scope']
  format?: 'json' | 'jsonc' | 'toml'
  section?: string
  defaultSelected?: boolean
}
export interface RegisteredToolSource {
  public: ToolImportSource
  adapter: ToolSourceAdapter
  definition: ToolSourceLocation
  context: ToolSourceContext
}
interface ResourceBase {
  name: string
  origin: ToolImportOrigin
  warnings: string[]
  section: string
  canonicalLocation?: string
  revision?: string
}
export type ToolSourceResource = ResourceBase &
  (
    | { kind: 'skill'; directory: string }
    | { kind: 'mcp'; draft: McpImportDraft }
    | { kind: 'skill' | 'mcp'; unsupported: string }
  )
export interface NativeMcpServer {
  name: string
  configuration: unknown
}
export interface NormalizedMcpServer {
  configuration: Record<string, unknown>
  warnings: string[]
}

export function defaultToolSourceEnvironment(): ToolSourceEnvironment {
  return { home: homedir(), environment: process.env, platform: process.platform }
}
export function isSourceObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
export function sourceObject(
  value: unknown,
  message = 'Expected a configuration object.',
): Record<string, unknown> {
  if (!isSourceObject(value)) throw new Error(message)
  return value
}
export function sourceError(error: unknown): string {
  if (error instanceof Error) return error.message
  return 'The source could not be read.'
}
export function sourcePathKey(path: string, platform: NodeJS.Platform): string {
  const key = resolve(path).replace(/\\/g, '/').replace(/\/$/, '')
  return platform === 'win32' ? key.toLowerCase() : key
}
function missing(error: unknown): boolean {
  return isSourceObject(error) && error.code === 'ENOENT'
}
async function fileInfo(path: string, label = path) {
  try {
    return await stat(path)
  } catch (error) {
    if (missing(error)) return undefined
    const code = isSourceObject(error) && typeof error.code === 'string' ? error.code : 'read error'
    throw new Error(`Cannot inspect ${label} (${code}).`)
  }
}

export abstract class ToolSourceAdapter {
  abstract readonly id: string
  abstract readonly label: string
  readonly mcpFormat: 'json' | 'jsonc' | 'toml' = 'json'
  protected readonly workspaceVariables: boolean = false
  protected abstract locations(
    context: ToolSourceContext,
  ): ToolSourceLocation[] | Promise<ToolSourceLocation[]>

  protected servers(
    configuration: Record<string, unknown>,
    _source: RegisteredToolSource,
  ): NativeMcpServer[] | Promise<NativeMcpServer[]> {
    const servers = sourceObject(configuration.mcpServers ?? {}, 'mcpServers must be an object.')
    return Object.entries(servers).map(([name, value]) => ({ name, configuration: value }))
  }

  protected mergeServers(
    base: NativeMcpServer[],
    overrides: NativeMcpServer[],
    merge: (base: unknown, override: unknown) => unknown = (_base, override) => override,
  ): NativeMcpServer[] {
    const merged = new Map(base.map((server) => [server.name, server]))
    for (const server of overrides) {
      const previous = merged.get(server.name)
      merged.set(
        server.name,
        previous
          ? { ...server, configuration: merge(previous.configuration, server.configuration) }
          : server,
      )
    }
    return [...merged.values()]
  }

  protected normalizeServer(value: unknown, _source: RegisteredToolSource): NormalizedMcpServer {
    return {
      configuration: { ...sourceObject(value, 'Each MCP server must be an object.') },
      warnings: [],
    }
  }

  protected async subdirectories(directory: string, label: string): Promise<string[]> {
    try {
      const entries = await readdir(directory, { withFileTypes: true })
      if (entries.length > MAX_DIRECTORIES)
        throw new Error(`The source directory exceeds ${MAX_DIRECTORIES} entries.`)
      return entries
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(directory, entry.name))
        .sort()
    } catch (error) {
      if (missing(error)) return []
      const code =
        isSourceObject(error) && typeof error.code === 'string' ? error.code : 'read error'
      throw new Error(`Cannot list ${label} (${code}).`)
    }
  }

  protected projectDirectories(context: ToolSourceContext) {
    if (!context.project) return []
    const directory = resolve(context.project.directory)
    const root = resolve(context.project.root)
    const insideRoot = sourcePathKey(directory, context.platform).startsWith(
      `${sourcePathKey(root, context.platform)}/`,
    )
    const directories = [directory]
    let parent = resolve(directory, '..')
    while (parent !== directory && insideRoot) {
      directories.push(parent)
      if (sourcePathKey(parent, context.platform) === sourcePathKey(root, context.platform)) break
      const next = resolve(parent, '..')
      if (next === parent) break
      parent = next
    }
    const displayRoot = { directory: insideRoot ? root : directory, label: 'Repository' }
    return directories.map((path) => ({ path, root: displayRoot }))
  }

  async register(
    definition: ToolSourceLocation,
    context: ToolSourceContext,
  ): Promise<RegisteredToolSource> {
    const root = { ...definition.root, directory: resolve(definition.root.directory) }
    const displayPath = { root, relative: relative(root.directory, definition.location) || '.' }
    let status: ToolImportSource['status'] = 'not-found'
    let message: string | undefined
    try {
      const info = await fileInfo(definition.location, displayPath.relative)
      if (info) {
        const valid = definition.kind === 'skill' ? info.isDirectory() : info.isFile()
        status = valid ? 'detected' : 'error'
        if (!valid)
          message = `Expected a ${definition.kind === 'skill' ? 'Skill directory' : 'configuration file'}.`
      }
    } catch (error) {
      status = 'error'
      message = sourceError(error)
    }
    return {
      public: {
        id: randomUUID(),
        toolId: this.id,
        label: definition.label,
        scope: definition.scope,
        location: definition.location,
        displayPath,
        status,
        kinds: [definition.kind],
        ...(message ? { message } : {}),
        ...(definition.defaultSelected === undefined
          ? {}
          : { defaultSelected: definition.defaultSelected }),
      },
      adapter: this,
      definition,
      context,
    }
  }

  async discover(context: ToolSourceContext): Promise<RegisteredToolSource[]> {
    const locations = await this.locations(context)
    if (locations.length > 200)
      throw new Error(
        'More than 200 native source locations were found. Choose a file or folder manually.',
      )
    return Promise.all(locations.map((location) => this.register(location, context)))
  }

  protected origin(
    source: RegisteredToolSource,
    location = source.definition.location,
  ): ToolImportOrigin {
    return { toolId: this.id, label: this.label, scope: source.definition.scope, location }
  }

  protected async readConfiguration(source: RegisteredToolSource, signal: AbortSignal) {
    signal.throwIfAborted()
    const canonicalLocation = await realpath(source.definition.location)
    const handle = await open(canonicalLocation, 'r')
    let content: Buffer
    try {
      const before = await handle.stat()
      if (!before.isFile() || before.size > MAX_CONFIG_BYTES)
        throw new Error('The configuration is not a regular file or exceeds the 2 MiB limit.')
      const buffer = Buffer.alloc(before.size + 1)
      let bytesRead = 0
      while (bytesRead < buffer.length) {
        signal.throwIfAborted()
        const read = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead)
        if (!read.bytesRead) break
        bytesRead += read.bytesRead
      }
      content = buffer.subarray(0, bytesRead)
      const after = await handle.stat()
      if (
        content.length !== before.size ||
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs
      )
        throw new Error('The configuration changed while scanning. Scan it again.')
    } finally {
      await handle.close()
    }
    signal.throwIfAborted()
    const text = content.toString('utf8').replace(/^\uFEFF/, '')
    const decoded = this.decodeConfiguration(text, source)
    const directory = dirname(canonicalLocation)
    const file = basename(canonicalLocation)
    const revision = (await sourceRevisionReader(directory, signal, file))?.(
      directory,
      new Map([[file, gitBlobHash(content)]]),
    )
    return { ...decoded, canonicalLocation, revision }
  }

  protected decodeConfiguration(
    text: string,
    source: RegisteredToolSource,
  ): { adapter: ToolSourceAdapter; data: Record<string, unknown> } {
    return {
      adapter: this,
      data: this.parseConfiguration(text, source.definition.format ?? this.mcpFormat),
    }
  }

  protected parseConfiguration(
    text: string,
    format: NonNullable<ToolSourceLocation['format']>,
  ): Record<string, unknown> {
    let value: unknown
    if (format === 'jsonc') {
      const errors: ParseError[] = []
      value = parseJsonc(text, errors, { allowTrailingComma: true, allowEmptyContent: true })
      if (errors.length)
        throw new Error('Invalid JSONC configuration. Fix the file and scan again.')
      if (value === undefined) return {}
    } else {
      try {
        value = format === 'toml' ? parseToml(text) : JSON.parse(text)
      } catch {
        throw new Error(
          `Invalid ${format.toUpperCase()} configuration. Fix the file and scan again.`,
        )
      }
    }
    return sourceObject(value)
  }

  private portableConfiguration(
    server: NormalizedMcpServer,
    source: RegisteredToolSource,
  ): NormalizedMcpServer {
    const configuration = { ...server.configuration }
    const warnings = [...server.warnings]
    const resolveWorkspace = (value: string): string => {
      if (!this.workspaceVariables && value.includes('${'))
        throw new Error(
          'Executable paths and arguments require manual review for source-specific variable expressions.',
        )
      let result = value.replace(/\$\{userHome\}/g, source.context.home)
      if (result.includes('${workspaceFolder}')) {
        if (!source.context.project)
          throw new Error('A current repository is required to resolve workspaceFolder.')
        result = result.replace(/\$\{workspaceFolder\}/g, source.context.project.directory)
      }
      if (result.includes('${'))
        throw new Error('Executable paths and arguments contain unsupported variable expressions.')
      return result
    }
    if (typeof configuration.command === 'string')
      configuration.command = resolveWorkspace(configuration.command)
    if (Array.isArray(configuration.args))
      configuration.args = configuration.args.map((arg: unknown) =>
        typeof arg === 'string' ? resolveWorkspace(arg) : arg,
      )
    if (typeof configuration.cwd === 'string') {
      let directory = resolveWorkspace(configuration.cwd)
      if (/^~[\\/]/.test(directory)) directory = join(source.context.home, directory.slice(2))
      if (!isAbsolute(directory) && !source.context.project)
        throw new Error('A relative MCP working directory requires a current repository.')
      configuration.cwd = resolve(
        source.context.project?.directory ?? source.context.home,
        directory,
      )
    }
    const inputs = (value: unknown): unknown => {
      if (typeof value !== 'string') return value
      let resolved = value
      if (this.workspaceVariables) {
        resolved = resolved.replace(/\$\{userHome\}/g, source.context.home)
        if (resolved.includes('${workspaceFolder}')) {
          if (!source.context.project)
            throw new Error('A current repository is required to resolve workspaceFolder.')
          resolved = resolved.replace(/\$\{workspaceFolder\}/g, source.context.project.directory)
        }
      }
      if (!this.workspaceVariables) return resolved
      return resolved.replace(/\$\{input:([^}]+)\}/g, (_match, id: string) => {
        if (!/^[A-Za-z0-9_-]{1,64}$/.test(id))
          throw new Error('This input variable cannot be represented as an environment variable.')
        warnings.push(
          'Source input values must be configured in cohort; input commands and SecretStorage are never read or executed.',
        )
        const suffix = createHash('sha256').update(id).digest('hex').slice(0, 8).toUpperCase()
        return `\${COHORT_INPUT_${id.replace(/-/g, '_').toUpperCase()}_${suffix}}`
      })
    }
    for (const field of ['env', 'headers']) {
      const values = configuration[field]
      if (isSourceObject(values))
        configuration[field] = Object.fromEntries(
          Object.entries(values).map(([key, value]) => [key, inputs(value)]),
        )
    }
    if (typeof configuration.url === 'string' && configuration.url.includes('${'))
      throw new Error(
        'Service addresses contain unresolved source variables. Configure a concrete address before importing.',
      )
    return { configuration, warnings: [...new Set(warnings)] }
  }

  private async skills(
    source: RegisteredToolSource,
    signal: AbortSignal,
  ): Promise<ToolSourceResource[]> {
    const resources: ToolSourceResource[] = []
    const visited = new Set<string>()
    const walk = async (directory: string, depth: number): Promise<void> => {
      signal.throwIfAborted()
      if (depth > 8 || visited.size >= MAX_DIRECTORIES)
        throw new Error('The Skill collection exceeds the scan depth or directory limit.')
      const canonical = await realpath(directory)
      if (visited.has(canonical)) return
      visited.add(canonical)
      const manifest = await fileInfo(join(directory, 'SKILL.md'))
      if (manifest) {
        resources.push({
          kind: 'skill',
          name: basename(directory),
          directory: canonical,
          canonicalLocation: canonical,
          origin: this.origin(source, directory),
          warnings: [],
          section: '',
          ...(!manifest.isFile() ? { unsupported: 'SKILL.md is not a regular file.' } : {}),
        })
        if (resources.length > PLUGIN_LIBRARY_LIMIT)
          throw new Error(
            `A source contains more than ${PLUGIN_LIBRARY_LIMIT} Skills. Choose a smaller collection.`,
          )
        return
      }
      for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        if (entry.name === '.git' || entry.name === 'node_modules') continue
        const path = join(directory, entry.name)
        if (entry.isDirectory()) await walk(path, depth + 1)
        else if (entry.isSymbolicLink()) {
          const linked = await fileInfo(path)
          if (linked?.isDirectory()) {
            const linkedManifest = await fileInfo(join(path, 'SKILL.md'))
            if (linkedManifest?.isFile()) await walk(path, depth + 1)
          }
        }
      }
    }
    await walk(source.definition.location, 0)
    return resources
  }

  async scan(source: RegisteredToolSource, signal: AbortSignal): Promise<ToolSourceResource[]> {
    if (source.public.status !== 'detected')
      throw new Error(source.public.message ?? 'The selected source is no longer available.')
    if (source.definition.kind === 'skill') return this.skills(source, signal)
    const configuration = await this.readConfiguration(source, signal)
    return configuration.adapter.scanConfiguration(source, configuration)
  }

  private async scanConfiguration(
    source: RegisteredToolSource,
    configuration: { data: Record<string, unknown>; canonicalLocation: string; revision?: string },
  ): Promise<ToolSourceResource[]> {
    const servers = await this.servers(configuration.data, source)
    if (servers.length > PLUGIN_LIBRARY_LIMIT)
      throw new Error(`A configuration contains more than ${PLUGIN_LIBRARY_LIMIT} MCP servers.`)
    return servers.map((server) => {
      const base: ResourceBase = {
        name: server.name,
        origin: this.origin(source),
        warnings: [],
        section: source.definition.section ?? '',
        canonicalLocation: configuration.canonicalLocation,
        revision: configuration.revision,
      }
      try {
        const normalized = this.portableConfiguration(
          this.normalizeServer(server.configuration, source),
          source,
        )
        const draft = parseMcpServer(server.name, normalized.configuration)
        const executable = [draft.plugin.command, ...draft.plugin.args]
        if (
          executable.some((part) =>
            /(?:^|[ =])--?(?:token|password|secret|pin|api[-_]?key|authorization)(?:[ =]|$)/i.test(
              part,
            ),
          ) ||
          Object.values(draft.credentials).some(
            (value) =>
              !!value &&
              executable.some(
                (part) =>
                  part === value ||
                  part.endsWith(`=${value}`) ||
                  part.endsWith(` ${value}`) ||
                  (value.length >= 8 && part.includes(value)),
              ),
          )
        )
          throw new Error(
            'Configured values must not be embedded in commands or arguments; use environment variables instead.',
          )
        return { ...base, kind: 'mcp', draft, warnings: normalized.warnings }
      } catch (error) {
        return { ...base, kind: 'mcp', unsupported: sourceError(error) }
      }
    })
  }
}
