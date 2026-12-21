import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { gitArguments, gitEnvironment } from '../../src/main/projects/git-safety'
import type { Attachment } from '../../src/shared/attachments'
import type { ImagePreview } from '../../src/shared/image-preview'
import { INPUT_MESSAGE_ID_SEPARATOR } from '../../src/shared/conversation-timeline'
import {
  type Discussion,
  type TeamDefinition,
  type WorkspaceSnapshot,
} from '../../src/shared/contracts'
import { launchDesktop } from './desktop'
import { rendererWindow } from './renderer-window'
import { modelAccountEnvironment } from './model-account-environment'
import { workbenchFixtureMethods, workbenchFixturePrelude } from './workbench-bridge'
import { BRAND } from '../../src/shared/brand'

export const execute = promisify(execFile)

export let directory: string

export let project: string

export let data: string

export let application: ElectronApplication

export let page: Page

export let initialStatus: string

export const rendererErrors: string[] = []

export const attachmentPng =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

export async function chooseComposerAttachment(
  page: Page,
  name: 'Context files' | 'Images' | 'Link',
): Promise<void> {
  await page.getByRole('button', { name: 'Add attachment', exact: true }).click()
  await page
    .getByRole('dialog', { name: 'Add attachments', exact: true })
    .getByRole('button', { name, exact: true })
    .click()
}

export interface AttachmentDialogFixture {
  original: typeof import('electron').dialog.showOpenDialog
  calls: import('electron').OpenDialogOptions[]
}

export async function mockOpenDialog(selections: (string[] | null)[]) {
  await application.evaluate(({ dialog, BrowserWindow }, selections) => {
    const fixture: AttachmentDialogFixture = { original: dialog.showOpenDialog, calls: [] }
    Reflect.set(globalThis, 'cohortAttachmentDialog', fixture)
    dialog.showOpenDialog = async (
      first: import('electron').BrowserWindow | import('electron').OpenDialogOptions,
      second?: import('electron').OpenDialogOptions,
    ) => {
      const options = second ?? (first instanceof BrowserWindow ? undefined : first)
      if (!options) throw new Error('Native picker options are required.')
      fixture.calls.push(options)
      const filePaths = selections.shift()
      if (filePaths === undefined) throw new Error('Unexpected native picker invocation.')
      return { canceled: filePaths === null, filePaths: filePaths ?? [] }
    }
  }, selections)
  return {
    calls: () =>
      application.evaluate(
        () => (Reflect.get(globalThis, 'cohortAttachmentDialog') as AttachmentDialogFixture).calls,
      ),
    restore: () =>
      application.evaluate(({ dialog }) => {
        const fixture = Reflect.get(globalThis, 'cohortAttachmentDialog') as AttachmentDialogFixture
        dialog.showOpenDialog = fixture.original
        Reflect.deleteProperty(globalThis, 'cohortAttachmentDialog')
      }),
  }
}

export function fixtureImage(id: string, name: string) {
  return {
    attachment: {
      id: id.repeat(64),
      name,
      kind: 'image' as const,
      mediaType: 'image/png',
      bytes: Buffer.from(attachmentPng, 'base64').length,
    },
    content: `data:image/png;base64,${attachmentPng}`,
  }
}

export async function transferImage(
  target: Page,
  kind: 'paste' | 'drop',
  name: string,
  mediaType = 'image/png',
): Promise<void> {
  await target.locator(kind === 'paste' ? 'textarea[aria-label="Message"]' : '.composer').evaluate(
    (element, { kind, name, mediaType, data }) => {
      const transfer = new DataTransfer()
      const bytes = Uint8Array.from(atob(data), (character) => character.charCodeAt(0))
      transfer.items.add(new File([bytes], name, { type: mediaType }))
      element.dispatchEvent(
        kind === 'paste'
          ? new ClipboardEvent('paste', {
              clipboardData: transfer,
              bubbles: true,
              cancelable: true,
            })
          : new DragEvent('drop', { dataTransfer: transfer, bubbles: true, cancelable: true }),
      )
    },
    { kind, name, mediaType, data: attachmentPng },
  )
}

export async function git(...args: string[]): Promise<string> {
  const { stdout } = await execute('git', [...(await gitArguments(project)), ...args], {
    cwd: project,
    env: gitEnvironment(),
  })
  return stdout
}

export async function sourceStatus(): Promise<string> {
  return git('status', '--porcelain=v1', '--', '.')
}

