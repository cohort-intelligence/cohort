import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { assignPlugin, effectivePluginIds } from '../../shared/agent-settings'
import {
  teamSchema,
  type Activity,
  type PersistentState,
  type Plugin,
  type Project,
  type TeamDefinition,
} from '../../shared/contracts'
import {
  CONVERSATION_MCP_AUTHORIZATION,
  PLUGIN_CHOICE_LIMIT,
  conversationMcpServiceKey,
  conversationMcpUrl,
  type McpIssue,
  type PluginChoice,
  type PluginProposal,
} from '../../shared/conversation-plugins'
import { nextTimelineSequence } from '../../shared/conversation-timeline'
import { isPersonal } from '../../shared/personal'
import {
  MCP_ISSUE_MESSAGE,
  PLUGIN_LIBRARY_LIMIT,
  type McpPlugin,
  type PluginCheck,
  type PluginLibraryEntry,
  type PluginTarget,
  type SkillImportSource,
} from '../../shared/plugin-library'
import { projectDirectory } from '../../shared/project-workspace'
import type { GlobalSettings } from '../../shared/settings'
import { MEMBER_ROLE } from '../../shared/team-values'
import type { HostToolScope } from '../agents/tools/contracts'
import { mcpConnectionBinding } from '../plugins/plugin-connection'
import { pluginProviderId } from '../tools/mcp/plugin-provider'

export interface SetupDraft {
  activity: Activity
  pluginSetup: NonNullable<Activity['pluginSetup']>
}

export interface McpIssueTarget {
  activity: Activity
  issue: McpIssue
  project: Project
  member: TeamDefinition['members'][number]
  plugin: McpPlugin
}

export interface WorkspacePluginConversationHost {
  requireOpen(): void
  globalSettings(): GlobalSettings
  state(): Pick<PersistentState, 'discussions' | 'activities'>
  project(id: string): Project
  publish(): void
  persist(): Promise<void>
  saveTeam(project: Project, team: TeamDefinition, risk: boolean): Promise<void>
  pluginTarget(target: PluginTarget): Project
  isDraftChecked(plugin: McpPlugin, credentials: Record<string, string>): boolean
  setPluginCheck(id: string, check: PluginCheck): void
  discoverPlugin(
    input: { plugin: Plugin; credentials?: Record<string, string> },
    directory?: string,
  ): Promise<PluginCheck>
}

export class WorkspacePluginConversation {
  constructor(private readonly host: WorkspacePluginConversationHost) {}

  async propose({ operation, runId, signal }: HostToolScope, proposal: PluginProposal) {
    this.host.requireOpen()
    signal.throwIfAborted()
    const project = this.host.project(operation.projectId)
    const { discussions, activities } = this.host.state()
    const discussion = discussions.find((entry) => entry.id === operation.discussionId)
    if (
      isPersonal(project) ||
      discussion?.projectId !== project.id ||
      discussion.archived ||
      !operation.memberId ||
      !project.team.members.some(
        (member) => member.id === operation.memberId && member.role === MEMBER_ROLE.coordinator,
      )
    )
      throw new Error('Only the project Coordinator can prepare a Plugin setup in this discussion.')
    if (
      proposal.memberId &&
      !project.team.members.some((member) => member.id === proposal.memberId)
    )
      throw new Error(
        'Use an existing Agent ID from the Team, or omit it to add to the library only.',
      )
    if (proposal.type === 'skill') {
      const { source } = proposal
      if (source.type === 'local') {
        if (!isAbsolute(source.value) || /[\u0000-\u001f]/.test(source.value))
          throw new Error('Use an absolute path for a local Skill folder.')
      } else {
        const url = URL.canParse(source.value) ? new URL(source.value) : null
        if (
          url?.origin !== 'https://github.com' ||
          url.username ||
          url.password ||
          url.search ||
          url.hash
        )
          throw new Error('Use a public HTTPS GitHub repository or folder URL without credentials.')
      }
    }

    const drafts = activities.filter((item) => item.runId === runId && item.pluginSetup)
    const same = drafts.find((item) => isDeepStrictEqual(item.pluginSetup?.proposal, proposal))
    if (same) return { draftId: same.id }
    if (drafts.length >= 4) throw new Error('This turn already has four Plugin setup drafts.')
    const draftId = randomUUID()
    activities.push({
      id: draftId,
      projectId: project.id,
      discussionId: discussion.id,
      memberId: operation.memberId,
      runId,
      label: 'Plugin setup draft',
      detail: 'Waiting for user review.',
      status: 'complete',
      createdAt: Date.now(),
      sequence: nextTimelineSequence(discussion.messages, activities),
      pluginSetup: { proposal },
    })
    this.host.publish()
    await this.host.persist()
    return { draftId }
  }

