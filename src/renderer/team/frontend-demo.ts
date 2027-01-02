import type { AgentTemplate } from '../../shared/agent-library'
import { COMMAND } from '../../shared/command-types'
import type { DesktopBridge, WorkspaceSnapshot } from '../../shared/contracts'
import { mcpPluginSchema, type PluginLibraryEntry } from '../../shared/plugin-library'
import { samePluginDefinition } from '../plugins/plugin-import-target'

const repository = 'https://github.com/anthropics/skills'
const revision = '41bbe19d1a1a7eaab5e7bb9050a417e5c6cffc8f'
const folder = 'skills/frontend-design'
export const designSource = `${repository}/tree/${revision}/${folder}`
const playwright = (id: string) =>
  mcpPluginSchema.parse({
    type: 'mcp',
    id,
    name: 'Playwright',
    enabled: true,
    transport: 'stdio',
    command: 'npx',
    args: ['-y', '@playwright/mcp@0.0.88', '--isolated', '--headless', '--browser', 'chrome'],
  })
const server = playwright('preview')
export const browserCommand = [server.command, ...server.args].join(' ')
export type DemoKind = 'skill' | 'mcp'

function matches({ plugin, source }: PluginLibraryEntry, kind: DemoKind) {
  if (kind === 'skill')
    return (
      plugin.type === 'skill' &&
      source.type === 'github' &&
      source.location.toLowerCase() === repository &&
      source.revision === revision &&
      source.subdirectory === folder
    )
  return (
    plugin.type === 'mcp' &&
    samePluginDefinition(plugin, {
      ...server,
      id: plugin.id,
      name: plugin.name,
      enabled: plugin.enabled,
    })
  )
}

export async function addDemoCapability(
  bridge: Pick<DesktopBridge, 'previewSkills' | 'command' | 'bootstrap'>,
  kind: DemoKind,
  target: AgentTemplate | undefined,
  publish: (snapshot: WorkspaceSnapshot) => void,
) {
  let snapshot = await bridge.bootstrap()
  const settings = snapshot.settings
  if (!settings || settings.globalError)
    throw new Error(settings?.globalError || 'Reload settings first.')
  if (
    target &&
    !settings.global.agentTemplates.some(
      (t) => t.id === target.id && t.revision === target.revision,
    )
  )
    throw new Error('The template changed. Reopen the demo to review your selection.')
  const existing = settings.global.plugins.filter((entry) => matches(entry, kind))
  let entry = existing.find((item) => item.plugin.enabled) ?? existing[0]
  if (!entry) {
    const requestId = crypto.randomUUID()
    if (kind === 'skill') {
      const preview = await bridge.previewSkills({ type: 'github', value: designSource })
      const [skill] = preview.skills
      if (
        preview.skills.length !== 1 ||
        !skill ||
        skill.name !== 'frontend-design' ||
        skill.revision !== revision ||
        skill.subdirectory !== folder ||
        skill.scripts.length
      )
        throw new Error(
          'The preview does not match the pinned frontend-design Skill. Nothing was imported.',
        )
      snapshot = await bridge.command({
        type: COMMAND.importSkills,
        requestId,
        previewId: preview.id,
        selected: [skill.id],
      })
    } else {
      snapshot = await bridge.command({
        type: COMMAND.addMcpPlugins,
        requestId,
        plugins: [{ plugin: playwright(crypto.randomUUID()), credentials: {} }],
      })
    }
    publish(snapshot)
    const result = snapshot.pluginImportResult
    entry = snapshot.settings?.global.plugins.find(
      (item) =>
        result?.requestId === requestId &&
        result.pluginIds.includes(item.plugin.id) &&
        matches(item, kind),
    )
    if (!entry) throw new Error('Could not confirm the import. Check Skills & MCP before retrying.')
  }
  const { id, type, name, enabled } = entry.plugin
  if (!enabled) throw new Error(`${name} is disabled. Enable it in Skills & MCP before retrying.`)
  if (target && !target.plugins.some((ref) => ref.id === id && ref.type === type)) {
    snapshot = await bridge.command({
      type: COMMAND.saveAgentTemplate,
      template: {
        ...target,
        plugins: [...target.plugins, { id, type, name }],
      },
    })
    publish(snapshot)
    if (
      !snapshot.settings?.global.agentTemplates
        .find((t) => t.id === target.id)
        ?.plugins.some((ref) => ref.id === id && ref.type === type)
    )
      throw new Error('The capability was removed. Review Skills & MCP and retry.')
  }
  return snapshot
}