export async function launch(initialProject: string | null = project): Promise<void> {
  const home = join(data, 'account-home')
  await mkdir(home, { recursive: true })
  const env = modelAccountEnvironment(home)
  delete env.ELECTRON_RUN_AS_NODE
  delete env.COHORT_PROJECT_DIR
  env.COHORT_SKIP_QUIT_CONFIRMATION ??= '1'
  const packaged = process.env.COHORT_PACKAGED_APP
  const executable = packaged
    ? process.platform === 'win32'
      ? join(packaged, `${BRAND.displayName}.exe`)
      : join(packaged, 'Contents', 'MacOS', BRAND.displayName)
    : undefined
  application = await launchDesktop({
    args: packaged ? [] : [resolve('out/main/index.js')],
    ...(executable ? { executablePath: executable, cwd: packaged } : {}),
    env: {
      ...env,
      COHORT_DATA_DIR: data,
      ...(initialProject !== null ? { COHORT_PROJECT_DIR: initialProject } : {}),
    },
  })
  // A stale or previously packaged app may not honor the quit override.
  await application.evaluate(({ dialog }, quitMessage) => {
    const showMessageBox = dialog.showMessageBox.bind(dialog)
    dialog.showMessageBox = async (
      first: Electron.BaseWindow | Electron.MessageBoxOptions,
      second?: Electron.MessageBoxOptions,
    ) => {
      const parent = 'message' in first ? undefined : first
      const options = 'message' in first ? first : second
      if (!options) throw new TypeError('Native message box options are required.')
      const stop = options.buttons?.indexOf('Stop and quit') ?? -1
      if (options.type === 'warning' && options.message === quitMessage && stop >= 0)
        return { response: stop, checkboxChecked: false }
      return parent ? showMessageBox(parent, options) : showMessageBox(options)
    }
  }, `Stop active work and quit ${BRAND.displayName}?`)
  page = await application.firstWindow()
  page.on('pageerror', (error) => rendererErrors.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') rendererErrors.push(message.text())
  })
  await page.waitForLoadState('domcontentloaded')
  await expect(
    page
      .locator('.sidebar')
      .getByRole('button', { name: /^(New discussion|New chat)$/, exact: true }),
  ).toBeVisible()
}

export async function renameTopic(title: string): Promise<void> {
  await page.locator('.discussion-row[aria-current="page"]').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Rename discussion', exact: true }).click()
  await page.getByRole('textbox', { name: 'Topic title' }).fill(title)
  await page.getByRole('dialog').getByRole('button', { name: 'Save', exact: true }).click()
  await expect(
    page
      .getByRole('navigation', { name: 'Project discussions' })
      .getByRole('button', { name: title, exact: true }),
  ).toHaveAttribute('aria-current', 'page')
}

export async function selectTopic(title: string): Promise<void> {
  await page
    .getByRole('navigation', { name: 'Project discussions' })
    .getByRole('button', { name: title, exact: true })
    .click()
}

export async function newTopic(
  title?: string,
  source: 'sidebar' | 'shortcut' | 'empty' = 'sidebar',
): Promise<void> {
  if (source === 'shortcut')
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+n' : 'Control+n')
  else if (source === 'empty')
    await page
      .locator('.project-startup')
      .getByRole('button', { name: /^(Start here|Start in local folder)/ })
      .click()
  else
    await page
      .locator('.sidebar')
      .getByRole('button', { name: 'New discussion', exact: true })
      .click()
  await expect(page.locator('.discussion-row[aria-current="page"]')).toHaveText('tab')
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Topic title' })).toHaveCount(0)
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeFocused()
  const state = await page.evaluate(() => window.cohort.bootstrap())
  expect(state.discussions.find((item) => item.title === 'tab')).toMatchObject({
    titleSource: 'pending',
    messages: [],
    status: 'idle',
  })
  if (!title) return
  await renameTopic(title)
  expect(
    (await page.evaluate(() => window.cohort.bootstrap())).discussions.find(
      (item) => item.title === title,
    )!.titleSource,
  ).toBe('user')
}

