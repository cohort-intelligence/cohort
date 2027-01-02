# Architecture

cohort keeps desktop orchestration separate from SDK integrations and rendering.
Split by responsibility, not arbitrary line counts. Structural refactors
preserve command validation, permissions, cancellation, history formats,
component keys and identity, effect dependencies and the CSS cascade.

## Module boundaries

| Location                     | Ownership                                                        |
| ---------------------------- | ---------------------------------------------------------------- |
| [main](../src/main/)         | Electron lifecycle, application state, persistence and execution |
| [preload](../src/preload/)   | Typed desktop bridge exposed to the renderer                     |
| [renderer](../src/renderer/) | React views, forms, local UI state and presentation              |
| [shared](../src/shared/)     | SDK-independent schemas, contracts and product models            |
| [scripts](../scripts/)       | Development, notices and packaging entrypoints                   |
| [test](../test/)             | All project-owned tests, fixtures and opt-in smoke checks        |

Main, preload and renderer code may import shared contracts, not each other's
implementation. SDK-specific imports stay in
[adapters](../src/main/agents/adapters/); only the
[runtime factory](../src/main/agents/runtime-factory.ts) selects concrete backends.
Domain services do not depend on SDK sessions, events or backend-specific types.
The [contracts aggregate](../src/shared/contracts.ts) preserves the common import
surface while [domain modules](../src/shared/contracts/) own related schemas.

Project turns enable the selected Harness's native instruction resolver, not a
shared prompt loader. Where an adapter uses a private workspace, it stages
bounded copies of recognized instruction files without repository settings,
linked files or executable customizations. Each resolver selects and orders
those files itself; actual project operations still use cohort's tool bridge.

The [Codex adapter](../src/main/agents/adapters/codex/) uses the SDK-bundled native
CLI's JSON-RPC app-server interface because the `exec` SDK API cannot bridge host
tools and interactive approvals. Its bounded transport binds dynamic calls to
the current thread/turn, validates arguments, rejects duplicate calls and fails
closed for native operations. The resolved model transport must use Responses,
from a custom connection or the explicit Codex account.
Custom invocations use a separate credential directory. The native-account path uses
a cohort-owned credential home with CLI safety/routing overrides and checks the
ChatGPT account before any model turn; it does not rewrite user config or copy
tokens. A per-process Provider ID pins the official ChatGPT endpoint without
overriding reserved built-in Providers. Thread configuration explicitly disables
configured native MCP/Plugins and notification hooks and supplies cohort-owned
instruction files. The native process uses a private per-invocation workspace;
only the staged workspace is trusted for Project instruction discovery.
cohort replays its own history and image attachments rather
than resuming native threads. Cancellation closes the process, releases pending
approvals, drains host handlers and removes the isolated home before the adapter
releases its active run.

The [Gemini adapter](../src/main/agents/adapters/gemini/) uses Google's
Antigravity CLI over ACP. The account adapter explicitly selects personal Google
OAuth and verifies sign-out by opening a fresh ACP connection. The app records
only that cohort sign-in was completed; the CLI manages credentials. Model turns
select the account's advertised model and replay cohort history and imported
images in a fresh, private workspace. In Project and Instant discussions, ACP `session/new` registers
a single per-turn loopback HTTP MCP bridge when managed tools are enabled and
uses Antigravity's worker mode.
The bridge requires a random header credential and admits only the current
`ToolAgentRuntime` registry during the prompt. cohort enforces assignment, scope
and approvals before execution. The CLI receives neither the repository as its
working directory nor the user's upstream MCP configuration. Default
customizations stay disabled; Antigravity discovers native rules in the staged
workspace without scanning an enclosing repository. Native file, terminal and permission requests
are declined. Teardown closes the listener,
cancels and drains pending tool work, and reaps the CLI before deleting scratch
data. These restrictions are not independent OS containment. Endpoint keys and
ADC are not inherited or used as fallbacks. The separate API-key connection
selects ACP's `gemini-api-key` auth method in a fresh profile.

The [Cursor adapter](../src/main/agents/adapters/cursor/) runs the local SDK
in a per-operation child process. Both browser and API key connections use
this same adapter. Only the worker imports the SDK at runtime. See
[Cursor Agent](./cursor-agent.md) for isolation and tool handling.

### Provider connections

Team and Agent configuration stores either a built-in account reference or a
named custom connection ID, alongside the model. Connection editors belong to
Global Providers; chat and Team model controls only select existing connections.
The [runtime mapping](../src/shared/provider-runtime.ts) selects the adapter from the
resolved connection. [RoutedAgentRuntime](../src/main/agents/routed-runtime.ts)
does not convert protocols, map aliases or fail over to another connection.
Executions record the selected reference before dispatch; changing a connection
does not replay the Agent's old turns or attachments into the replacement.

The [Provider store](../src/main/providers/store.ts) binds encrypted environment
values to the connection ID and definition. For custom turns, only a minimal
OS environment and the selected connection's values reach the provider child.
App-owned control variables and fresh config directories keep authentication and
startup policy separate from official sign-in. Assigned project Shell and MCP
tools execute in the separate managed tool runtime, without these values.
Only metadata (including variable names) crosses the read side of the desktop
bridge. Removing a referenced connection is blocked.