  getSetup(setupId: string): SetupDraft {
    const { activities, discussions } = this.host.state()
    const activity = activities.find((item) => item.id === setupId)
    if (
      !activity?.pluginSetup ||
      !discussions.some((entry) => entry.id === activity.discussionId && !entry.archived)
    )
      throw new Error('This Plugin setup draft is no longer available.')
    return { activity, pluginSetup: activity.pluginSetup }
  }

  private pendingSetup(
    command: { setupId?: string; setupEnable?: boolean; target?: PluginTarget },
    type: 'skill' | 'mcp',
  ): SetupDraft | undefined {
    if (!command.setupId) return
    const setup = this.getSetup(command.setupId)
    const { pluginSetup } = setup
    const proposedType = pluginSetup.proposal.type
    const matches = proposedType === type || (type === 'mcp' && proposedType === 'mcp-batch')
    if (!matches || pluginSetup.result || command.target)
      throw new Error('This Plugin draft does not match the import or has already been saved.')
    if (command.setupEnable && !pluginSetup.proposal.memberId)
      throw new Error('This Plugin draft has no Agent to enable.')
    return setup
  }

  validateSkillPreview(source: SkillImportSource, setupId: string): void {
    const proposal = this.pendingSetup({ setupId }, 'skill')?.pluginSetup.proposal
    if (
      proposal?.type !== 'skill' ||
      !proposal.collection ||
      !isDeepStrictEqual(proposal.source, source)
    )
      throw new Error('This source does not match the proposed Skill collection.')
  }

  prepareSkillImport(command: { setupId?: string; setupEnable?: boolean; target?: PluginTarget }) {
    const setup = this.pendingSetup(command, 'skill')
    const proposal = setup?.pluginSetup.proposal
    const collection =
      setup && proposal?.type === 'skill' && proposal.collection
        ? {
            setupId: setup.activity.id,
            library: this.host.globalSettings().plugins,
            validate: (newCount: number, reused: PluginLibraryEntry[]) => {
              if (this.host.globalSettings().plugins.length + newCount > PLUGIN_LIBRARY_LIMIT)
                throw new Error(
                  `The Plugin library can contain at most ${PLUGIN_LIBRARY_LIMIT} entries. Select fewer Skills.`,
                )
              if (!command.setupEnable || !proposal.memberId) return
              this.host.pluginTarget({
                projectId: setup.activity.projectId,
                memberId: proposal.memberId,
              })
              const disabled = reused.find(({ plugin }) => !plugin.enabled)
              if (disabled) throw new Error(`${disabled.plugin.name} is disabled in the library.`)
            },
          }
        : undefined
    return { setup, collection }
  }

