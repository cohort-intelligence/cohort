import { randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { temporaryDirectory } from '../../support/project'
import { testCredentialCipher } from '../../support/credential-cipher'
import { SettingsStore } from '../../../src/main/storage/settings-store'
import { PluginLibrary } from '../../../src/main/plugins/plugin-library'
import { ToolCapabilityImporter } from '../../../src/main/plugins/tool-capability-importer'
import {
  ToolSourceAdapter,
  sourceObject,
  type RegisteredToolSource,
  type ToolSourceContext,
  type ToolSourceLocation,
} from '../../../src/main/plugins/sources/base'
import {
  toolImportCatalogueSchema,
  toolImportPreviewSchema,
  type ToolImportCatalogue,
} from '../../../src/shared/tool-import'

afterEach(() => vi.restoreAllMocks())

async function file(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value))
}
async function skill(directory: string, name = 'portable'): Promise<string> {
  const markdown = `---\nname: ${name}\ndescription: Portable fixture instructions.\n---\nKeep the source unchanged.\n`
  await file(join(directory, 'SKILL.md'), markdown)
  await file(
    join(directory, 'scripts', 'never-run.mjs'),
    'throw new Error("Imports must not execute scripts")\n',
  )
  return markdown
}
async function fixture(adapters?: ToolSourceAdapter[]) {
  const root = await temporaryDirectory()
  const home = join(root, 'home')
  const project = join(root, 'repository')
  await mkdir(home)
  await mkdir(project)
  const environment = {
    CODEX_HOME: join(home, 'codex-custom'),
    CLAUDE_CONFIG_DIR: join(home, 'claude-custom'),
    COPILOT_HOME: join(home, 'copilot-custom'),
    APPDATA: join(root, 'appdata'),
    EXTERNAL: 'synthetic-external-value',
  }
  const store = new SettingsStore(join(root, 'data'))
  const library = new PluginLibrary(join(root, 'data'), store, testCredentialCipher())
  const context = { home, environment, platform: 'win32' as const }
  const importer = new ToolCapabilityImporter(library.importer, library, context, adapters)
  return { root, home, project, environment, context, store, library, importer }
}
function detected(catalogue: ToolImportCatalogue, toolId: string, kind?: 'skill' | 'mcp') {
  return catalogue.sources
    .filter(
      (source) =>
        source.status === 'detected' &&
        source.toolId === toolId &&
        (!kind || source.kinds.includes(kind)),
    )
    .map((source) => source.id)
}
function request(preview: Awaited<ReturnType<ToolCapabilityImporter['preview']>>) {
  return {
    previewId: preview.id,
    selected: preview.candidates
      .filter((candidate) => candidate.availability !== 'unsupported')
      .map((candidate) => candidate.id),
    copyConfiguredValues: [],
  }
}

class FutureToolSource extends ToolSourceAdapter {
  readonly id = 'future-agent'
  readonly label = 'Future agent'
  protected locations(context: ToolSourceContext): ToolSourceLocation[] {
    const root = { directory: join(context.home, 'future'), label: 'User configuration' }
    return [
      {
        location: join(root.directory, 'skills'),
        root,
        label: 'Future Skills',
        kind: 'skill',
        scope: 'user',
      },
      {
        location: join(root.directory, 'mcp.json'),
        root,
        label: 'Future MCP',
        kind: 'mcp',
        scope: 'user',
      },
    ]
  }
  protected async servers(configuration: Record<string, unknown>, source: RegisteredToolSource) {
    const base = await super.servers(configuration, source)
    const overrides = Object.entries(sourceObject(configuration.overrides ?? {})).map(
      ([name, configuration]) => ({ name, configuration }),
    )
    return this.mergeServers(base, overrides, (base, override) => ({
      ...sourceObject(base),
      ...sourceObject(override),
    }))
  }
}