The SDK-neutral [ModelProviderAdapter](../src/main/providers/model-provider.ts)
defines `check`, `listModels`, `login` and `logout`; endpoint Providers explicitly
reject native sign-in/out. Native adapters normalize Copilot `listModels()`,
Codex `model/list` (including pagination, hidden-model filtering and capabilities),
Claude `supportedModels()`, and Gemini's ACP session model options into shared
model metadata. Claude discovery keeps
SDK input open without emitting a user turn. Directory errors are separate from
native authentication, so a failed catalogue does not log an account out.
[Endpoint discovery](../src/main/providers/endpoint-model-provider.ts) reads
bounded endpoint catalogues using only the selected connection's credentials.

The typed `listProviderModels` desktop operation coalesces reads and caches only
transient, credential-free catalogue metadata. Profile changes invalidate that
profile's catalogue and in-flight reads cannot publish stale results. These reads
use separate account and custom connection keys and do not count as Agent work. Reloading
global settings clears saved-profile catalogues. The shared [model selector](../src/renderer/providers/ModelSelect.tsx)
uses the chosen connection and serves Team defaults, member editors and
conversation controls. Preserve loading, unavailable selections, errors and
retry. Never add a free-text model-ID fallback or invent a catalogue from
configuration hints.

[Model account checks](../src/main/providers/model-accounts.ts) independently
track Copilot, Codex, Claude Code, Gemini and Cursor authentication through
SDK-specific adapters selected by the runtime factory. Checks, background
browser sign-in, cancellation and shutdown are bounded and drained. Native
account checks are coalesced but do not count as Agent work or trigger the
active-work quit confirmation. Normal shutdown closes account clients without
logging out. Startup and opening Global Providers do not probe native accounts.
Codex, Claude Code, and Gemini use cohort-owned profiles for sign-in, account
checks, catalogue reads, and model turns. Explicit sign-out is guarded against
active work, uses native logout APIs on those profiles, and verifies the
resulting unauthenticated state. Cursor sign-out removes the local SDK key
without revoking it in the Cursor dashboard.

Built-in Copilot is an exception: **Connect** validates an existing Copilot CLI
or `gh` login and records permission under the application data directory. Both
catalogue reads and native model turns require that permission. **Disconnect**
stops cached native clients and sessions and removes the permission, without
signing out the CLI or touching custom connections.
Transient snapshot metadata exposes statuses and sign-in hints, not
identity or subscription tokens. A green connection indicator requires both ready
and authenticated status; an API key alone does not count as connected.

## State and workflow ownership

[WorkspaceController](../src/main/workspace/workspace-controller.ts) remains the
application-facing state, persistence and orchestration facade. Keep domain work
in its collaborators. Pass narrow dependencies and live state getters, not the
controller or a captured mutable-state snapshot:

- [Execution](../src/main/workspace/workspace-execution.ts) owns input queues,
  operation launch/cancellation/draining, invocation preparation and Coordinator
  recovery, working alongside [Delegation](../src/main/workspace/workspace-delegation.ts)
  for teammate dispatch, meetings and host-tool scoping.
  [AgentInvocation](../src/main/agents/agent-invocation.ts) still owns each
  individual invocation, not application-wide orchestration. Execution also adds
  up the `usage` increments an adapter reports and stores the total on the
  finished execution record. Usage is optional: adapters report only what their
  SDK provides, cost only when the SDK states one, and
  [usage summaries](../src/shared/usage.ts) show time alone for records without it.
  The [run summary](../src/renderer/conversation/UsageSummary.tsx) shows the
  latest finished turn's local end time in both states. Expanding it reveals
  the per-Agent breakdown below the summary.
- [Project checks](../src/main/workspace/workspace-project-checks.ts) owns check
  authorization, execution, output and Code State evidence. It reuses the project
  check executor and the existing approval and Tool permission infrastructure.
- [Attachments](../src/main/workspace/workspace-attachments.ts) owns per-discussion
  context-file and image selection, project-relative path validation, import into
  `AttachmentStore` and attachment reads for both repositories and Instant.
- [Projects](../src/main/workspace/workspace-projects.ts) owns opening, refreshing
  and selecting repositories and worktrees, recent-workspace tracking, Instant
  scope switching and global appearance/settings/Provider removal commands.
- [Conversation context](../src/main/workspace/conversation-context.ts) assembles
  bounded prompts and confirmed knowledge. Imported file reads take a typed
  discussion scope and derive their storage key internally for user turns,
  delegation and meetings.
- [Sources](../src/main/workspace/workspace-sources.ts) owns source mutation
  reservations, inspection, selection and monitoring.
- [Models](../src/main/workspace/workspace-models.ts) owns account clients,
  catalogue coalescing/invalidation and Provider mutation guards. Passive model
  reads remain tracked for shutdown without counting as active Agent work.
- [App updates](../src/main/updates/app-updates.ts) owns the bounded GitHub Releases
  check and update status. Startup and manual checks share one passive read,
  canceled on shutdown. Startup checks can be disabled in global settings or
  with `COHORT_DISABLE_UPDATE_CHECK=1`. The service does not download or install
  updates.
- [Workbench queries](../src/main/workspace/workspace-workbench.ts) owns canonical
  tool contexts and scoped file/Git operations, revalidating source identity
  around asynchronous reads and retaining the source mutation guard for writes.
- [Team settings](../src/main/workspace/workspace-team-settings.ts) owns
  user-side settings revisions, member lookup, shared model validation and
  optimistic commits.