  prepareMcpImport(command: {
    setupId?: string
    setupEnable?: boolean
    target?: PluginTarget
    plugins: { plugin: McpPlugin; credentials: Record<string, string> }[]
  }) {
    const setup = this.pendingSetup(command, 'mcp')
    const proposal = setup?.pluginSetup.proposal
    let checked = false
    let verified: number | undefined
    if (proposal?.type === 'mcp-batch') {
      const services = new Map(
        proposal.services.map((service) => [conversationMcpServiceKey(service), service]),
      )
      verified = 0
      for (const draft of command.plugins) {
        const { plugin } = draft
        if (plugin.transport !== 'http')
          throw new Error('A conversation batch can add only the proposed HTTPS MCP services.')
        const key = conversationMcpServiceKey(plugin)
        const service = services.get(key)
        if (
          !service ||
          !isDeepStrictEqual(
            plugin.headerEnvironment ?? {},
            service.authentication ? { Authorization: CONVERSATION_MCP_AUTHORIZATION } : {},
          )
        )
          throw new Error('The MCP selection does not match the proposed services.')
        services.delete(key)
        if (this.host.isDraftChecked(plugin, draft.credentials)) verified++
      }
      checked = verified === command.plugins.length
      if (
        command.setupEnable &&
        (!checked || command.plugins.some(({ plugin }) => !plugin.enabled))
      )
        throw new Error(
          'Check every selected service with its exact connection and credential before enabling.',
        )
      if (setup && command.setupEnable && proposal.memberId)
        this.host.pluginTarget({
          projectId: setup.activity.projectId,
          memberId: proposal.memberId,
        })
    } else if (setup) {
      const draft = command.plugins[0]!
      if (command.plugins.length !== 1 || draft.plugin.transport !== 'http')
        throw new Error('A conversation draft can add one HTTPS MCP service.')
      conversationMcpUrl.parse(draft.plugin.url)
      checked = this.host.isDraftChecked(draft.plugin, draft.credentials)
      if (command.setupEnable && !checked)
        throw new Error('Check this exact connection and credential before enabling it.')
    }
    return { setup, checked, verified }
  }

  retryEnableSetup(command: {
    setupId?: string
    ids: string[]
    target: PluginTarget
  }): SetupDraft | undefined {
    if (!command.setupId) return undefined
    const setup = this.getSetup(command.setupId)
    if (
      !setup.pluginSetup.result?.checked ||
      !setup.pluginSetup.result.enableRequested ||
      setup.pluginSetup.result.enabled ||
      !isDeepStrictEqual(command.ids, setup.pluginSetup.result.pluginIds) ||
      command.target.projectId !== setup.activity.projectId ||
      command.target.memberId !== setup.pluginSetup.proposal.memberId
    )
      throw new Error('This Agent assignment no longer matches the reviewed Plugin draft.')
    return setup
  }

  async recordChoice(
    activity: Activity | undefined,
    action: PluginChoice['action'],
    perform: (result: Pick<PluginChoice, 'outcome' | 'issue'>) => Promise<void>,
  ): Promise<void> {
    const result: Pick<PluginChoice, 'outcome' | 'issue'> = { outcome: 'failed' }
    const at = Date.now()
    try {
      await perform(result)
    } finally {
      if (activity)
        activity.pluginChoices = [
          ...(activity.pluginChoices ?? []),
          { id: randomUUID(), at, action, ...result },
        ].slice(-PLUGIN_CHOICE_LIMIT)
    }
  }

  recordSetupResult(
    setup: SetupDraft | undefined,
    choice: Pick<PluginChoice, 'outcome' | 'issue'>,
    details: {
      pluginIds: string[]
      checked: boolean
      enable: boolean
      reused: number
      verified?: number
    },
  ): void {
    if (!setup) return
    setup.pluginSetup.result = {
      pluginIds: details.pluginIds,
      checked: details.checked,
      enableRequested: details.enable,
      enabled: false,
      ...(details.reused ? { reused: details.reused } : {}),
      ...(details.verified !== undefined ? { verified: details.verified } : {}),
    }
    choice.outcome = details.enable ? 'added-not-enabled' : 'added'
  }

  markSetupEnabled(
    setup: SetupDraft | undefined,
    choice: Pick<PluginChoice, 'outcome' | 'issue'>,
  ): void {
    if (setup?.pluginSetup.result) setup.pluginSetup.result.enabled = true
    choice.outcome = 'enabled'
  }

  observeIssue(issue: McpIssue): void {
    const plugin = this.host
      .globalSettings()
      .plugins.find((entry) => entry.plugin.id === issue.pluginId)?.plugin
    if (
      issue.kind === 'tool-error' ||
      plugin?.type !== 'mcp' ||
      mcpConnectionBinding(plugin) !== issue.binding
    )
      return
    this.host.setPluginCheck(plugin.id, {
      id: plugin.id,
      status:
        issue.kind === 'credentials-required' ? 'configuration-required' : 'connection-failed',
      issue: issue.kind,
      message: MCP_ISSUE_MESSAGE[issue.kind],
      checkedAt: Date.now(),
      tools: [],
    })
  }

