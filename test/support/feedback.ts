import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ElectronApplication, Page } from '@playwright/test'
import type { Approval, Discussion, WorkspaceSnapshot } from '../../src/shared/contracts'
import { initialModelConnections } from '../../src/shared/model-connections'
import { memberFixture, snapshotFixture } from './renderer'
import { rendererWindow } from './renderer-window'
import { workbenchFixtureMethods, workbenchFixturePrelude } from './workbench-bridge'

export function feedbackApproval(id: string, overrides: Partial<Approval> = {}): Approval {
  return {
    id,
    projectId: 'project',
    discussionId: 'discussion',
    runId: null,
    memberId: 'coordinator',
    kind: 'permission',
    title: `Permission ${id}`,
    detail: 'Run the requested command with explicit permission.',
    choices: [],
    allowFreeform: false,
    ...overrides,
  }
}

export function feedbackState(): WorkspaceSnapshot {
  const state = snapshotFixture()
  state.projects[0]!.team.members.push({
    ...memberFixture('reviewer'),
    name: 'Reviewer',
  })
  const discussion: Discussion = {
    id: 'discussion',
    projectId: 'project',
    memberId: 'coordinator',
    title: 'Current topic',
    titleSource: 'user',
    createdAt: 1,
    updatedAt: 1,
    archived: false,
    contextFiles: [],
    messages: [],
    status: 'idle',
    error: null,
  }
  state.discussions = [
    discussion,
    { ...discussion, id: 'other-discussion', title: 'Other topic', messages: [] },
  ]
  state.connection = { status: 'ready', authenticated: true, error: null, models: [] }
  return state
}