- [Agent setup](../src/main/workspace/workspace-agent-setup.ts) owns Team
  addition, update and removal plans and confirmations, paired with
  [Capability catalog](../src/main/workspace/workspace-capability-catalog.ts)
  for bounded capability/model discovery and readiness metadata. Startup supplies
  member identities, not raw Team integration definitions.
  Library metadata does not expose credentials or start services. Coordinator
  additions use `add_agent_from_library` for existing template IDs and revisions
  or `create_agent` for project-only definitions. Both share Team validation,
  approvals and persistence, never global writes. Search returns bounded metadata,
  not template instructions. Runtime overrides affect only the new members;
  changing models clears inherited effort unless explicitly supplied.
  Coordinator-created members never inherit the Coordinator's context tier.
  Omit `contextTier` on creation for the model default. Use `long` only for
  models advertising `contextWindows` on a built-in account. On update, `null`
  resets the tier and omission preserves it unless the Provider or model changes.
  `propose_agent_template` records only a member ID in the discussion. The
  renderer resolves it against the current Team and opens the same editable
  preview as the header roster. Only an explicit user save writes a global template.
  Assigning a capability beyond the Coordinator's own selection requires explicit
  confirmation through the existing approval broker, not enabling it for the
  Coordinator. Assignment never grants Tool execution permission. Target leases,
  cancellation and Team revisions are rechecked after asynchronous reads,
  confirmation and Tool-mode persistence. Existing members and shared definitions
  are not replaced, and running targets cannot be edited.
  `TeamDefinition.coordinatorId` identifies the single member with coordination
  authority. Never infer it from a name, list position or template. Legacy Team
  reads derive this ID from the sole previous coordinator and discard member
  roles; legacy templates also discard roles. Message roles remain independent.
  Created or updated members materialize their runtime and capability selections
  as explicit settings; a null model means runtime default, not a later Team-model
  override. Existing UI controls preserve these explicit selections.
  After a successful Coordinator create, the host records a typed timeline
  receipt with the saved member ID, instructions preview and capability
  names/status at creation. It is not a live readiness check or a delegation.
  The receipt only changes the recipient on explicit navigation, using the saved
  ID and current Team membership.
  The validated `create-agent` desktop command uses the same capability checks,
  mode reset and optimistic single-member commit, but is a direct user action:
  it does not impersonate a Coordinator run or inherit its capability ceiling.
  Both quick-create entry points share a native dialog. Its private draft is
  independent of Team/Agent editors; only a successful save adds a roster entry.
  Existing dirty Team drafts remain retained and become stale rather than
  overwriting the newly saved member.
- [Plugins](../src/main/workspace/workspace-plugins.ts) owns library import/check
  workflows and Plugin metadata, working alongside
  [Plugin conversation](../src/main/workspace/workspace-plugin-conversation.ts)
  for in-discussion setup proposals, choice history and MCP issue repair, and
  [Plugin updates](../src/main/workspace/workspace-plugin-updates.ts) for reviewed
  update previews and atomic replacement. Credential encryption remains in the
  Plugin library.
  The Coordinator's setup tool records a proposal in the conversation timeline
  without file or network I/O. Conversation review and credential repair share
  a nonmodal surface above the composer, scoped to the current project and
  discussion. Settings retains its separate modal flow.
  Conversation commands reuse the same import services and allow adjusting
  Tools, Skills, MCP services and Plugin updates while an Agent is running
  (new assignments take effect on the next invocation; revocations also block
  new calls in an ongoing invocation). A single
  confirmed command records a timestamped choice and typed outcome on the
  originating activity, including when a library import or credential save
  succeeds but assignment or verification does not. Imported IDs allow retrying
  assignment without importing again. Checked MCP drafts bind verification to the exact
  connection and submitted credentials; check metadata never carries the values.
  Managed MCP discovers and calls tools through the existing permission layer.
  Structured failure metadata identifies the bound connection and optional tool;
  a desktop command can verify it without replaying the call or remove only
  that capability from the affected Agent. Neither action modifies Team defaults
  or deletes the shared library entry.
