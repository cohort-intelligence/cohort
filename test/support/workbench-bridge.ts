export const workbenchFixturePrelude = `
  const fixtureContext = (projectId) => {
    const project = projectId === 'personal' ? snapshot.personal : snapshot.projects.find((item) => item.id === projectId);
    if (!project) throw new Error('Unknown fixture project.');
    const directory = projectId === 'personal'
      ? ${JSON.stringify(process.platform === 'win32' ? 'C:\\Users\\You' : '/Users/you')}
      : project.workspace?.path ?? project.path;
    let hash = 2166136261;
    for (const character of ((projectId === 'personal' ? 'personal:' : '') + directory).toLowerCase())
      hash = Math.imul(hash ^ character.charCodeAt(0), 16777619) >>> 0;
    return { directory, scope: {
      projectId, sourceId: project.workspace?.id ?? project.id,
      directoryKey: 'fixture-directory-' + hash.toString(16),
    }};
  };
  const fixtureScopedFile = async (scope, path) => {
    const matches = () => {
      const current = fixtureContext(scope.projectId).scope;
      return current.directoryKey === scope.directoryKey && current.sourceId === scope.sourceId;
    };
    if (!matches()) throw new Error('The source workspace changed.');
    const file = await readSourceFile(scope.projectId, path);
    if (!matches()) throw new Error('The source workspace changed.');
    return { scope, file };
  };
  const gitStates = new Map();
  let readSourceDiff = async () => ${JSON.stringify('+Synthetic fixture diff\n-Synthetic removed line')};
  const gitOperations = [];
  let gitFailure = null;
  let gitRefreshFailure = null;
  let gitRemotePlan = { status: 'choose', targets: [] };
  let gitRemoteResults = [];
  const gitRemoteOperations = [];
  let gitBlockNextDiff = false;
  let gitDiffReject = null;
  let gitMutationBlocked = false;
  const gitMutationWaiters = [];
  const gitState = (scope) => {
    const context = fixtureContext(scope.projectId);
    if (context.scope.directoryKey !== scope.directoryKey || context.scope.sourceId !== scope.sourceId)
      throw new Error('The source workspace changed.');
    let state = gitStates.get(context.scope.directoryKey);
    if (!state) {
      const project = snapshot.projects.find((item) => item.id === scope.projectId);
      state = {
        state: 'ready', version: 1, branch: project.branch, head: project.codeState?.head ?? null,
        staged: [], changes: project.changes.map((file) => ({ ...file, conflicted: false })),
      };
      gitStates.set(context.scope.directoryKey, state);
    }
    return { context, state };
  };
  const fixtureGitBridge = {
    status: async (scope) => {
      const { context, state } = gitState(scope);
      if (state.state !== 'ready') return { ...context, state: state.state };
      const { version, ...value } = state;
      return JSON.parse(JSON.stringify({ ...context, ...value, revision: String(version).padStart(64, '0') }));
    },
    diff: async (scope, selection, revision) => {
      const { state } = gitState(scope);
      if (revision !== String(state.version).padStart(64, '0')) throw new Error('Git snapshot changed.');
      if (gitBlockNextDiff) {
        gitBlockNextDiff = false;
        await new Promise((resolve, reject) => { gitDiffReject = reject; });
      }
      const patch = await readSourceDiff(scope.projectId, selection.path);
      return { scope, selection, revision, patch, binary: false, limited: false };
    },
    mutate: async (scope, mutation) => {
      const { state } = gitState(scope);
      gitOperations.push({ scope, ...mutation });
      if (gitMutationBlocked) await new Promise((resolve) => gitMutationWaiters.push(resolve));
      if (gitFailure) throw new Error(gitFailure);
      if (mutation.revision !== String(state.version).padStart(64, '0')) throw new Error('Git snapshot changed.');
      if (mutation.action === 'commit') {
        if (!state.staged.length) throw new Error('Stage at least one change.');
        state.staged = [];
      } else if (mutation.action === 'discard') {
        state.changes = state.changes.filter((file) => !mutation.paths.includes(file.path));
      } else {
        const from = mutation.action === 'stage' ? 'changes' : 'staged';
        const to = mutation.action === 'stage' ? 'staged' : 'changes';
        const moved = state[from].filter((file) => mutation.paths.includes(file.path));
        state[from] = state[from].filter((file) => !mutation.paths.includes(file.path));
        state[to] = state[to].filter((file) => !mutation.paths.includes(file.path)).concat(moved);
      }
      state.version++;
    },
    remoteTargets: async (scope) => {
      gitState(scope);
      return gitRemotePlan;
    },
    sendBranch: async (scope, request) => {
      const { state } = gitState(scope);
      gitRemoteOperations.push(request);
      const result = gitRemoteResults.shift();
      if (!result) throw new Error('No fixture remote result is configured.');
      if (result.status === 'done') {
        const target = gitRemotePlan.status === 'resolved' ? gitRemotePlan.target :
          gitRemotePlan.targets?.find((target) => target.id === request.targetId);
        if (!target || target.id !== request.targetId) throw new Error('Missing fixture remote target.');
        const name = target.remote + '/' + target.branch;
        if (request.action === 'publish' || state.upstream?.name === name)
          state.upstream = { name, ahead: 0, behind: 0 };
        state.version++;
      }
      return result;
    },
    updateUpstream: async () => {
      throw new Error('No fixture upstream result is configured.');
    },
  };
  const terminalSessions = new Map();
  const terminalListeners = new Set();
  const terminalOperations = [];
  let terminalCounter = 0;
  let terminalCloseError = null;
  const cloneTerminal = (info) => JSON.parse(JSON.stringify(info));
  const terminalState = (info) => {
    for (const listener of terminalListeners) listener({ type: 'state', terminal: cloneTerminal(info) });
  };
  const requireTerminal = (id) => {
    const terminal = terminalSessions.get(id);
    if (!terminal) throw new Error('Fixture terminal is unavailable.');
    return terminal;
  };
  const terminalOutput = (id, data) => {
    const terminal = requireTerminal(id);
    const event = { type: 'data', id, sequence: ++terminal.sequence, data };
    for (const listener of terminalListeners)
      listener(event);
  };
  const terminalBridge = {
    screenReaderEnabled: async () => false,
    onScreenReaderChanged: () => () => {},
    prepare: async (scope, tabId) => {
      const context = fixtureContext(scope.projectId);
      if (context.scope.directoryKey !== scope.directoryKey || context.scope.sourceId !== scope.sourceId)
        throw new Error('The source workspace changed.');
      const previous = [...terminalSessions.values()].find((item) =>
        item.info.tabId === tabId && item.info.context.scope.directoryKey === scope.directoryKey);
      if (previous) {
        if (previous.info.status === 'prepared' && previous.info.context.scope.sourceId !== scope.sourceId) {
          previous.info.context = context;
          terminalOperations.push({ type: 'refresh-context', id: previous.info.id, scope });
          terminalState(previous.info);
        }
        return cloneTerminal(previous.info);
      }
      const id = '00000000-0000-4000-8000-' + String(++terminalCounter).padStart(12, '0');
      const info = { id, tabId, context, status: 'prepared', pid: null, shell: null, exitCode: null, message: null };
      terminalSessions.set(id, { info, sequence: 0 });
      terminalOperations.push({ type: 'prepare', id, scope });
      terminalState(info);
      return cloneTerminal(info);
    },
    start: async (id, size) => {
      const terminal = requireTerminal(id);
      if (terminal.info.status === 'running') return cloneTerminal(terminal.info);
      const current = fixtureContext(terminal.info.context.scope.projectId);
      if (current.scope.directoryKey !== terminal.info.context.scope.directoryKey ||
          current.scope.sourceId !== terminal.info.context.scope.sourceId)
        throw new Error('The source workspace changed.');
      if ([...terminalSessions.values()].filter((item) => item.info.status === 'running').length >= 4)
        throw new Error('At most four terminals can run in this window.');
      Object.assign(terminal.info, { status: 'running', pid: 9000 + Number(id.slice(-12)), shell: 'fixture-shell' });
      terminalOperations.push({ type: 'start', id, size });
      terminalState(terminal.info);
      terminalOutput(id, 'Fixture terminal ready\\r\\n> ');
      return cloneTerminal(terminal.info);
    },
    write: async (id, data) => {
      requireTerminal(id);
      terminalOperations.push({ type: 'write', id, data });
    },
    resize: async (id, size) => {
      requireTerminal(id);
      terminalOperations.push({ type: 'resize', id, size });
    },
    acknowledge: async (id, sequence) => {
      terminalOperations.push({ type: 'acknowledge', id, sequence });
    },
    readClipboard: async () => 'Synthetic pasted text',
    close: async (id) => {
      if (terminalCloseError) throw new Error(terminalCloseError);
      const terminal = terminalSessions.get(id);
      if (!terminal) return;
      terminalOperations.push({ type: 'close', id });
      Object.assign(terminal.info, { status: 'closing', pid: null });
      terminalState(terminal.info);
      terminalSessions.delete(id);
    },
    subscribe: (listener) => {
      terminalListeners.add(listener);
      return () => terminalListeners.delete(listener);
    },
  };
`