describe('Extensible native tool sources', () => {
  it('enforces the exact 4 MiB file limit after adding a missing native Skill name', async () => {
    const f = await fixture()
    const directory = join(f.home, '.agents', 'skills', 'boundary')
    const nativeHeader = '---\ndescription: Fixture.\n---\n'
    const normalizedHeader = '---\ndescription: Fixture.\nname: boundary\n---\n'
    const bytes = 4 * 1024 * 1024
    const original = nativeHeader + 'x'.repeat(bytes - Buffer.byteLength(normalizedHeader))
    await file(join(directory, 'SKILL.md'), original)
    const catalogue = await f.importer.discover()
    const first = await f.importer.preview(
      detected(catalogue, 'codex', 'skill'),
      new AbortController().signal,
    )
    expect(first.candidates[0]?.availability).toBe('importable')
    await f.importer.commit(request(first), new AbortController().signal, () => {})
    const installed = (await f.store.global()).plugins[0]!.plugin
    if (installed.type !== 'skill') throw new Error('Expected a Skill.')
    expect((await readFile(join(installed.directory, 'SKILL.md'))).length).toBe(bytes)
    expect(await readFile(join(directory, 'SKILL.md'), 'utf8')).toBe(original)
    await file(join(directory, 'SKILL.md'), `${original}x`)
    const next = await f.importer.preview(
      detected(catalogue, 'codex', 'skill'),
      new AbortController().signal,
    )
    expect(next.candidates[0]?.availability).toBe('unsupported')
    expect(next.candidates[0]?.warnings.join(' ')).toContain(
      'normalized Skill manifest exceeds 4 MiB',
    )
  })

  it('counts BOM removal when normalizing an exact 32 MiB native Skill snapshot', async () => {
    const f = await fixture()
    const directory = join(f.home, '.agents', 'skills', 'boundary')
    const original = '\uFEFF---\ndescription: Fixture.\n---\nBody.\n'
    const normalized = '---\ndescription: Fixture.\nname: boundary\n---\nBody.\n'
    await file(join(directory, 'SKILL.md'), original)
    let remaining = 32 * 1024 * 1024 - Buffer.byteLength(normalized)
    let last = ''
    for (let index = 0; remaining; index++) {
      const bytes = Math.min(4 * 1024 * 1024, remaining)
      last = join(directory, `asset-${index}.txt`)
      await writeFile(last, Buffer.alloc(bytes, 97))
      remaining -= bytes
    }
    const catalogue = await f.importer.discover()
    const ids = detected(catalogue, 'codex', 'skill')
    expect(
      (await f.importer.preview(ids, new AbortController().signal)).candidates[0]?.availability,
    ).toBe('importable')
    await writeFile(last, Buffer.concat([await readFile(last), Buffer.from('x')]))
    const next = await f.importer.preview(ids, new AbortController().signal)
    expect(next.candidates[0]?.availability).toBe('unsupported')
    expect(next.candidates[0]?.warnings.join(' ')).toContain(
      'normalized Skill snapshot exceeds 32 MiB',
    )
    expect(await readFile(join(directory, 'SKILL.md'), 'utf8')).toBe(original)
  })

  it('discovers isolated overrides, profiles and opt-in repository files, and coalesces shared Skills and MCP', async () => {
    const f = await fixture()
    const nested = join(f.project, 'packages', 'client')
    const profileRoot = join(f.environment.APPDATA, 'Code - Insiders', 'User')
    const profilePath = join('profiles', 'profile-1', 'mcp.json')
    await skill(join(f.home, '.agents', 'skills', 'shared'))
    await file(
      join(f.environment.CODEX_HOME, 'config.toml'),
      '[mcp_servers.codex]\ncommand="node"\n',
    )
    await file(join(f.environment.CLAUDE_CONFIG_DIR, '.claude.json'), {
      mcpServers: { claude: { command: 'node' } },
    })
    await file(join(f.environment.COPILOT_HOME, 'mcp-config.json'), {
      mcpServers: { cli: { command: 'node' } },
    })
    await file(join(profileRoot, profilePath), '{"servers":{"profile":{"command":"node",}},}')
    await file(join(f.project, '.mcp.json'), {
      mcpServers: { shared: { command: 'node', args: ['same.mjs'] } },
    })
    await file(join(nested, '.github', 'mcp.json'), {
      mcpServers: { repository: { command: 'node' } },
    })
    const catalogue = toolImportCatalogueSchema.parse(
      await f.importer.discover({ directory: nested, root: f.project }),
    )
    expect(catalogue.sources.every((source) => source.location.startsWith(f.root))).toBe(true)
    for (const [toolId, directory, relative] of [
      ['codex', f.environment.CODEX_HOME, 'config.toml'],
      ['codex', join(f.home, '.agents'), 'skills'],
      ['claude', f.environment.CLAUDE_CONFIG_DIR, '.claude.json'],
      ['copilot-cli', f.environment.COPILOT_HOME, 'mcp-config.json'],
      ['copilot-vscode', profileRoot, profilePath],
      ['copilot-cli', f.project, join('packages', 'client', '.github', 'mcp.json')],
    ] as const) {
      expect(catalogue.sources).toContainEqual(
        expect.objectContaining({
          toolId,
          status: 'detected',
          location: join(directory, relative),
          displayPath: { root: { directory, label: expect.any(String) }, relative },
        }),
      )
    }
    const sources = catalogue.sources.filter(
      (source) =>
        source.status === 'detected' &&
        (source.location === join(f.home, '.agents', 'skills') ||
          source.location === join(f.project, '.mcp.json')),
    )
    const preview = toolImportPreviewSchema.parse(
      await f.importer.preview(
        sources.map((source) => source.id),
        new AbortController().signal,
      ),
    )
    expect(preview.candidates).toHaveLength(2)
    expect(
      preview.candidates
        .find((candidate) => candidate.kind === 'skill')
        ?.origins.map((origin) => origin.toolId)
        .sort(),
    ).toEqual(['codex', 'copilot-cli', 'cursor'])
    expect(preview.candidates.find((candidate) => candidate.kind === 'mcp')?.origins).toHaveLength(
      2,
    )
  })

  it('imports Cursor user and repository definitions without copying secrets or dropping incompatible options', async () => {
    const f = await fixture()
    const user = join(f.home, '.cursor')
    const project = join(f.project, '.cursor')
    await skill(join(user, 'skills', 'personal'), 'personal')
    await skill(join(project, 'skills', 'review'), 'review')
    await skill(join(f.project, '.agents', 'skills', 'shared'), 'shared')
    await file(join(user, 'mcp.json'), {
      mcpServers: {
        docs: {
          url: 'https://example.invalid/mcp',
          headers: { Authorization: 'synthetic-private' },
        },
        oauth: { url: 'https://example.invalid/mcp', auth: { CLIENT_SECRET: 'synthetic-private' } },
      },
    })
    await file(join(project, 'mcp.json'), {
      mcpServers: {
        local: { command: 'node', args: ['${workspaceFolder}'], env: { ALIAS: '${env:EXTERNAL}' } },
        file: { command: 'node', envFile: '.env' },
        dynamic: { command: '${command:pick}' },
      },
    })
    const catalogue = await f.importer.discover({ directory: f.project, root: f.project })
    const signal = new AbortController().signal
    const preview = await f.importer.preview(detected(catalogue, 'cursor'), signal)
    expect(JSON.stringify(preview)).not.toContain('synthetic-private')
    expect(
      preview.candidates
        .filter((item) => item.availability === 'unsupported')
        .map((item) => item.name)
        .sort(),
    ).toEqual(['dynamic', 'file', 'oauth'])
    await f.importer.commit(request(preview), signal, () => {})
    const entries = (await f.store.global()).plugins
    expect(entries.map((entry) => entry.plugin.name).sort()).toEqual([
      'docs',
      'local',
      'personal',
      'review',
      'shared',
    ])
    expect(entries.find((entry) => entry.plugin.name === 'local')?.plugin).toMatchObject({
      args: [f.project],
      environmentAliases: { ALIAS: 'EXTERNAL' },
    })
    expect(JSON.stringify(entries)).not.toContain('synthetic-private')
  })

  it('distinguishes default Claude settings in the home from Skills in its config directory', async () => {
    const f = await fixture()
    const importer = new ToolCapabilityImporter(f.library.importer, f.library, {
      ...f.context,
      environment: {},
    })
    await file(join(f.home, '.claude.json'), { mcpServers: {} })
    await skill(join(f.home, '.claude', 'skills', 'local'))
    const { sources } = await importer.discover()
    expect(sources.find((source) => source.label === 'Claude user MCP')?.displayPath).toEqual({
      root: { directory: f.home, label: 'User home' },
      relative: '.claude.json',
    })
    expect(sources.find((source) => source.label === 'Claude user Skills')?.displayPath).toEqual({
      root: { directory: join(f.home, '.claude'), label: 'User configuration' },
      relative: 'skills',
    })
  })

  it('recognizes manually chosen MCP files by content and preserves native normalization', async () => {
    const f = await fixture()
    const files = [
      ['renamed.json', '[mcp_servers.codex]\ncommand="node"\nenabled=false\n'],
      [
        'editor.backup',
        '{// VS Code JSONC\n"servers":{"editor":{"command":"node","args":["${workspaceFolder}"],},},}',
      ],
      ['portable.json', { mcpServers: { portable: { command: 'node' } } }],
      [
        'cli.json',
        {
          mcpServers: {
            cli: { type: 'local', command: 'node', tools: ['*'] },
            restricted: { type: 'local', command: 'node', tools: ['read_only'] },
          },
        },
      ],
    ] as const
    const sources = await Promise.all(
      files.map(async ([name, configuration]) => {
        const path = join(f.root, 'manual', name)
        await file(path, configuration)
        return f.importer.registerChosenSource({ kind: 'mcp' }, path, {
          directory: f.project,
          root: f.project,
        })
      }),
    )
    const preview = await f.importer.preview(
      sources.map((source) => source.id),
      new AbortController().signal,
    )
    expect(preview.issues).toEqual([])
    expect(preview.candidates).toMatchObject([
      { name: 'codex', enabled: false, origins: [{ toolId: 'codex', scope: 'manual' }] },
      {
        name: 'editor',
        connection: { args: [f.project] },
        origins: [{ toolId: 'copilot-vscode' }],
      },
      { name: 'portable', availability: 'importable', origins: [{ toolId: 'manual' }] },
      {
        name: 'cli',
        availability: 'importable',
        connection: { transport: 'stdio' },
        origins: [{ toolId: 'copilot-cli' }],
      },
      {
        name: 'restricted',
        availability: 'unsupported',
        warnings: [expect.stringContaining('Restricted Copilot tool lists')],
      },
    ])
  })

  it('reports invalid or ambiguous manual MCP files without warning about valid empty sections', async () => {
    const f = await fixture()
    const sources = await Promise.all(
      [
        { otherSettings: true },
        { mcpServers: {}, servers: {} },
        '{"mcpServers":{"TOKEN":"synthetic-malformed-private-value"',
        { mcpServers: null },
        { mcpServers: {} },
      ].map(async (contents, index) => {
        const path = join(f.root, `manual-${index}.json`)
        await file(path, contents)
        return f.importer.registerChosenSource({ kind: 'mcp' }, path)
      }),
    )
    const preview = await f.importer.preview(
      sources.map((source) => source.id),
      new AbortController().signal,
    )
    expect(preview.candidates).toEqual([])
    expect(preview.issues).toMatchObject(
      [
        'No MCP section found',
        'multiple MCP formats',
        'Invalid JSONC configuration',
        'mcpServers must be an object',
      ].map((message, index) => ({
        sourceId: sources[index]!.id,
        message: expect.stringContaining(message),
      })),
    )
    expect(JSON.stringify(preview.issues)).not.toContain('synthetic-malformed-private-value')
  })

  it('maps native Codex TOML, cwd, env_vars, disabled state and Bearer references without exposing values', async () => {
    const f = await fixture()
    await file(
      join(f.environment.CODEX_HOME, 'config.toml'),
      `
[mcp_servers.local]
command = 'node'
args = ['server.mjs']
cwd = '${f.project}'
env_vars = ['EXTERNAL']
enabled = false
startup_timeout_sec = 15
[mcp_servers.local.env]
PRIVATE = 'synthetic-codex-private-value'
[mcp_servers.remote]
url = 'https://example.invalid/mcp'
bearer_token_env_var = 'EXTERNAL'
[mcp_servers.remote.http_headers]
X-Account = 'synthetic-account-value'
[mcp_servers.restricted]
command = 'node'
enabled_tools = ['read_only']
[mcp_servers.empty_allowlist]
command = 'node'
enabled_tools = []
`,
    )
    const catalogue = await f.importer.discover({ directory: f.project, root: f.project })
    const preview = await f.importer.preview(
      detected(catalogue, 'codex', 'mcp'),
      new AbortController().signal,
    )
    expect(preview.candidates).toHaveLength(4)
    expect(preview.candidates.find((candidate) => candidate.name === 'local')).toMatchObject({
      enabled: false,
      connection: { cwd: f.project },
      availability: 'configuration-required',
    })
    expect(
      preview.candidates.find((candidate) => candidate.name === 'restricted')?.availability,
    ).toBe('unsupported')
    expect(
      preview.candidates.find((candidate) => candidate.name === 'empty_allowlist')?.availability,
    ).toBe('unsupported')
    expect(JSON.stringify(preview)).not.toContain('synthetic-codex-private-value')
    expect(JSON.stringify(preview)).not.toContain('synthetic-account-value')
    await f.importer.commit(request(preview), new AbortController().signal, () => {})
    const plugins = (await f.store.global()).plugins
    expect(plugins.find((entry) => entry.plugin.name === 'local')?.plugin).toMatchObject({
      cwd: f.project,
      environment: ['EXTERNAL', 'PRIVATE'],
      enabled: false,
    })
    expect(plugins.find((entry) => entry.plugin.name === 'remote')?.plugin).toMatchObject({
      headerEnvironment: { Authorization: 'EXTERNAL' },
      headerPrefixes: { Authorization: 'Bearer ' },
    })
    expect(await f.library.credentialNames()).toEqual({})
  })

  it('reads only Claude user and matching local-project records, not unrelated state', async () => {
    const f = await fixture()
    await file(join(f.environment.CLAUDE_CONFIG_DIR, '.claude.json'), {
      oauthAccount: { token: 'synthetic-login-state-do-not-import' },
      mcpServers: { user: { command: 'node' } },
      projects: {
        [f.project.replace(/\\/g, '/')]: { mcpServers: { local: { command: 'node' } } },
        [join(f.root, 'other')]: { mcpServers: { unrelated: { command: 'node' } } },
      },
    })
    const catalogue = await f.importer.discover({ directory: f.project, root: f.project })
    const preview = await f.importer.preview(
      detected(catalogue, 'claude', 'mcp'),
      new AbortController().signal,
    )
    expect(preview.candidates.map((candidate) => candidate.name).sort()).toEqual(['local', 'user'])
    expect(
      preview.candidates.find((candidate) => candidate.name === 'local')?.origins[0]?.scope,
    ).toBe('project')
    expect(JSON.stringify(preview)).not.toContain('synthetic-login-state')
    expect(JSON.stringify(preview)).not.toContain('unrelated')
  })

  it('treats empty VS Code configs as empty sources but still reports malformed JSONC', async () => {
    const f = await fixture()
    const user = join(f.environment.APPDATA, 'Code', 'User')
    await file(join(user, 'mcp.json'), '')
    await file(join(user, 'profiles', 'blank', 'mcp.json'), '\uFEFF  // No servers yet\n')
    await file(join(user, 'profiles', 'broken', 'mcp.json'), '{"servers":')
    await file(join(f.project, '.vscode', 'mcp.json'), { servers: { local: { command: 'node' } } })
    const catalogue = await f.importer.discover({ directory: f.project, root: f.project })
    const preview = await f.importer.preview(
      detected(catalogue, 'copilot-vscode', 'mcp'),
      new AbortController().signal,
    )
    expect(preview.candidates.map((item) => item.name)).toEqual(['local'])
    expect(preview.issues).toEqual([
      {
        sourceId: catalogue.sources.find((source) => source.label === 'VS Code profile broken')!.id,
        message: expect.stringContaining('Invalid JSONC configuration'),
      },
    ])
    const result = await f.importer.commit(request(preview), new AbortController().signal, () => {})
    expect(result.imported.map((entry) => entry.name)).toEqual(['local'])
  })

  it('supports Copilot local aliases and VS Code JSONC, env aliases, input placeholders and workspace variables', async () => {
    const f = await fixture()
    await file(join(f.environment.COPILOT_HOME, 'mcp-config.json'), {
      mcpServers: {
        cli: { type: 'local', command: 'node', tools: ['*'] },
        restricted: { command: 'node', tools: ['only_one_tool'] },
      },
    })
    await file(
      join(f.environment.APPDATA, 'Code', 'User', 'mcp.json'),
      `// JSONC is intentional
${JSON.stringify({
  inputs: [{ id: 'auth-token', type: 'command', command: 'must.not.execute' }],
  servers: {
    local: {
      type: 'stdio',
      command: 'node',
      cwd: '${workspaceFolder}',
      env: { ALIASED: '${env:EXTERNAL}' },
    },
    remote: {
      type: 'http',
      url: 'https://example.invalid/mcp',
      headers: {
        Authorization: 'Bearer ${input:auth-token}',
        'X-Other': '${input:auth_token}',
      },
    },
    unsupported: { command: 'node', envFile: 'private.env' },
  },
})}`,
    )
    const catalogue = await f.importer.discover({ directory: f.project, root: f.project })
    const preview = await f.importer.preview(
      [
        ...detected(catalogue, 'copilot-cli', 'mcp'),
        ...detected(catalogue, 'copilot-vscode', 'mcp'),
      ],
      new AbortController().signal,
    )
    expect(
      preview.candidates.find((candidate) => candidate.name === 'cli')?.connection?.transport,
    ).toBe('stdio')
    expect(
      preview.candidates.filter((candidate) => candidate.availability === 'unsupported'),
    ).toHaveLength(2)
    await f.importer.commit(request(preview), new AbortController().signal, () => {})
    const entries = (await f.store.global()).plugins
    expect(entries.find((entry) => entry.plugin.name === 'local')?.plugin).toMatchObject({
      cwd: f.project,
      environmentAliases: { ALIASED: 'EXTERNAL' },
    })
    const remote = entries.find((entry) => entry.plugin.name === 'remote')!.plugin
    if (remote.type !== 'mcp') throw new Error('Expected an MCP definition.')
    expect(remote.headerPrefixes).toEqual({ Authorization: 'Bearer ' })
    const names = Object.values(remote.headerEnvironment!)
    expect(names.every((name) => name.startsWith('COHORT_INPUT_AUTH_TOKEN_'))).toBe(true)
    expect(new Set(names).size).toBe(2)
  })

  it('isolates malformed Skills and native behavior, and normalizes a missing name only in the copied snapshot', async () => {
    const f = await fixture()
    const root = join(f.home, '.agents', 'skills')
    const original = '---\ndescription: A native folder-named Skill.\n---\nBody.\n'
    await file(join(root, 'folder-name', 'SKILL.md'), original)
    await file(join(root, 'invalid', 'SKILL.md'), 'Missing frontmatter')
    await file(
      join(root, 'fork', 'SKILL.md'),
      '---\nname: fork\ndescription: Native behavior.\ncontext: fork\n---\nBody.\n',
    )
    const catalogue = await f.importer.discover()
    const preview = await f.importer.preview(
      catalogue.sources
        .filter((source) => source.status === 'detected' && source.location === root)
        .map((source) => source.id),
      new AbortController().signal,
    )
    expect(preview.candidates).toHaveLength(3)
    expect(preview.candidates.every((candidate) => candidate.origins.length === 3)).toBe(true)
    expect(
      preview.candidates.filter((candidate) => candidate.availability === 'unsupported'),
    ).toHaveLength(2)
    const valid = preview.candidates.find((candidate) => candidate.name === 'folder-name')!
    expect(valid.warnings[0]).toContain('original file stays unchanged')
    await expect(
      f.importer.commit(
        { ...request(preview), selected: preview.candidates.map((candidate) => candidate.id) },
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toThrow('supported capabilities')
    await f.importer.commit(request(preview), new AbortController().signal, () => {})
    const entry = (await f.store.global()).plugins[0]!.plugin
    if (entry.type !== 'skill') throw new Error('Expected a Skill.')
    expect(await readFile(join(entry.directory, 'SKILL.md'), 'utf8')).toContain('name: folder-name')
    expect(await readFile(join(root, 'folder-name', 'SKILL.md'), 'utf8')).toBe(original)
  })

  it('adds a future source using the base parser, override helper, registry and unchanged commit workflow', async () => {
    const f = await fixture([new FutureToolSource()])
    await skill(join(f.home, 'future', 'skills', 'portable'))
    await file(join(f.home, 'future', 'mcp.json'), {
      mcpServers: { inherited: { command: 'node', args: ['keep.mjs'] } },
      overrides: { inherited: { disabled: true } },
    })
    const catalogue = await f.importer.discover()
    expect(catalogue.tools).toEqual([
      { id: 'future-agent', label: 'Future agent' },
      { id: 'manual', label: 'Manual sources' },
    ])
    const preview = await f.importer.preview(
      detected(catalogue, 'future-agent'),
      new AbortController().signal,
    )
    await f.importer.commit(request(preview), new AbortController().signal, () => {})
    expect((await f.store.global()).plugins).toHaveLength(2)
    expect(
      (await f.store.global()).plugins.find((entry) => entry.plugin.type === 'mcp')?.plugin,
    ).toMatchObject({ command: 'node', args: ['keep.mjs'], enabled: false })
  })
})

describe('Approved mixed import snapshots and persistence', () => {
  it('copies approved Skill files and opt-in encrypted values, detects supporting-file changes and ignores credential rotations', async () => {
    const f = await fixture()
    const source = join(f.home, '.agents', 'skills', 'portable')
    const original = await skill(source)
    await file(join(source, 'support.txt'), 'approved supporting file')
    const config = join(f.environment.COPILOT_HOME, 'mcp-config.json')
    await file(config, {
      mcpServers: { service: { command: 'node', env: { TOKEN: 'synthetic-approved-secret' } } },
    })
    const catalogue = await f.importer.discover()
    const sourceIds = detected(catalogue, 'copilot-cli')
    const preview = await f.importer.preview(sourceIds, new AbortController().signal)
    const mcp = preview.candidates.find((candidate) => candidate.kind === 'mcp')!
    expect(JSON.stringify(preview)).not.toContain('synthetic-approved-secret')
    await file(join(source, 'support.txt'), 'new supporting file')
    await file(config, {
      mcpServers: { service: { command: 'node', env: { TOKEN: 'synthetic-rotated-secret' } } },
    })
    await f.importer.commit(
      { ...request(preview), copyConfiguredValues: [mcp.id] },
      new AbortController().signal,
      () => {},
    )
    let entries = (await f.store.global()).plugins
    const copied = entries.find((entry) => entry.plugin.type === 'skill')!.plugin
    if (copied.type !== 'skill') throw new Error('Expected a Skill.')
    expect(await readFile(join(copied.directory, 'SKILL.md'), 'utf8')).toBe(original)
    expect(await readFile(join(copied.directory, 'support.txt'), 'utf8')).toBe(
      'approved supporting file',
    )
    const saved = entries.find((entry) => entry.plugin.type === 'mcp')!.plugin
    if (saved.type !== 'mcp') throw new Error('Expected an MCP definition.')
    expect(await f.library.environment(saved.id, saved)).toEqual({
      TOKEN: 'synthetic-approved-secret',
    })
    expect(await readFile(f.store.globalPath, 'utf8')).not.toContain('synthetic-')
    expect(
      await readFile(join(f.root, 'data', 'plugins', 'credentials.json'), 'utf8'),
    ).not.toContain('synthetic-')
    const next = await f.importer.preview(sourceIds, new AbortController().signal)
    expect(next.candidates.find((candidate) => candidate.kind === 'skill')?.duplicate).toBe(
      'changed',
    )
    expect(next.candidates.find((candidate) => candidate.kind === 'mcp')?.duplicate).toBe(
      'existing',
    )
    const changed = next.candidates.find((candidate) => candidate.kind === 'skill')!
    await f.importer.commit(
      { previewId: next.id, selected: [changed.id], copyConfiguredValues: [] },
      new AbortController().signal,
      () => {},
    )
    entries = (await f.store.global()).plugins
    expect(entries).toHaveLength(3)
    expect(await readFile(join(copied.directory, 'support.txt'), 'utf8')).toBe(
      'approved supporting file',
    )
    expect(await readFile(join(source, 'support.txt'), 'utf8')).toBe('new supporting file')
  })

  it('imports exactly 1000 MCP definitions in guarded storage batches without executing a server', async () => {
    const f = await fixture()
    const marker = join(f.root, 'never-started')
    const start = `require('node:fs').appendFileSync(${JSON.stringify(marker)}, 'started')`
    await file(join(f.environment.COPILOT_HOME, 'mcp-config.json'), {
      mcpServers: Object.fromEntries(
        Array.from({ length: 1000 }, (_, index) => [
          `server-${index}`,
          { command: process.execPath, args: ['-e', start] },
        ]),
      ),
    })
    const catalogue = await f.importer.discover()
    const preview = await f.importer.preview(
      detected(catalogue, 'copilot-cli'),
      new AbortController().signal,
    )
    const extra = join(f.root, 'extra.json')
    await file(extra, { servers: { overflow: { command: 'node' } } })
    const source = await f.importer.registerChosenSource({ kind: 'mcp' }, extra)
    const limited = await f.importer.preview(
      [...detected(catalogue, 'copilot-cli'), source.id],
      new AbortController().signal,
    )
    expect(limited.issues).toEqual([
      { sourceId: source.id, message: expect.stringContaining('Preview limit') },
    ])
    expect(limited.candidates).toHaveLength(preview.candidates.length)
    const add = vi.spyOn(f.library, 'add')
    const result = await f.importer.commit(request(limited), new AbortController().signal, () => {})
    expect(add.mock.calls.map(([entries]) => entries.length)).toEqual([
      ...Array<number>(33).fill(30),
      10,
    ])
    expect(result.imported).toHaveLength(1000)
    expect((await f.store.global()).plugins).toHaveLength(1000)
    await expect(stat(marker)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('keeps a later Skill source when an MCP batch fails and retries only missing entries', async () => {
    const f = await fixture()
    const source = join(f.home, '.agents', 'skills', 'portable')
    await skill(source)
    await file(join(source, 'support.txt'), 'approved')
    await file(join(f.environment.COPILOT_HOME, 'mcp-config.json'), {
      mcpServers: Object.fromEntries(
        Array.from({ length: 31 }, (_, index) => [`server-${index}`, { command: 'node' }]),
      ),
    })
    const catalogue = await f.importer.discover()
    const ids = [
      ...detected(catalogue, 'copilot-cli', 'mcp'),
      ...detected(catalogue, 'codex', 'skill'),
    ]
    const preview = await f.importer.preview(ids, new AbortController().signal)
    const save = f.library.add.bind(f.library)
    let calls = 0
    const failing = vi.spyOn(f.library, 'add').mockImplementation(async (entries, credentials) => {
      if (++calls === 2) throw new Error('Second batch refused')
      await save(entries, credentials)
    })
    await expect(
      f.importer.commit(request(preview), new AbortController().signal, () => {}),
    ).rejects.toThrow(/31 imported.*Copilot CLI MCP.*Second batch refused/)
    expect(f.importer.progress?.status).toBe('failed')
    const saved = (await f.store.global()).plugins
    expect(saved).toHaveLength(31)
    expect(saved.some((entry) => entry.plugin.type === 'skill')).toBe(true)
    await file(join(source, 'support.txt'), 'changed after failure')
    failing.mockRestore()
    const result = await f.importer.commit(request(preview), new AbortController().signal, () => {})
    expect(result.imported.map((entry) => entry.name)).toEqual(['server-30'])
    expect(result.skipped).toHaveLength(31)
    expect(result.resolved).toHaveLength(32)
    const entries = (await f.store.global()).plugins
    expect(new Set(result.resolved.map((entry) => entry.pluginId))).toEqual(
      new Set(entries.map((entry) => entry.plugin.id)),
    )
    expect(entries).toHaveLength(32)
    const copied = entries.find((entry) => entry.plugin.type === 'skill')!.plugin
    if (copied.type !== 'skill') throw new Error('Expected a Skill.')
    expect(await readFile(join(copied.directory, 'support.txt'), 'utf8')).toBe('approved')
  })

  it('rolls back a failed Skill source without blocking another source of the same app', async () => {
    const f = await fixture()
    await skill(join(f.home, '.agents', 'skills', 'portable'))
    await file(
      join(f.environment.CODEX_HOME, 'config.toml'),
      '[mcp_servers.docs]\ncommand="node"\n',
    )
    const catalogue = await f.importer.discover()
    const ids = [...detected(catalogue, 'codex', 'skill'), ...detected(catalogue, 'codex', 'mcp')]
    const signal = new AbortController().signal
    const preview = await f.importer.preview(ids, signal)
    vi.spyOn(f.library, 'add').mockRejectedValueOnce(new Error('Skill save refused'))
    await expect(f.importer.commit(request(preview), signal, () => {})).rejects.toThrow(
      /1 imported.*Shared user Skills.*Skill save refused/,
    )
    expect(await readdir(join(f.root, 'data', 'plugins', 'skills'))).toEqual([])
    expect((await f.store.global()).plugins.map((entry) => entry.plugin.name)).toEqual(['docs'])
    const retry = await f.importer.commit(request(preview), signal, () => {})
    expect(retry.imported.map((entry) => entry.kind)).toEqual(['skill'])
    expect(retry.resolved).toHaveLength(2)
  })

  it('stops before writing another source when cancellation interrupts a save', async () => {
    const f = await fixture()
    await file(
      join(f.environment.CODEX_HOME, 'config.toml'),
      '[mcp_servers.docs]\ncommand="node"\n',
    )
    await file(join(f.environment.COPILOT_HOME, 'mcp-config.json'), {
      mcpServers: { other: { command: 'node' } },
    })
    const catalogue = await f.importer.discover()
    const controller = new AbortController()
    const preview = await f.importer.preview(
      [...detected(catalogue, 'codex'), ...detected(catalogue, 'copilot-cli')],
      controller.signal,
    )
    const save = vi.spyOn(f.library, 'add').mockImplementationOnce(async () => {
      controller.abort(new Error('Import cancelled'))
      throw new Error('Interrupted write')
    })
    await expect(f.importer.commit(request(preview), controller.signal, () => {})).rejects.toThrow(
      'Import cancelled',
    )
    expect(save).toHaveBeenCalledTimes(1)
    expect((await f.store.global()).plugins).toHaveLength(0)
  })

  it('enforces exact fingerprints inside serialized writes when two previews race', async () => {
    const f = await fixture()
    await file(join(f.environment.COPILOT_HOME, 'mcp-config.json'), {
      mcpServers: { service: { command: 'node' } },
    })
    const other = new ToolCapabilityImporter(f.library.importer, f.library, f.context)
    const catalogues = await Promise.all([f.importer.discover(), other.discover()])
    const previews = await Promise.all([
      f.importer.preview(detected(catalogues[0]!, 'copilot-cli'), new AbortController().signal),
      other.preview(detected(catalogues[1]!, 'copilot-cli'), new AbortController().signal),
    ])
    const results = await Promise.allSettled([
      f.importer.commit(request(previews[0]!), new AbortController().signal, () => {}),
      other.commit(request(previews[1]!), new AbortController().signal, () => {}),
    ])
    expect(results.some((result) => result.status === 'fulfilled')).toBe(true)
    expect((await f.store.global()).plugins).toHaveLength(1)
    const failed = results.findIndex((result) => result.status === 'rejected')
    if (failed !== -1) {
      const importer = failed === 0 ? f.importer : other
      const result = await importer.commit(
        request(previews[failed]!),
        new AbortController().signal,
        () => {},
      )
      expect(result.imported).toEqual([])
      expect(result.skipped).toHaveLength(1)
      expect(result.resolved).toHaveLength(1)
      expect(result.resolved[0]!.pluginId).toBe((await f.store.global()).plugins[0]!.plugin.id)
    }
  })

  it('validates exact 2 MiB configuration limits and returns secret-free syntax errors', async () => {
    const f = await fixture()
    const path = join(f.environment.COPILOT_HOME, 'mcp-config.json')
    const json = JSON.stringify({ mcpServers: { service: { command: 'node' } } })
    const exact = json + ' '.repeat(2 * 1024 * 1024 - Buffer.byteLength(json))
    await file(path, exact)
    const catalogue = await f.importer.discover()
    const ids = detected(catalogue, 'copilot-cli')
    expect((await f.importer.preview(ids, new AbortController().signal)).candidates).toHaveLength(1)
    await file(path, `${exact} `)
    const oversized = await f.importer.preview(ids, new AbortController().signal)
    expect(oversized.candidates).toEqual([])
    expect(oversized.issues[0]?.message).toContain('2 MiB')
    await file(path, '{"TOKEN":"synthetic-malformed-private-value"')
    const invalid = await f.importer.preview(ids, new AbortController().signal)
    expect(invalid.issues[0]?.message).toContain('Invalid JSON')
    expect(JSON.stringify(invalid)).not.toContain('synthetic-malformed-private-value')
  })

  it('keeps the combined approved Skill snapshot within the exact 32 MiB limit', async () => {
    const f = await fixture()
    const root = join(f.home, '.agents', 'skills')
    for (const name of ['a', 'b']) {
      const directory = join(root, name)
      const markdown = `---\nname: ${name}\ndescription: Bounded snapshot fixture.\n---\nBody.\n`
      await file(join(directory, 'SKILL.md'), markdown)
      let remaining = 16 * 1024 * 1024 - Buffer.byteLength(markdown)
      for (let index = 0; remaining; index++) {
        const bytes = Math.min(4 * 1024 * 1024, remaining)
        await writeFile(join(directory, `asset-${index}.txt`), Buffer.alloc(bytes, 97))
        remaining -= bytes
      }
    }
    const catalogue = await f.importer.discover()
    const ids = detected(catalogue, 'codex', 'skill')
    const exact = await f.importer.preview(ids, new AbortController().signal)
    expect(exact.candidates.every((candidate) => candidate.availability === 'importable')).toBe(
      true,
    )
    const path = join(root, 'b', 'asset-3.txt')
    await writeFile(path, Buffer.concat([await readFile(path), Buffer.from('x')]))
    const oversized = await f.importer.preview(ids, new AbortController().signal)
    expect(oversized.candidates.find((candidate) => candidate.name === 'b')?.availability).toBe(
      'unsupported',
    )
    expect(oversized.candidates.find((candidate) => candidate.name === 'b')?.warnings[0]).toContain(
      '32 MiB',
    )
  })

  it('rejects duplicate selections, unknown source tokens, expired previews and already-active commits explicitly', async () => {
    const f = await fixture()
    await file(join(f.environment.COPILOT_HOME, 'mcp-config.json'), {
      mcpServers: { service: { command: 'node' } },
    })
    const catalogue = await f.importer.discover()
    const ids = detected(catalogue, 'copilot-cli')
    await expect(f.importer.preview([randomUUID()], new AbortController().signal)).rejects.toThrow(
      'valid source',
    )
    const preview = await f.importer.preview(ids, new AbortController().signal)
    await expect(
      f.importer.commit(
        { ...request(preview), selected: [preview.candidates[0]!.id, preview.candidates[0]!.id] },
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toThrow('supported capabilities')
    await expect(
      f.importer.commit(
        { ...request(preview), previewId: randomUUID() },
        new AbortController().signal,
        () => {},
      ),
    ).rejects.toThrow('no longer available')
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const save = f.library.add.bind(f.library)
    vi.spyOn(f.library, 'add').mockImplementation(async (entries, credentials) => {
      await gate
      await save(entries, credentials)
    })
    const first = f.importer.commit(request(preview), new AbortController().signal, () => {})
    await expect(
      f.importer.commit(request(preview), new AbortController().signal, () => {}),
    ).rejects.toThrow('already in progress')
    release()
    await first
  })
})