- [Record commands](../src/main/workspace/workspace-record-commands.ts) handles
  discussion, context, knowledge and approval edits within the controller's
  command validation and persistence boundary.

  [Instant scope](../src/shared/personal.ts) is a separate `state.personal`, not a
  registered repository in `state.projects`; a null active project selects it.
  Main reconstructs its private source-free Project and accepts one fixed
  assistant that starts with no Skills or MCP services selected by default, matching
  Project Agents. Instant lists capabilities directly from the library; explicit
  selections or Select all persist in `personal/space.json`, and unchecking
  releases unused references. Instant has dedicated session scratch file tools.
  All cohort built-in tools (Files, Fetch, Git, GitHub, Shell) are enabled by
  default under normal tool permissions and approvals. `normalizePersonalTeam` keeps
  `team.tools.builtins` aligned to `BUILTIN_PROVIDERS` so persisted team-level
  state cannot lock out built-in controls. Multi-Agent Team
  management/delegation tools, project source paths, knowledge and project workspace
  commands still reject this scope. Instant invocations skip project
  inspection, Git evidence and Team startup instructions. Each chat runs in its
  isolated per-session scratch directory `scratch/personal/<id>` under app data,
  never in the last project or the user's Home. Project discussions use
  `scratch/repositories/<repoId>/<id>` via dedicated `session_file_*` tools and
  `COHORT_SESSION_DIR` in Shell, keeping temporary artifacts out of the Git
  working tree. [StoragePaths](../src/main/storage/paths.ts) keeps scratch
  physically separate from host-owned `sessions/<id>/` metadata (`history.json`,
  `tool-grants.json`, `attachments/` and `tool-results/`). Deleting a discussion
  removes both directories. [Session file tools](../src/main/tools/storage/session-files.ts)
  confine paths lexically to scratch and reject symlinks and hard links.

  Explicit Instant entry uses `start-instant`, which creates a clean chat and
  replaces idle, unrecorded scratch chats without touching recorded history.
  Renderer selection is cleared for this entry only; reload and explicit history
  selection still restore their saved conversation. Internal `select-personal`
  remains scope-only for navigation to the origin of a recorded run.

  Use [workspaceContexts](../src/shared/personal.ts) for cross-space history and
  references. Native attachment pickers use it to resolve both repositories and
  `state.personal`; Instant pickers start in Home, not private app-data.
  Explicitly selected text Context files are immutable per-chat attachments,
  even if selected from a registered project directory. Instant accepts only
  imported attachment IDs, not source paths, and reads those copies into the
  invocation without inspecting a project or enabling tools.

  Recent workspaces use the canonical actual directory as identity, independently
  of repository identity and HEAD-sensitive source tokens. Explicit opens and
  selections update the bounded twenty-entry list; refreshes and background work
  do not. App owns page navigation for the horizontal Instant / Project sidebar
  buttons. Project switches the main header and content to a searchable recent-project
  home, without chat or Agent controls; recents are not duplicated in the sidebar.
  The home lists all twenty cached directories in recency order and
  includes the native folder picker even with no recents, without probing inactive
  directories. The mounted workspace body is hidden with `content-visibility`,
  `inert` and `aria-hidden`, preserving drafts, DOM state and live Terminals.
  While browsing, conversation preparation, read receipts, hidden-view focus
  recovery and conversation shortcuts are suspended; Settings remains available.
  Only explicit Instant activation starts a fresh chat. Navigation focus is
  separate from activation. Recent removal restores focus to the next filtered
  entry or folder-opening action. Opening an entry validates it
  and restores that exact worktree; removal changes only the recent list.
  Before changing project state, Recent also checks that Git discovery resolves
  to the saved directory, not an enclosing repository.
  Recent rows show the cached workspace type and last known branch. Opening a
  recent directory uses its current checkout without switching branches. After
  loading repository history, main creates a discussion only if none exists, so
  the renderer enters chat directly. Activating Project returns to the home.
  Navigation follows actual directory/open events, not HEAD-sensitive source
  tokens, so background refreshes do not interrupt browsing. Cancels, failures
  and removal keep the home open. Settings returns to the same Project home.

  [App](../src/renderer/App.tsx) retains top-level navigation, modal and layout
  state. [Workspace hooks](../src/renderer/workspace/) own derived data and
  actions; views own presentation. Keep workflow state, selections and filters
  that must survive step changes in the parent or controller hook. The
  transparent [workspace body helper](../src/renderer/workspace/WorkspaceBody.tsx)
  returns the original hosts without adding a component boundary.
  [Focus recovery](../src/renderer/workspace/useWorkspaceFocus.ts),
  [dialog composition](../src/renderer/workspace/WorkspaceDialogs.tsx) and
  [stable contexts](../src/renderer/workspace/WorkspaceProviders.tsx) have separate
  owners. Plugin and source dialogs share the
  [native dialog lifecycle](../src/renderer/components/useNativeDialog.ts)
  while retaining their own cancellation, busy and initial-focus policies. Shared
  [async-action handling](../src/renderer/components/useAsyncAction.ts) owns busy
  and duplicate-submission mechanics; callers retain feedback and error redaction.

[Desktop IPC](../src/main/desktop-ipc.ts) owns handlers and argument validation
through the declarative endpoint registry in [IPC contracts](../src/shared/ipc.ts).
Bootstrap retains windows, tray and shutdown, and supplies a current-window
getter to sender validation.
[Storage helpers](../src/main/storage/file-operations.ts) share keyed operation
queues, bounded UTF-8 reads, atomic file replacement and two-phase rollback
scaffolding, not domain validation.
[Storage paths](../src/main/storage/paths.ts) groups Team configuration, repository
metadata and per-discussion histories/assets under the application's user-data
root. [Repository identity](../src/main/projects/source-workspaces.ts) hashes the
canonical Git common directory (or canonical non-Git directory), so all linked
worktrees share one Team and session list without writing configuration to source.
Renderer view state remembers discussion IDs per canonical directory within each
project, independently of HEAD and the selected recipient. A first visit
uses the project selection. Missing discussions fall back to the first active
record or, if all are archived, the first history entry.
[History storage](../src/main/workspace/store.ts) keeps the repository index,
active scope, Instant-presence flag and recent directories in the root workspace
file. Repository metadata and version-2 discussion histories are persisted
separately, without duplicating Team definitions. Instant uses `personal/space.json`
and its own session namespace, without a repository Team YAML file or a history
version change. Shared conversation selection, drafts, images, unread receipts
and Provider reference checks include both project and Instant contexts. Internal
`personal` IDs and storage keys remain unchanged when the UI is named Instant.

### Asynchronous work and persistence

Storage validates cross-scope references and groups records once per save.
Unchanged partitions reuse validated snapshots and serialized text; prepared
content is not considered saved until atomic replacement succeeds, and failed
writes remain retryable. Queued saves capture immutable strings at call time
and coalesce only work that has not begun.

Coalesce text/reasoning deltas and check output in the existing 50 ms save window
instead of publishing and saving a workspace per chunk. Approvals, failures and
non-streaming state still publish immediately; each subscriber receives an
isolated snapshot. Agent project diffs reuse the initial inspection for per-file
Diff reads and untracked-file fallback. Keep the final full-content Code State
check; Git status, revision and timestamps cannot prove the contents are unchanged.