export function executionTeam(team: TeamDefinition): TeamDefinition {
  const members = team.members.filter(
    (member) =>
      !['implementer', 'reviewer'].includes(member.id) &&
      !['implementer', 'reviewer'].includes(member.role),
  )
  return {
    ...team,
    members: [
      ...members,
      {
        id: 'implementer',
        name: 'Implementer',
        role: 'implementer',
        model: null,
        plugins: [],
        prompt:
          'Implement the focused assignment in the selected workspace. Respect denied ' +
          'permissions. Use supplied managed file tools and run_project_check for requested checks. Never ' +
          'commit or push unless explicitly requested.',
      },
      {
        id: 'reviewer',
        name: 'Reviewer',
        role: 'reviewer',
        model: null,
        plugins: [],
        prompt:
          'Independently inspect the selected workspace using project_diff and actual checks. Do not ' +
          'edit files or run shell commands. Respect denied permissions. Report blockers and ' +
          'return concrete evidence and any remaining blockers to the Coordinator.',
      },
    ],
  }
}

export function fixtureDiscussion(projectId: string, memberId: string): Discussion {
  return {
    id: 'fixture-discussion',
    projectId,
    memberId,
    title: 'Fixture topic',
    titleSource: 'user',
    createdAt: 0,
    updatedAt: 0,
    archived: false,
    contextFiles: [],
    messages: [],
    status: 'idle',
    error: null,
  }
}

export function interactionState(base: WorkspaceSnapshot): WorkspaceSnapshot {
  const state = structuredClone(base)
  const source = state.projects.find((item) => item.id === state.activeProjectId)!
  const coordinator = {
    ...source.team.members.find((member) => member.role === 'coordinator')!,
    name: 'Coordinator',
    model: null,
    reasoningEffort: null,
    plugins: [],
  }
  source.team = executionTeam({
    ...source.team,
    members: [coordinator],
    plugins: [],
    defaults: { ...source.team.defaults, model: null, plugins: [] },
  })
  source.changes = [{ path: 'feature.ts', status: 'M', previousPath: null }]
  const other = { ...structuredClone(source), id: 'interaction-other', name: 'Other UX project' }
  other.path += '-other'
  if (other.workspace) {
    other.workspace.id = 'interaction-other-source'
    other.workspace.path += '-other'
  }
  const topic = { ...fixtureDiscussion(source.id, coordinator.id), title: 'Current UX topic' }
  const taskTopic = { ...topic, id: 'interaction-task-topic', title: 'Running UX topic' }
  const otherTopic = {
    ...fixtureDiscussion(other.id, coordinator.id),
    id: 'interaction-other-topic',
    title: 'Other UX topic',
    messages: [
      {
        id: 'interaction-reviewer-message',
        role: 'assistant' as const,
        memberId: 'reviewer',
        recipientId: 'reviewer',
        content: 'Reviewer origin conversation',
        createdAt: 1,
        status: 'complete' as const,
      },
    ],
  }
  state.projects = [source, other]
  state.discussions = [topic, taskTopic, otherTopic]
  state.executions = []
  state.checks = []
  state.agentRuns = []
  state.approvals = []
  state.connection = { status: 'ready', authenticated: true, error: null, models: [] }
  state.modelConnections = undefined
  state.recentWorkspaces = undefined
  return state
}