  issueTarget(activityId: string): McpIssueTarget {
    const { activities, discussions } = this.host.state()
    const activity = activities.find((item) => item.id === activityId)
    const issue = activity?.mcpIssue
    if (
      !activity ||
      !issue ||
      issue.removed ||
      !discussions.some((entry) => entry.id === activity.discussionId && !entry.archived)
    )
      throw new Error('This MCP recovery action is no longer available.')
    const project = this.host.project(activity.projectId)
    const member = project.team.members.find((entry) => entry.id === activity.memberId)
    const plugin = project.team.plugins.find((entry) => entry.id === issue.pluginId)
    if (
      !member ||
      plugin?.type !== 'mcp' ||
      mcpConnectionBinding(plugin) !== issue.binding ||
      !effectivePluginIds(project.team, member).has(plugin.id)
    )
      throw new Error(
        'The original Agent or MCP connection changed. Review the current Agent settings.',
      )
    return { activity, issue, project, member, plugin }
  }

  saveCredentialsTarget(activityId: string, id: string, expected: McpPlugin): McpIssueTarget {
    const target = this.issueTarget(activityId)
    if (
      target.plugin.id !== id ||
      mcpConnectionBinding(target.plugin) !== mcpConnectionBinding(expected)
    )
      throw new Error('The saved credentials no longer match the original MCP connection.')
    return target
  }

  private async checkIssue(target: McpIssueTarget): Promise<void> {
    const { activity, issue, project, plugin } = target
    const result = await this.host.discoverPlugin({ plugin }, projectDirectory(project))
    if (this.issueTarget(activity.id).issue !== issue)
      throw new Error('The MCP recovery action changed while checking the connection.')
    issue.check = {
      ready: result.status === 'ready',
      ...(result.issue ? { kind: result.issue } : {}),
    }
  }

  async verifySavedCredentials(
    target: McpIssueTarget,
    choice: Pick<PluginChoice, 'outcome' | 'issue'>,
    refresh: () => Promise<void>,
  ): Promise<void> {
    target.issue.check = { ready: false }
    try {
      await refresh()
      await this.checkIssue(target)
      if (target.issue.check?.ready) choice.outcome = 'credentials-saved-verified'
      else choice.issue = target.issue.check?.kind
    } catch (error) {
      throw new Error('Credentials were saved, but the connection could not be verified.', {
        cause: error,
      })
    }
  }

  async checkMcpIssue(activityId: string): Promise<void> {
    const target = this.issueTarget(activityId)
    await this.recordChoice(target.activity, 'check-connection', async (choice) => {
      await this.checkIssue(target)
      choice.outcome = target.issue.check?.ready ? 'connection-verified' : 'connection-not-verified'
      choice.issue = target.issue.check?.kind
    })
  }

  async removeMcpIssueCapability(activityId: string): Promise<void> {
    const { activity, issue, project, member, plugin } = this.issueTarget(activityId)
    if (issue.tool && !issue.tool.id.startsWith(`${pluginProviderId(plugin.id)}/`))
      throw new Error('The original MCP tool identity is no longer available.')
    await this.recordChoice(
      activity,
      issue.tool ? 'disable-tool' : 'remove-service',
      async (choice) => {
        const previous = project.team
        const next = issue.tool
          ? {
              ...member,
              tools: {
                ...member.tools,
                disabled: [...new Set([...(member.tools?.disabled ?? []), issue.tool.id])],
              },
            }
          : assignPlugin(previous, member, plugin.id, false)
        await this.host.saveTeam(
          project,
          teamSchema.parse({
            ...previous,
            members: previous.members.map((entry) => (entry.id === member.id ? next : entry)),
          }),
          true,
        )
        issue.removed = true
        choice.outcome = 'removed'
      },
    )
  }
}