The renderer [reconciles equal snapshot objects](../src/renderer/workspace/reconcile-snapshot.ts)
before updating state. Unchanged [message rows](../src/renderer/conversation/MessageItem.tsx)
stay memoized with stable props and callbacks; keep draft and derived-data
dependencies narrow. Unread fingerprints cache their exact inputs, including
in-place changes to content and status. Scroll positions are live layout refs,
persisted at most once per 150 ms burst and flushed on unload, page hide and
unmount. Expose an immutable per-render scroll snapshot to layout observers:
a live shared map lets browser scroll anchoring corrupt restoration and unread
behavior. Drafts and navigation keep their immediate-save behavior.

Bound file and network reads, output, concurrency and cancellation. Reject
obsolete asynchronous results with the existing scope or generation checks.
Keep passive account, catalogue and Git reads cancellable and tracked for
shutdown without counting them as active Agent work or triggering active-work
quit confirmation.

### Conversation timeline

The [renderer](../src/renderer/conversation/ConversationTimeline.tsx) shows the
selected project, discussion and Agent's
[messages, reasoning and activities in recorded order](../src/shared/conversation-timeline.ts).
Each tool call keeps its activity ID as arguments and results arrive. Stable row
keys preserve focus and open disclosures across updates.

- [Tool summaries](../src/renderer/conversation/tool-activity.ts) show the action
  and available target using bounded, redacted previews. Unknown MCP tools show
  the catalog service name (`MCP` when unavailable) and the actual tool name.
- [Read groups](../src/renderer/conversation/activity-groups.ts) combine adjacent
  allowlisted reads from the same Agent run. A group of multiple reads can
  collapse once every call completes. When nonblank reply text arrives, the
  timeline folds adjacent completed tools and reasoning for that Agent run
  together. Manual expansion survives subsequent text deltas. Approval, error
  and setup cards stay outside these groups. A blank reasoning completion keeps
  the streamed summary, including any remaining redacted output.
- [Expanded rows](../src/renderer/conversation/ActivityItem.tsx) show the original
  tool identity and available argument and result previews.

## Workspace workbench

[Workbench state](../src/renderer/workbench/useWorkbench.ts) owns the built-in
Files/Terminal/Git Diffs tabs and bounded per-directory UI preferences. It uses a separate
v2 storage key, not discussion/history versions. Tabs have stable instance IDs,
not kind-based identity. The shared state helper and preference schema enforce one
Files view and one Git Diffs view per directory, retaining browsing state and the
Git selection/commit draft across all entrypoints. Terminals remain independent
instances; numbers appear only while a type has multiple tabs and never change
the surviving tab ID, ordinal or shell. Preference restoration retains an active
singleton when duplicates exist, otherwise the first, without merging terminals.
The Workbench owns the auxiliary pane; its Git Diffs tool replaces the former
Changes page. The discussion header opens the Project Team roster. Member edits
use a native side sheet over the mounted workspace or Repository Settings.
Discussion drafts and direct chat history are shared across recipient changes;
delegated runs are scoped by parent, member, phase and result evidence or a
unique execution in the call window. Reading positions are scoped to the main
timeline, individual call or full member history. Receipt updates merge only
entries present in the displayed scope. Reply references are resolved locally
and sent as quoted text, not as permission to read another Agent's session.
The retired Evidence UI and its unscoped file/diff bridge endpoints are removed;
Files and Git Diffs use scoped Workbench operations. The
[diff line renderer](../src/renderer/evidence/DiffLines.tsx) and unified-diff
parser remain shared by active Git review.
Settings and hidden/expanded tools leave conversation and terminal
owners mounted; hidden surfaces are inert and do not steal focus or mark messages
read. App remembers the conversation and workbench focus targets independently;
compact Files moves focus only when its focused tree/filter is hidden.
[Workspace measurement](../src/renderer/workbench/useElementWidth.ts) observes
the actual workspace; layout constrains widths without overwriting the saved
preference and reuses the existing accessible resize handle.

[Scoped contracts](../src/shared/workbench.ts) distinguish the canonical actual
directory key from repository identity and the changing source token.
`SourceWorkspace.id` changes with source, branch or HEAD; do not use it as a
stable terminal or process key. File/context requests revalidate both project
ownership and source before and after asynchronous work; the renderer also
invalidates obsolete selection generations.
[Project files](../src/main/projects/project-files.ts) reads bounded UTF-8 content
from an opened regular-file handle, including detecting growth beyond the limit.
[Files](../src/renderer/workbench/FilesPane.tsx) reuses the project index, while
[highlighting](../src/renderer/workbench/SyntaxPreview.tsx) runs explicit lowlight
grammars in a bounded worker and renders only text/safe token spans.