export async function fixtureWindow(
  state: WorkspaceSnapshot,
  connectionFailures: string[] = [],
  pendingBootstrap?: WorkspaceSnapshot,
  options: {
    diff?: string
    retainSnapshot?: boolean
    attachments?: { attachment: Attachment; content: string }[]
    imagePreviews?: Record<string, ImagePreview>
    fileContents?: Record<string, string>
    unavailableRecents?: string[]
    personalCreationError?: string
  } = {},
): Promise<Page> {
  state.recentWorkspaces ??= state.projects.map((project, index) => ({
    id: `recent-${project.id}`,
    projectId: project.id,
    path: project.workspace?.path ?? project.path,
    name: project.name,
    branch: project.branch,
    worktree: false,
    lastOpenedAt: Date.now() - index,
  }))
  const preload = join(directory, `renderer-fixture-${Date.now()}.cjs`)
  await writeFile(
    preload,
    `
    const { contextBridge } = require('electron');
    ${workbenchFixturePrelude}
    let snapshot = ${JSON.stringify(state)};
    const retainSnapshot = ${JSON.stringify(options.retainSnapshot ?? false)};
    if (retainSnapshot) {
      const saved = sessionStorage.getItem('renderer-fixture-snapshot');
      if (saved) snapshot = JSON.parse(saved);
    }
    const pendingBootstrap = ${JSON.stringify(pendingBootstrap ?? null)};
    const bootstrapWaiters = [];
    let listeners = [];
    const connectionFailures = ${JSON.stringify(connectionFailures)};
    let saveBlocked = false;
    const saveWaiters = [];
    let fileReadsBlocked = false;
    const fileReadWaiters = [];
    const commands = [];
    const reads = [];
    readSourceDiff = async (projectId, path) => {
      reads.push({ kind: 'diff', projectId, path, runId: null });
      return ${JSON.stringify(options.diff ?? '+Synthetic fixture diff\n-Synthetic removed line')};
    };
    const copies = [];
    let copyFailure = null;
    const attachmentEntries = new Map(
      JSON.parse(sessionStorage.getItem('renderer-fixture-attachments') ?? ${JSON.stringify(JSON.stringify(options.attachments ?? []))})
        .map((entry) => [entry.attachment.id, entry])
    );
    const imagePreviews = ${JSON.stringify(options.imagePreviews ?? {})};
    let nextAttachmentId = 1;
    let selection = { paths: [], attachments: [] };
    const fileChoices = [];
    let chooseBlocked = false;
    const chooseWaiters = [];
    const rememberAttachments = () => sessionStorage.setItem(
      'renderer-fixture-attachments', JSON.stringify([...attachmentEntries.values()])
    );
    let sendBlocked = false;
    let sendError = null;
    let personalCreationError = ${JSON.stringify(options.personalCreationError ?? null)};
    const sendWaiters = [];
    let sendReplyBlocked = false;
    const sendReplyWaiters = [];
    const publish = () => {
      if (retainSnapshot) sessionStorage.setItem('renderer-fixture-snapshot', JSON.stringify(snapshot));
      for (const listener of listeners) listener(snapshot); return snapshot;
    };
    const fileContents = ${JSON.stringify(options.fileContents ?? {})};
    const readSourceFile = async (projectId, path) => {
      reads.push({ kind: 'file', projectId, path, runId: null });
      if (fileReadsBlocked) await new Promise((resolve, reject) => fileReadWaiters.push({path, resolve, reject}));
      return {
        path,
        content: Object.hasOwn(fileContents, path) ? fileContents[path]
          : 'Synthetic source file content\\nexport const longLine = "' + 'value'.repeat(80) + '";',
        language: 'typescript',
      };
    };
    contextBridge.exposeInMainWorld('cohort', {
      ${workbenchFixtureMethods}
      bootstrap: async () => pendingBootstrap
        ? new Promise((resolve) => bootstrapWaiters.push(resolve))
        : snapshot,
      listProviderModels: async () => snapshot,
      releaseBootstrap: () => {
        for (const resolve of bootstrapWaiters.splice(0)) resolve(pendingBootstrap);
      },
      subscribe: (listener) => { listeners.push(listener);
        if (pendingBootstrap) listener(snapshot);
        return () => {
        listeners = listeners.filter((item) => item !== listener);
      }; },
      commands: () => commands,
      reads: () => reads,
      pendingFileReads: () => fileReadWaiters.map((item) => item.path),
      copies: () => copies,
      fileChoices: () => fileChoices,
      setFileSelection: (value) => { selection = value; },
      setChooseBlocked: (blocked) => {
        chooseBlocked = blocked;
        if (!blocked) for (const resolve of chooseWaiters.splice(0)) resolve();
      },
      chooseFiles: async (projectId, kind) => {
        fileChoices.push({ projectId, kind });
        const result = JSON.parse(JSON.stringify(selection));
        if (chooseBlocked) await new Promise((resolve) => chooseWaiters.push(resolve));
        return result;
      },
      importImages: async (projectId, uploads) => uploads.map(({ name, data }) => {
        let id;
        do { id = (nextAttachmentId++).toString(16).padStart(64, '0'); } while (attachmentEntries.has(id));
        const attachment = { id, name, kind: 'image', mediaType: 'image/png', bytes: atob(data).length };
        attachmentEntries.set(id, { attachment, content: 'data:image/png;base64,' + data });
        rememberAttachments();
        return attachment;
      }),
      readAttachment: async (projectId, id) => {
        const entry = attachmentEntries.get(id);
        if (!entry) throw new Error('Fixture attachment is unavailable.');
        return entry;
      },
      readImagePreview: async (scope, reference, includeOriginal) => {
        commands.push({ type: 'read-image', reference, includeOriginal });
        const key = reference.path;
        if (!Object.hasOwn(imagePreviews, key)) throw new Error('Fixture image preview is unavailable.');
        const { original, ...thumbnail } = imagePreviews[key];
        return includeOriginal ? { ...thumbnail, original } : thumbnail;
      },
      setSendError: (value) => { sendError = value; },
      setPersonalCreationError: (value) => { personalCreationError = value; },
      setAppearanceError: (value) => { globalThis.appearanceError = value; },
      setSendBlocked: (value) => {
        sendBlocked = value;
        if (!value) for (const resolve of sendWaiters.splice(0)) resolve();
      },
      setSendReplyBlocked: (value) => {
        sendReplyBlocked = value;
        if (!value) for (const resolve of sendReplyWaiters.splice(0)) resolve();
      },
      copy: async (content) => {
        if (copyFailure) throw new Error(copyFailure);
        copies.push(content);
      },
      setCopyFailure: (message) => { copyFailure = message; },
      openExternal: async (url) => { commands.push({ type: 'open-url', url }); },
      setFileReadsBlocked: (blocked) => { fileReadsBlocked = blocked; },
      releaseFileRead: (path, failure) => {
        const index = fileReadWaiters.findIndex((item) => item.path === path);
        if (index === -1) throw new Error('Pending file request was not found.');
        const [pending] = fileReadWaiters.splice(index, 1);
        if (failure) pending.reject(new Error(failure)); else pending.resolve();
      },
      setSnapshot: (next) => {
        snapshot = next;
        snapshot.modelConnections = snapshot.modelConnections?.map((entry) => entry.provider === 'copilot'
          ? { ...entry, ...snapshot.connection } : entry);
        publish();
      },
      setSaveBlocked: (blocked) => {
        saveBlocked = blocked;
        if (!blocked) for (const resolve of saveWaiters.splice(0)) resolve();
      },
      connect: async () => {
        snapshot.connection = { ...snapshot.connection, status: 'connecting', error: null };
        publish();
        const failure = connectionFailures.shift();
        if (failure) throw new Error(failure);
        snapshot.connection = { ...snapshot.connection, status: 'ready', authenticated: true, error: null };
        snapshot.modelConnections = snapshot.modelConnections?.map((entry) => entry.provider === 'copilot'
          ? { ...entry, ...snapshot.connection } : entry);
        return publish();
      },
      command: async (command) => {
        commands.push(command);
        if (command.type === 'save-team') {
          if (saveBlocked) await new Promise((resolve) => saveWaiters.push(resolve));
          const project = command.projectId === 'personal' ? snapshot.personal : snapshot.projects.find((item) => item.id === command.projectId);
          if (command.team.plugins.some((plugin) => plugin.enabled) && !command.acknowledgePluginRisk)
            throw new Error('Plugin-risk approval is required.');
          if (snapshot.agentRuns.some((run) => run.projectId === project.id &&
            JSON.stringify(command.team.members.find((member) => member.id === run.memberId)) !==
              JSON.stringify(project.team.members.find((member) => member.id === run.memberId))))
            throw new Error('Agent is busy; configuration cannot be changed.');
          project.team = command.team;
        } else if (command.type === 'send') {
          if (sendBlocked) await new Promise((resolve) => sendWaiters.push(resolve));
          if (sendError) throw new Error(sendError);
          const discussion = snapshot.discussions.find((item) => item.id === command.discussionId);
          const project = discussion.projectId === 'personal'
            ? snapshot.personal
            : snapshot.projects.find((item) => item.id === discussion.projectId);
          const skill = command.skillId
            ? project?.team?.plugins?.find((plugin) => plugin.id === command.skillId && plugin.type === 'skill')
            : undefined;
          if (discussion.projectId === 'personal' && discussion.titleSource === 'pending') {
            discussion.title = command.content.trim().replace(/\\s+/g, ' ').slice(0, 120) || (skill ? '/' + skill.name : 'Image conversation');
            discussion.titleSource = 'user';
          }
          discussion.messages.push({
            id: 'context:fixture${INPUT_MESSAGE_ID_SEPARATOR}' + (command.submissionId ?? commands.length),
            role: 'user', memberId: null,
            recipientId: command.memberId, inputSource: 'user', content: command.content,
            ...(skill ? { skillInvocation: { id: skill.id, name: skill.name } } : {}),
            queued: snapshot.agentRuns.some((run) => run.discussionId === command.discussionId && run.memberId === command.memberId && run.owner === 'user'),
            attachments: (command.attachmentIds ?? []).map((id) => {
              const entry = attachmentEntries.get(id);
              if (!entry) throw new Error('Fixture attachment is unavailable.');
              return entry.attachment;
            }),
            createdAt: Date.now(), status: 'complete',
          });
          if (sendReplyBlocked) {
            publish();
            await new Promise((resolve) => sendReplyWaiters.push(resolve));
          }
        } else if (command.type === 'compact-discussion') {
          const discussion = snapshot.discussions.find((item) => item.id === command.discussionId);
          const focus = command.focus ? ' Focus: ' + command.focus + '.' : '';
          discussion.messages.push({
            id: 'context:fixture:compact-' + commands.length,
            role: 'assistant',
            memberId: command.memberId ?? discussion.memberId,
            recipientId: command.memberId ?? discussion.memberId,
            kind: 'compaction',
            content: 'Compacted earlier turns into a concise checkpoint.' + focus + '\\n\\n- Goal: verify slash command workflows\\n- Next: continue with focused edits',
            createdAt: Date.now(),
            status: 'complete',
          });
        } else if (command.type === 'set-tool-mode') {
          const discussion = snapshot.discussions.find((item) => item.id === command.discussionId);
          snapshot.toolPolicies ??= [];
          const existing = snapshot.toolPolicies.find(
            (policy) => policy.projectId === discussion.projectId && policy.discussionId === discussion.id,
          );
          if (existing) existing.mode = command.mode;
          else snapshot.toolPolicies.push({
            projectId: discussion.projectId,
            discussionId: discussion.id,
            mode: command.mode,
            grants: [],
          });
        } else if (command.type === 'create-discussion' && command.projectId !== 'personal') {
          const project = snapshot.projects.find((item) => item.id === command.projectId);
          snapshot.discussions.push({
            id: 'project-discussion-' + crypto.randomUUID(),
            projectId: command.projectId,
            memberId: project?.team?.members?.[0]?.id ?? 'coordinator',
            title: command.title || 'New discussion',
            titleSource: command.title ? 'user' : 'pending',
            createdAt: Date.now(),
            updatedAt: Date.now(),
            archived: false,
            contextFiles: [],
            messages: [],
            status: 'idle',
            error: null,
          });
        } else if (command.type === 'select-project') {
          snapshot.activeProjectId = command.projectId;
        } else if (command.type === 'select-personal') {
          snapshot.activeProjectId = null;
        } else if (command.type === 'start-instant' ||
          (command.type === 'create-discussion' && command.projectId === 'personal')) {
          if (personalCreationError) throw new Error(personalCreationError);
          if (command.type === 'start-instant') {
            snapshot.discussions = snapshot.discussions.filter((item) =>
              item.projectId !== 'personal' || item.archived || item.messages.length ||
              item.status !== 'idle' ||
              [...snapshot.activities, ...snapshot.executions, ...snapshot.checks].some(
                (record) => record.discussionId === item.id));
            snapshot.activeProjectId = null;
          }
          if (command.type === 'start-instant' ||
            !snapshot.discussions.some((item) => item.projectId === 'personal' && !item.archived && !item.messages.length))
            snapshot.discussions.push({
              id: 'personal-draft-' + crypto.randomUUID(), projectId: 'personal', memberId: 'coordinator',
              title: 'New chat', titleSource: 'pending', createdAt: Date.now(), updatedAt: Date.now(),
              archived: false, contextFiles: [], messages: [], status: 'idle', error: null,
            });
        } else if (command.type === 'open-recent-workspace') {
          const entry = snapshot.recentWorkspaces?.find((item) => item.id === command.id);
          if (!entry || ${JSON.stringify(options.unavailableRecents ?? [])}.includes(command.id))
            throw new Error('This workspace is unavailable. Remove it from Recent or open another folder.');
          snapshot.activeProjectId = entry.projectId;
          const project = snapshot.projects.find((item) => item.id === entry.projectId);
          if (project?.workspace) project.workspace.path = entry.path;
          if (project) project.branch = entry.branch;
          entry.lastOpenedAt = Date.now();
          snapshot.recentWorkspaces = [entry, ...snapshot.recentWorkspaces.filter((item) => item.id !== entry.id)];
        } else if (command.type === 'remove-recent-workspace') {
          snapshot.recentWorkspaces = snapshot.recentWorkspaces.filter((item) => item.id !== command.id);
        } else if (command.type === 'set-context') {
          const discussion = snapshot.discussions.find((item) => item.id === command.discussionId);
          discussion.contextFiles = command.paths;
          discussion.contextAttachments = (command.attachmentIds ?? []).map((id) => {
            const entry = attachmentEntries.get(id);
            if (!entry) throw new Error('Fixture attachment is unavailable.');
            return entry.attachment;
          });
        } else if (command.type === 'respond') {
          snapshot.approvals = snapshot.approvals.filter((item) => item.id !== command.approvalId);
        } else if (command.type === 'refresh') {
          if (gitRefreshFailure) throw new Error(gitRefreshFailure);
        } else if (
          command.type === 'save-appearance' ||
          command.type === 'save-transparency' ||
          command.type === 'save-surface-transparency'
        ) {
          if (saveBlocked) await new Promise((resolve) => saveWaiters.push(resolve));
          if (globalThis.appearanceError) throw new Error(globalThis.appearanceError);
          snapshot.settings ??= { global: { version: 1, appearance: 'system', reduceTransparency: false, surfaceTransparency: 25, providers: [] }, globalPath: 'Fixture settings.yaml', globalError: null };
          if (command.type === 'save-appearance') snapshot.settings.global.appearance = command.appearance;
          else if (command.type === 'save-transparency') snapshot.settings.global.reduceTransparency = command.reduceTransparency;
          else snapshot.settings.global.surfaceTransparency = command.surfaceTransparency;
        }
        return publish();
      },
    });
  `,
  )
  return rendererWindow(application, preload)
}