export const workbenchFixtureMethods = `
  workbenchContext: async (projectId) => fixtureContext(projectId),
  readWorkbenchFile: fixtureScopedFile,
  git: fixtureGitBridge,
  gitOperations: () => gitOperations,
  gitRemoteOperations: () => gitRemoteOperations,
  setGitFailure: (message) => { gitFailure = message; },
  setGitRefreshFailure: (message) => { gitRefreshFailure = message; },
  setGitRemoteResults: (plan, results) => {
    gitRemotePlan = plan;
    gitRemoteResults = results;
  },
  blockNextGitDiff: () => { gitBlockNextDiff = true; },
  pendingGitDiff: () => gitDiffReject !== null,
  failPendingGitDiff: () => {
    if (!gitDiffReject) throw new Error('No Git diff is pending.');
    const reject = gitDiffReject;
    gitDiffReject = null;
    reject(new Error('The source workspace is changing.'));
  },
  setGitMutationBlocked: (blocked) => {
    gitMutationBlocked = blocked;
    if (!blocked) for (const resolve of gitMutationWaiters.splice(0)) resolve();
  },
  setGitState: (projectId, value) => {
    const { state } = gitState(fixtureContext(projectId).scope);
    Object.assign(state, value);
    state.version++;
  },
  terminal: terminalBridge,
  terminalOperations: () => terminalOperations,
  emitTerminalOutput: terminalOutput,
  exitTerminal: (id, exitCode = 0) => {
    const terminal = requireTerminal(id);
    terminalOperations.push({ type: 'exit', id, exitCode });
    Object.assign(terminal.info, { status: 'exited', pid: null, exitCode });
    terminalSessions.delete(id);
    terminalState(terminal.info);
  },
  setTerminalCloseError: (message) => { terminalCloseError = message; },
`