[Git Diffs](../src/main/projects/git-diffs.ts) separates HEAD/index/worktree
changes using bounded porcelain-v2 snapshots and the existing Git safety helper.
The [status parser](../src/main/projects/git-status-parser.ts) builds snapshots
and selection fingerprints without running Git; Git Diffs owns their cache.
Literal NUL-delimited paths and commit messages use stdin. Selected-path
stage/unstage, discard and staged-only local commits serialize with concurrent Git and
branch operations without blocking on active Agent runs or requiring live
Terminals to close; active Agent runs and discussion history stay uninterrupted
across branch and HEAD changes, while UI branch switches still wait
for active Agent source access. Git status/diff reads are passive for
active-work prompts but remain tracked and drained at shutdown. The
[Workbench](../src/main/workspace/workspace-workbench.ts) uses the same
before-and-after scope check for status, diff and remote-target reads; writes
retain active-work protection. The renderer invalidates pre-mutation
queries, polls only visible panes and reuses the unified-diff renderer.
Discard requires a confirmed list of worktree paths and the matching status
revision. Main restores tracked paths from the index and uses Electron's system
trash for untracked regular files, with no permanent deletion fallback. Multiple
trash operations are not atomic; refresh after failures rather than replaying them.
Missing Git has a centered install/retry state; hooks, signing and external
diff/filter execution stay disabled. See [Git Diffs](user-guide.md#git-diffs)
for user-facing behavior and limits.

Git Diffs branch publication and pushes use the same scoped Git write lock.
[Remote repository planning](../src/main/projects/git-remote-repository.ts)
resolves push and upstream targets from effective local configuration without
contacting the remote. The renderer asks for a choice only without a default.
[Remote execution](../src/main/projects/git-remote.ts) revalidates the resolved
or selected destination, branch and commit, then pushes one explicit ref from
isolated Git metadata using the source object directory.
The transport supports HTTPS, SSH and local bare repositories without running
workspace-configured helper commands. Git uses the user's non-interactive
credentials. Local tracking updates only after the remote update is confirmed;
an interrupted send requires a remote status check before retrying.

Fetch and pull use the same isolated transport to download the current branch's
configured upstream. Only its remote-tracking ref moves during fetch, using an
expected-old-value ref update after revalidating the source and routing. Pull
holds the worktree mutation guard, then fast-forwards to the fetched commit
without running hooks or filters, auto-stashing, rebasing or overwriting local
edits. A changed HEAD triggers a project scan and source version refresh.
The branch header offers local refresh, Pull, and Push without a separate fetch
control. Last-known upstream counts annotate Pull and Push without gating either
operation. A separate push target stays available without displaying an
upstream-based push count.

[TerminalManager](../src/main/terminal/terminal-manager.ts) owns sessions by trusted
webContents ID, canonical directory and logical tab ID, not branch/HEAD, selected discussion or
renderer-provided cwd/environment. Prepare creates metadata without executing
and awaits post-reload terminal cleanup before accepting new preparations.
Unstarted metadata follows source refreshes, while live process identity remains
the directory/tab instance and same-directory HEAD changes do not invalidate
starting a prepared terminal. Concurrent preparation deduplicates only the same
instance and expected source. Multiple tabs in one directory have independent
sessions, PIDs and emulators. The [terminal module](../src/renderer/workbench/WorkbenchPanel.tsx)
loads on first use and then remains mounted while hidden. The subscribed
[xterm host](../src/renderer/workbench/TerminalHost.tsx) is ready
before Start, auto-starts a visible restored tab once without stealing focus
(leaving hidden restored tabs prepared until selected), and refreshes xterm when
returning to view. Data is separately streamed in bounded UTF-8 chunks with
parser-completion ACKs and pause/resume watermarks, never embedded in workspace
snapshots. Hidden hosts keep consuming and acknowledging output without
stealing focus or resizing a PTY to zero.
The host follows Electron's screen-reader state rather than forcing xterm's
screen-reader input path for every user.

Instant exposes only manual Terminals. Main derives their Home directory and
stable scope, namespacing the directory key separately from an opened project at
the same path. This trusted shell context does not grant the assistant filesystem
or terminal access and does not relax project-source/app-data overlap guards.
Saved visible tabs auto-start on restore without stealing initial composer focus,
while entering Instant restores chat visibility and composer focus without
letting terminal output steal focus. Terminal ownership remains space-wide,
independent of the selected chat.

The [native backend](../src/main/terminal/native.ts) resolves the ordinary user
shell and owns native process cleanup independently of Agent runtimes. Closing
always releases native resources, even after natural shell exit. Natural exit
automatically awaits this cleanup before emitting final exited metadata and
removing that tab. The live slot and directory lease remain held during cleanup;
failure retains the owned entry and a retryable error instead of pretending it closed.
[Main](../src/main/index.ts) captures the owner before window destruction,
suppresses sends to dead renderers, drains terminals on reload/crash/destroy,
and aggregates terminal-aware true Quit confirmation and awaited shutdown.
Tray/window hide retains sessions. A narrow directory-use guard prevents
cohort-driven branch mutation while a terminal is live; selecting another
worktree or refreshing the same directory's HEAD does not kill its shell.

## Executable lifecycle

[Executable](../src/main/execution/executable.ts) provides a typed
`execute(input, context)` lifecycle: await `preExecute`, execute the core once,
then await `postExecute`. Hooks are optional. The default error path propagates
the failure; concrete implementations may retain their existing recovery.
A failed post hook never repeats the action or the post hook.

[AgentExecutable](../src/main/agents/agent-executable.ts) wraps an existing
runtime and preserves `invoke`, streaming options, `connect`, `abort` and `stop`.
[ToolExecutable](../src/main/tools/tool-executable.ts) retains managed Tool
authorization, error handling, cancellation and output cleanup. Authorization
still precedes the existing Tool `before` hook; denial and recovered error
results still reach `after`. Cancellation throws without outcome hooks.

The base does not own retries, permissions, SDK resources or application state.
Skills are passive instruction resources. Workspace Agents, including Copilot,
receive an assigned Skill catalogue
and a scoped, read-only tool from [ToolAgentRuntime](../src/main/tools/agent-runtime.ts).
It loads `SKILL.md` and referenced text files on demand. Native Skill discovery
and execution stay disabled; any project action still uses the existing tool policy.

## Third-party capability imports

[ToolSourceAdapter](../src/main/plugins/sources/base.ts) is the reusable, read-only
source boundary. Subclasses declare locations and native formats; `servers()` and
`normalizeServer()` map source-specific configuration, and `mergeServers()` shares
override composition without assuming every tool uses the same merge semantics.
The base owns bounded file reads, directory discovery and portable normalization.
It never loads a source SDK, executes configuration/secret commands or reads login
stores. Unsupported semantics remain visible, including restrictive tool lists.
The manual source uses the same Skill discovery and bounded configuration read.
MCP format detection and adapter normalization use the same scanned bytes;
generic `mcpServers` configurations do not need a tool identity.

[ToolCapabilityImporter](../src/main/plugins/tool-capability-importer.ts) owns
mixed Skill/MCP previews, canonical source identities, fingerprints, origin
coalescing, selection validation, batch persistence and retry progress. Batches
are grouped by discovered source ID, not by app or display label. An ordinary
save failure stops that source but not subsequent sources. Cancellation and
failed rollback or cleanup stop further writes.
Fingerprints include supporting Skill bytes and connection semantics, not
credential values or random IDs. Identical definitions are skipped; changed ones
are independent copies. The existing
[SkillImporter](../src/main/plugins/skill-importer.ts) prepares verified file
snapshots and installs them through the same owned-copy/rollback kernel used by
manual imports. Consume a preview only after persistence succeeds. Approved
bytes remain available after failure; in-flight previews cannot be evicted.
Bounded local/GitHub reads, path and frontmatter validation, and pinned-blob
verification belong to
[SkillSources](../src/main/plugins/skill-sources.ts); preview ownership and
install/save/rollback remain in the importer. Provider JSON and Skill downloads
reuse the [bounded response reader](../src/main/network/response-body.ts),
including reader cleanup. The import dialog keeps its controller and filters
while separate source, review and candidate views own presentation.

Conversation Skill collections use a draft-bound preview of the proposed source.
Local file fingerprints or pinned Git blob identities identify unchanged Skills
from the same source. The importer validates the reviewed selection and saves
new copies atomically before any Agent assignment. The library enforces its
shared capacity; Team assignments have no separate Plugin count cap. Grouped
conversation MCP setup saves only reviewed HTTPS
definitions and requires a check bound to each selected connection and credential
before enabling the group. Neither workflow creates tool grants.

[Workspace Plugins](../src/main/workspace/workspace-plugins.ts) owns scan
cancellation, application mutation reservations and library metadata refresh,
including partial failures. The commit command is library-only: it cannot assign
an Agent or change tool grants. Progress is transient snapshot state, not a
history format change. [Desktop IPC](../src/main/desktop-ipc.ts) validates trusted
senders and uses native pickers; the renderer submits source/preview tokens, not
arbitrary filesystem paths or credential values.

[Connection helpers](../src/main/plugins/plugin-connection.ts) preserve imported
working directories and declared environment aliases in both guarded providers
and SDK-independent bindings. HTTP authorization prefixes and all these fields
participate in the credential configuration binding. Stdio working directories
also participate in tool approval identities. Imported MCPs retain the existing
host-owned approval path, never native SDK permission bypasses.

### Reviewed Plugin updates

[WorkspacePluginUpdates](../src/main/workspace/workspace-plugin-updates.ts)
holds one bounded, cancellable review in the main process. It uses the managed
Skill writer and original MCP adapter identities; the renderer supplies only IDs
and an optional GitHub ref. Skill sources keep the tracking ref separately from
the resolved commit. Local Git versions are recorded only when the reviewed
bytes match the commit's blobs. An MCP discovery preview closes the connection
without calling tools and publishes its replacement catalogue only on confirmation.

Apply reserves the existing Plugin mutation slot and checks the library,
affected Team settings and installed Skill snapshot. Skill replacement stages
verified files beside the owned directory and restores the previous directory if
saving fails. A changed MCP connection requires individual review. Only Teams
whose old connection matches the library are changed, using their guarded Team
save path. cohort removes previous grants and saved credentials for that
connection rather than carrying them across the binding change. A batch
consumes successful entries and retains failed plans for retry.

To add Pi or another source:

1. Extend the source base with known user/repository locations and native parsing
   or override rules; register it in [tool sources](../src/main/plugins/sources/index.ts).
2. Map only portable Skill/MCP definitions. Reject dynamic or incompatible
   capabilities explicitly rather than running helpers or dropping restrictions.
3. Add isolated source fixtures and normalization/duplicate/snapshot tests under
   [plugin tests](../test/main/plugins/tool-import.test.ts). Basic new sources need
   no new Settings screens, IPC variants or execution harness.

## Starter Agent templates

Add one `.yaml` file per built-in Agent to [resources/agents/builtin](../resources/agents/builtin/).
Use lowercase names with hyphens and no numeric prefix, such as `data-analyst.yaml`.
The [loader](../src/main/starter-agent-templates.ts) reads these files in filename
order on first initialization of an empty Agent Library. Global settings record
`agentLibraryInitialized` even for a nonempty library, so deleting the last
template later does not trigger another import. Each seeded template has an
internal `builtinId` derived from the filename. Edits retain this origin;
duplicates and user-created templates do not inherit it. No UI distinction or
Coordinator registration is needed.

```yaml
name: Release Reviewer
description: Review release notes against the changes being shipped.
instructions: |-
  Compare the release notes with the changes in scope.
  Flag missing user-visible changes and cite the supporting evidence.
plugins:
  - type: skill
    id: release-checks
    name: Release checks
  - type: mcp
    id: issues
    name: Issue tracker
```

`name` and `instructions` are required. `description` is the optional “When to
use” text. Omit `plugins` or set it to `[]` for a standalone template.

Keep Skills and MCP servers in one `plugins` list. Each entry requires `type`
(`skill` or `mcp`), `id` and `name`. IDs must be unique across both types in a
single template. Use IDs from the target library, not the example IDs above.
An MCP reference selects a server, not an individual tool. References never
install capabilities or grant permissions. Do not include commands or credentials.
See [Reviewer](../resources/agents/builtin/reviewer.yaml) for a commented example. Missing
references follow the existing [template selection workflow](./user-guide.md#reusing-agents-across-projects).
The loader generates IDs and initial revisions. Editing bundled YAML never
changes a saved library. Test changes with isolated fresh application data.

## Shared helpers and coding conventions

Reuse these shared boundaries instead of introducing parallel helpers or
per-adapter copies. Callers still own domain validation, error feedback,
cancellation and rollback:

- **Declarative IPC ([IPC contracts](../src/shared/ipc.ts)):** Register new
  desktop bridge operations in `ipcEndpoints` and push channels in `ipcEvents`,
  with Zod `args` and `result` schemas (and `invalidArgsMessage` whenever inputs
  may carry secrets, as in `saveProvider`). Wire them through `invokeEndpoint`
  and `subscribeEvent` in [preload](../src/preload/index.ts) and `handleEndpoint`
  in [Desktop IPC](../src/main/desktop-ipc.ts) instead of hand-writing raw
  `ipcMain.handle` or `ipcRenderer.invoke` calls.
- **Storage and two-phase commits ([file operations](../src/main/storage/file-operations.ts)):**
  Use `readBoundedUtf8` for size-bounded config and credential reads (keeping
  `requireExactSize: true` for credential stores), `atomicWrite` (`0o600` temp
  files with `flag: 'wx'` and `rename` inside `0o700` directories),
  `OperationQueue` for per-key serialization, and `commitWithRollback` for
  multi-file secret and settings updates.
- **Process and network work:** Reuse the [process cleanup](../src/main/process-tree.ts)
  and [bounded response reader](../src/main/network/response-body.ts) helpers.
- **Provider error sanitization ([model provider](../src/main/providers/model-provider.ts)):**
  Route provider and account error strings through `sanitizeProviderError` (or
  `modelProviderError`) instead of duplicating token, URL or email redaction
  regexes.
- **Agent runtime lifecycle and adapter tool bridges:** Compose
  `ActiveRunTracker` in every `AgentRuntime` so `active`, `concurrencyKey` and
  single-flight `stop()` invariants stay identical across adapters, keeping
  [run-tracker.ts](../src/main/agents/runtime/run-tracker.ts) SDK-free. Reuse
  `MAX_REPLAY_CHARACTERS`, `formatReplayPrompt` and `emitBlockedPlugins` from
  the same module, and reuse `BRIDGE_TOOL_NAME`, `parseBridgeToolSchema` and
  `InFlightTracker` from [tool-bridge.ts](../src/main/agents/adapters/tool-bridge.ts)
  in adapter tool bridges.
- **External tool import sources ([plugin sources](../src/main/plugins/sources/)):**
  Add new external tool formats as focused adapters extending
  `ToolSourceAdapter` ([base.ts](../src/main/plugins/sources/base.ts)) and
  register them in [index.ts](../src/main/plugins/sources/index.ts).
- **Renderer state flows and concurrency:** Keep multi-step dialog and workflow
  state machines in dedicated hooks such as
  [useAgentCreationFlow](../src/renderer/workspace/useAgentCreationFlow.ts) and
  [usePluginDialogs](../src/renderer/plugins/usePluginDialogs.ts) without
  breaking [WorkspaceBody](../src/renderer/workspace/WorkspaceBody.tsx)'s
  transparent rendering boundary. Use ref-backed `runGuarded` / `runKeyedGuard`
  in [useWorkspaceActions](../src/renderer/workspace/useWorkspaceActions.ts)—or
  [useAsyncAction](../src/renderer/components/useAsyncAction.ts) when reactive
  busy UI state is needed—instead of ad-hoc inline lock refs.

## Test organization and validation

Unit and integration suites mirror production domains under
[test/main](../test/main/), [test/renderer](../test/renderer/) and
[test/shared](../test/shared/). Script tests live in
[test/scripts](../test/scripts/); desktop specs and fixtures live in
[test/desktop](../test/desktop/) and [test/support](../test/support/).
[Smoke checks](../test/smoke/) requiring real SDK accounts or public-network
calls are opt-in. So is the [evaluation runner](../test/eval/run.ts): it drives
the WorkspaceController without a window to compare single-Agent, team and
cross-model-review schemes on synthetic tasks, while its scripted
[harness test](../test/eval/harness.test.ts) runs with the unit tests.

Run typecheck, Vitest and the build before local Electron regression tests.
Vitest uses isolated suites with bounded concurrency for real Git fixtures.
Commits made through the [project fixture](../test/support/project.ts) need a
test author identity because the fixture ignores global and system Git config.
Desktop suites remain serial; split workspace specs explicitly register their
shared fixture lifecycle.
Feedback/native-settings tests use per-test application, data and isolated tool
home/configuration fixtures so discovery cannot read developers' tool profiles
and imports cannot leak projects or credentials into later suites.
[Architecture checks](../test/architecture.test.ts) keep production independent
of test fixtures and enforce layer boundaries and acyclic static value imports.

The packaging allowlist already excludes project source tests. Moving them
under `test/` improves ownership and discovery, not the installer size.