export async function waitForMinimumViewport(
  target: Page,
  maximum = { width: 900, height: 620 },
): Promise<void> {
  await expect
    .poll(() =>
      target.evaluate(
        ({ width, height }) => ({
          width: innerWidth,
          height: innerHeight,
          atMinimum: innerWidth <= width && innerHeight <= height,
        }),
        maximum,
      ),
    )
    .toMatchObject({ atMinimum: true })
}

export function readingHistory(memberId: string): Discussion['messages'] {
  return Array.from({ length: 30 }, (_, index) => ({
    id: `reading-history-${index}`,
    role: 'assistant' as const,
    memberId,
    kind: index === 0 ? ('reasoning' as const) : ('text' as const),
    content: `Historical answer ${index}. ${'Previously observed context. '.repeat(14)}`,
    createdAt: Date.now() - 60_000 + index,
    status: 'complete' as const,
  }))
}

export function setupWorkspaceSuite(): void {
  test.describe.configure({ mode: 'serial' })
  test.beforeAll(async () => {
    await mkdir(resolve('test-results'), { recursive: true })
    directory = await mkdtemp(join(resolve('test-results'), 'cohort-desktop-'))
    project = join(directory, 'fixture-project')
    data = join(directory, 'app-data')
    await mkdir(project)
    await mkdir(data)
    await writeFile(
      join(project, 'feature.ts'),
      'export function status(): string { return "open" }\n',
    )
    await writeFile(
      join(project, 'consumer.ts'),
      'import { status } from "./feature"\nexport const current = status()\n',
    )
    await writeFile(
      join(project, 'validate-status.cjs'),
      'const assert = require("node:assert/strict");\n' +
        'const fs = require("node:fs");\n' +
        'assert.match(fs.readFileSync("feature.ts", "utf8"), /return "done"/);\n' +
        'console.log("actual-status-check-passed");\n',
    )
    await writeFile(
      join(project, 'package.json'),
      JSON.stringify({
        name: 'cohort-desktop-fixture',
        scripts: {
          check: 'node -e "console.log(\'fixture check\')"',
          verify: 'node validate-status.cjs',
        },
      }),
    )
    await git('init', '--quiet')
    await git('add', '.')
    await git(
      '-c',
      'user.name=Cohort Test',
      '-c',
      'user.email=cohort-test@example.invalid',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '--quiet',
      '-m',
      'Fixture',
    )
    await writeFile(join(project, 'notes.txt'), 'Existing untracked work\n')
    initialStatus = await sourceStatus()
    await launch()
  })
  test.afterAll(async () => {
    try {
      const child = application?.process()
      if (child?.exitCode === null && child.signalCode === null) {
        await application.close()
        expect(child.exitCode).toBe(0)
      }
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true })
    }
  })
}