export async function feedbackWindow(
  application: ElectronApplication,
  directory: string,
  state: WorkspaceSnapshot,
): Promise<Page> {
  const preload = join(directory, `feedback-${randomUUID()}.cjs`)
  await writeFile(
    preload,
    `
    const { contextBridge } = require('electron');
    ${workbenchFixturePrelude}
    let snapshot = JSON.parse(sessionStorage.getItem('feedback-snapshot') ?? ${JSON.stringify(JSON.stringify(state))});
    const nativeAccounts = ${JSON.stringify(initialModelConnections())};
    const isNativeAccount = (provider) => nativeAccounts.some((entry) => entry.provider === provider);
    let listeners = [];
    const commands = [];
    let responseError = null;
    let saveError = null;
    let responseBlocked = false;
    let saveBlocked = false;
    let accountCheckBlocked = false;
    let accountCheckError = null;
    let accountLogoutBlocked = false;
    let accountLogoutError = null;
    let updateCheckBlocked = false;
    let updateCheckError = null;
    let updateCheckResult = null;
    const waiters = [];
    const saveWaiters = [];
    const accountWaiters = [];
    const logoutWaiters = [];
    const updateWaiters = [];
    const modelRequests = [];
    const modelCatalogues = new Map();
    const modelWaiters = [];
    let modelCatalogueBlocked = false;
    let modelCatalogueError = null;
    const publish = () => {
      sessionStorage.setItem('feedback-snapshot', JSON.stringify(snapshot));
      for (const listener of listeners) listener(snapshot);
      return snapshot;
    };
    const readSourceFile = async (projectId, path) => ({
      path, content: 'export const fixture = true\\n', language: 'typescript',
    });
    contextBridge.exposeInMainWorld('cohort', {
      ${workbenchFixtureMethods}
      bootstrap: async () => snapshot,
      checkForUpdates: async () => {
        commands.push({ type: 'check-for-updates' });
        const base = snapshot.update ?? {
          status: 'idle',
          currentVersion: snapshot.appInfo?.version ?? '0.0.1',
          checkedAt: null,
          latest: null,
          error: null,
        };
        if (updateCheckBlocked) {
          snapshot.update = { ...base, status: 'checking', error: null };
          publish();
          await new Promise((resolve) => updateWaiters.push(resolve));
        }
        if (updateCheckError) {
          snapshot.update = { ...base, status: 'error', error: updateCheckError };
          return publish();
        }
        if (updateCheckResult) {
          snapshot.update = { ...base, ...updateCheckResult };
          return publish();
        }
        snapshot.update = { ...base, status: 'up-to-date', checkedAt: Date.now(), error: null };
        return publish();
      },
      setUpdateCheckResult: (result) => { updateCheckResult = result; },
      setUpdateCheckError: (error) => { updateCheckError = error; },
      setUpdateCheckBlocked: (blocked) => {
        updateCheckBlocked = blocked;
        if (!blocked) for (const resolve of updateWaiters.splice(0)) resolve();
      },
      checkModelConnections: async () => {
        if (accountCheckBlocked) await new Promise((resolve) => accountWaiters.push(resolve));
        if (accountCheckError) throw new Error(accountCheckError);
        return publish();
      },
      saveProvider: async ({ id = crypto.randomUUID(), name, provider, environment }) => {
        if (saveBlocked) await new Promise((resolve) => saveWaiters.push(resolve));
        if (saveError) throw new Error(saveError);
        const previous = snapshot.providers?.find((profile) => profile.id === id);
        const names = new Set(previous?.environmentNames ?? []);
        for (const item of environment) {
          if (item.value === null) names.delete(item.name);
          else names.add(item.name);
        }
        const metadata = { id, name, provider };
        const profile = { ...metadata, environmentNames: [...names] };
        snapshot.providers = [...(snapshot.providers ?? []).filter((entry) => entry.id !== id), profile];
        snapshot.settings.global.providers = [
          ...snapshot.settings.global.providers.filter((entry) => entry.id !== id),
          metadata,
        ];
        return { profile, snapshot: publish() };
      },
      listProviderModels: async (reference) => {
        modelRequests.push(reference);
        const profile = reference.type === 'profile'
          ? snapshot.providers?.find((entry) => entry.id === reference.id) : null;
        const definition = profile?.provider ?? reference;
        if (definition.type === 'profile') throw new Error('Missing fixture Provider.');
        const native = isNativeAccount(definition.type);
        const entries = snapshot.modelConnections ?? nativeAccounts.map((entry) =>
          entry.provider === 'copilot' ? { ...entry, ...snapshot.connection } : entry);
        const previous = entries.find((entry) => native ? entry.id === definition.type
          : profile ? entry.profileId === profile.id
          : !entry.profileId && JSON.stringify(entry.definition) === JSON.stringify(definition));
        const base = previous ?? {
          id: profile ? 'profile:' + profile.id : 'fixture-endpoint-' + modelRequests.length,
          name: profile?.name ?? definition.type, provider: definition.type, definition,
          ...(profile ? { profileId: profile.id } : {}),
          status: native ? 'disconnected' : 'ready', authenticated: !native, models: [], error: null,
          ...(definition.type === 'copilot' ? snapshot.connection : {}),
          signingIn: false, login: null,
        };
        const update = (value) => {
          const updated = { ...base, ...value };
          snapshot.modelConnections = [...(snapshot.modelConnections ?? entries).filter((entry) => entry.id !== base.id), updated];
          if (definition.type === 'copilot') snapshot.connection = {
            status: updated.status, authenticated: updated.authenticated,
            error: updated.error, models: updated.models, modelsError: updated.modelsError,
          };
          return publish();
        };
        if (modelCatalogueBlocked) {
          update({ status: 'connecting', authenticated: false });
          await new Promise((resolve) => modelWaiters.push(resolve));
        }
        const models = native && !base.authenticated ? [] : modelCatalogues.get(JSON.stringify(reference)) ?? (native
          ? base.models
          : previous?.models.length ? previous.models
          : [{ id: 'vendor-model', name: 'Vendor model' }]);
        return update({
          status: native ? base.status : modelCatalogueError ? 'error' : 'ready',
          authenticated: native ? base.authenticated : !modelCatalogueError,
          models: modelCatalogueError ? [] : models,
          modelsError: modelCatalogueError,
          error: modelCatalogueError && !native ? modelCatalogueError : null,
        });
      },
      modelRequests: () => modelRequests,
      setModelCatalogue: (provider, models) => modelCatalogues.set(JSON.stringify(provider), models),
      setModelCatalogueError: (value) => { modelCatalogueError = value; },
      setModelCatalogueBlocked: (value) => {
        modelCatalogueBlocked = value;
        if (!value) for (const resolve of modelWaiters.splice(0)) resolve();
      },
      startModelLogin: async (provider) => {
        commands.push({ type: 'model-login', provider });
        const entries = snapshot.modelConnections ?? nativeAccounts;
        snapshot.modelConnections = entries.map((entry) => entry.provider === provider
          ? { ...entry, status: 'connecting', signingIn: true, login: null } : entry);
        return publish();
      },
      cancelModelLogin: async (provider) => {
        commands.push({ type: 'model-login-cancel', provider });
        snapshot.modelConnections = snapshot.modelConnections.map((entry) => entry.provider === provider
          ? { ...entry, status: 'disconnected', authenticated: false, signingIn: false, login: null } : entry);
        return publish();
      },
      signOutModel: async (provider) => {
        commands.push({ type: 'model-logout', provider });
        if (accountLogoutBlocked) await new Promise((resolve) => logoutWaiters.push(resolve));
        if (accountLogoutError) throw new Error(accountLogoutError);
        snapshot.modelConnections = snapshot.modelConnections.map((entry) => entry.provider === provider
          ? { ...entry, status: 'disconnected', authenticated: false, error: null, models: [], signingIn: false, login: null } : entry);
        if (provider === 'copilot')
          snapshot.connection = { status: 'disconnected', authenticated: false, error: null, models: [] };
        return publish();
      },
      subscribe: (listener) => {
        listeners.push(listener);
        return () => { listeners = listeners.filter((item) => item !== listener); };
      },
      setSnapshot: (next) => { snapshot = next; return publish(); },
      commands: () => commands,
      setResponseError: (error) => { responseError = error; },
      setSaveError: (error) => { saveError = error; },
      setAccountCheckError: (error) => { accountCheckError = error; },
      setAccountCheckBlocked: (blocked) => {
        accountCheckBlocked = blocked;
        if (!blocked) for (const resolve of accountWaiters.splice(0)) resolve();
      },
      setAccountLogoutError: (error) => { accountLogoutError = error; },
      setAccountLogoutBlocked: (blocked) => {
        accountLogoutBlocked = blocked;
        if (!blocked) for (const resolve of logoutWaiters.splice(0)) resolve();
      },
      copy: async (text) => { commands.push({ type: 'copy', text }); },
      openExternal: async (url) => { commands.push({ type: 'open-url', url }); },
      setResponseBlocked: (blocked) => {
        responseBlocked = blocked;
        if (!blocked) for (const resolve of waiters.splice(0)) resolve();
      },
      setSaveBlocked: (blocked) => {
        saveBlocked = blocked;
        if (!blocked) for (const resolve of saveWaiters.splice(0)) resolve();
      },
      command: async (command) => {
        commands.push(command);
        if (command.type === 'respond') {
          if (responseBlocked) await new Promise((resolve) => waiters.push(resolve));
          if (responseError) throw new Error(responseError);
          if (!snapshot.approvals.some((approval) => approval.id === command.approvalId))
            throw new Error('This approval is no longer pending.');
          snapshot.approvals = snapshot.approvals.filter((approval) => approval.id !== command.approvalId);
        } else if (command.type === 'send') {
          const discussion = snapshot.discussions.find(item => item.id === command.discussionId);
          if (!discussion) throw new Error('Unknown fixture discussion.');
          discussion.messages.push({ id: command.submissionId, role:'user', memberId:null, recipientId:command.memberId, content: command.content, status:'complete', createdAt:Date.now() });
        } else if (command.type === 'create-agent') {
          if (saveBlocked) await new Promise((resolve) => saveWaiters.push(resolve));
          if (saveError) throw new Error(saveError);
          const project = snapshot.projects.find((item) => item.id === command.projectId);
          if (!project) throw new Error('Unknown fixture project.');
          if (project.team.members.some((item) => item.id === command.agent.id))
            throw new Error('Agent already exists.');
          for (const id of command.agent.plugins) {
            if (project.team.plugins.some((plugin) => plugin.id === id)) continue;
            const entry = snapshot.settings.global.plugins.find((item) => item.plugin.id === id);
            if (!entry) throw new Error('Unknown fixture capability.');
            project.team.plugins.push(entry.plugin);
          }
          project.team.members.push(command.agent);
        } else if (['use-library-plugin', 'use-library-plugins', 'use-agent-plugins'].includes(command.type)) {
          if (saveBlocked) await new Promise((resolve) => saveWaiters.push(resolve));
          if (saveError) throw new Error(saveError);
          const project = snapshot.projects.find((item) => item.id === command.target.projectId);
          const member = project?.team.members.find((item) => item.id === command.target.memberId);
          if (!member) throw new Error('Unknown fixture capability target.');
          const ids = command.type === 'use-library-plugin' ? [command.id] : command.ids;
          const selected = ids.map((id) => {
            const plugin = snapshot.settings.global.plugins.find((item) => item.plugin.id === id)?.plugin
              ?? (command.type === 'use-agent-plugins' ? project.team.plugins.find((item) => item.id === id) : undefined);
            if (!plugin?.enabled) throw new Error('Unknown or disabled fixture capability.');
            return plugin;
          });
          for (const plugin of selected) {
            if (!project.team.plugins.some((item) => item.id === plugin.id))
              project.team.plugins.push(plugin);
            if ((member.settingsMode === 'explicit' || !project.team.defaults.plugins.includes(plugin.id))
              && !member.plugins.includes(plugin.id)) member.plugins.push(plugin.id);
          }
          member.excludedPlugins = (member.excludedPlugins ?? []).filter((id) => !ids.includes(id));
        } else if (command.type === 'save-team') {
          if (saveBlocked) await new Promise((resolve) => saveWaiters.push(resolve));
          if (saveError) throw new Error(saveError);
          const project = snapshot.projects.find((item) => item.id === command.projectId);
          if (!project) throw new Error('Unknown fixture project.');
          project.team = command.team;
        } else if (command.type === 'select-project') {
          snapshot.activeProjectId = command.projectId;
        } else if (
          command.type === 'save-appearance' ||
          command.type === 'save-transparency' ||
          command.type === 'save-surface-transparency' ||
          command.type === 'save-update-check'
        ) {
          if (saveBlocked) await new Promise((resolve) => saveWaiters.push(resolve));
          if (saveError) throw new Error(saveError);
          if (command.type === 'save-appearance') snapshot.settings.global.appearance = command.appearance;
          else if (command.type === 'save-transparency')
            snapshot.settings.global.reduceTransparency = command.reduceTransparency;
          else if (command.type === 'save-surface-transparency')
            snapshot.settings.global.surfaceTransparency = command.surfaceTransparency;
          else snapshot.settings.global.checkForUpdatesOnStartup = command.checkForUpdatesOnStartup;
        } else if (command.type === 'refresh') {
        } else {
          throw new Error('Unsupported feedback fixture command: ' + command.type);
        }
        return publish();
      },
    });
    `,
  )
  return rendererWindow(application, preload)
}

export async function updateFeedback(page: Page, state: WorkspaceSnapshot): Promise<void> {
  await page.evaluate((next) => Reflect.get(window.cohort, 'setSnapshot')(next), state)
}
