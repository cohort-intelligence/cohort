# Agent development guide

This guide applies to the whole repository. The cohort desktop workspace uses
Electron and React. Always write the product name as lowercase `cohort`,
including in the app, release notes, Release titles, and artifact names.
Keep established application identifiers, data and Keychain names, and
`COHORT_*` launch overrides unchanged.

Use this file for durable conventions, [README](README.md) for product behavior and
commands, and [architecture](docs/architecture.md) for detailed ownership and lifecycles.

## Key documentation

| Document                                                  | Use for                                                                               |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [README](README.md)                                       | Product overview, setup and daily commands                                            |
| [Architecture](docs/architecture.md)                      | Layer boundaries, harness internals, state ownership and lifecycles                   |
| [Credential security](docs/credential-security.md)        | `safeStorage` envelopes, child-env isolation, redaction and recovery invariants       |
| [Providers & Harnesses](docs/providers.md)                | Built-in accounts, custom connections, protocol routing and quick-fill presets        |
| [Plugins, Tools & Permissions](docs/plugins-and-tools.md) | Skills, MCP services, imports, built-in tools, approval scopes and storage layout     |
| [Packaging & Distribution](docs/packaging.md)             | Windows/macOS packaging pipeline, data isolation and [macOS](docs/packaging-macos.md) |
| [Releasing](docs/releasing.md)                            | `release:prepare`, Release PRs, GitHub Actions release workflow and tag protection    |
| [Evaluation & Smoke Checks](docs/evaluation.md)           | Opt-in live SDK/provider smoke checks and multi-agent evaluation runner               |
| [User Guide](docs/user-guide.md)                          | End-user workflows across Instant, Project, Teams and Workbench                       |
| [Contributing](CONTRIBUTING.md)                           | Contributor setup, validation commands and PR guidelines                              |

## Architecture and ownership

| Location                  | Responsibility                                                                |
| ------------------------- | ----------------------------------------------------------------------------- |
| [main](src/main/)         | Electron lifecycle, trusted I/O, application state, persistence and execution |
| [preload](src/preload/)   | Typed desktop bridge, not business logic or UI                                |
| [renderer](src/renderer/) | React views, form drafts, navigation, focus and presentation                  |
| [shared](src/shared/)     | SDK-independent schemas, contracts and domain models                          |
| [test](test/)             | All project-owned tests and fixtures, mirroring production domains            |
| [scripts](scripts/)       | Development, native dependency setup, packaging and notices                   |

- Main, preload and renderer share contracts, not each other's implementations.
  Renderer native operations go through `window.cohort`; register endpoints and
  events in [IPC contracts](src/shared/ipc.ts) (`ipcEndpoints`/`ipcEvents`) and
  wire them through preload and main helpers together. Main validates arguments
  and senders. Production must not import test fixtures; keep static value
  imports acyclic.
- SDK types and implementations belong inside [Agent adapters](src/main/agents/adapters/).
  Only [runtime-factory](src/main/agents/runtime-factory.ts) selects concrete adapters.
  Do not couple domain services to SDK sessions, events or backend-specific types.
- [WorkspaceController](src/main/workspace/workspace-controller.ts) is the application
  facade. Keep domain work in its execution, checks, sources, models, workbench,
  settings and Plugin collaborators. Pass narrow dependencies and live state getters,
  not the whole controller or a captured mutable-state snapshot.
- [App](src/renderer/App.tsx) composes navigation and layout. Workspace hooks own
  derived state and actions; views own presentation. Workflow state, selections and
  filters that must survive step changes stay in the parent/controller hook.
- Split by responsibility, not arbitrary line counts. Preserve keys, component
  identity, effect dependencies and CSS order when extracting code. The transparent
  [workspace body helper](src/renderer/workspace/WorkspaceBody.tsx) deliberately avoids
  introducing a component boundary around existing conversation/terminal owners.
- Reuse narrow helpers: [async actions](src/renderer/components/useAsyncAction.ts),
  [native dialogs](src/renderer/components/useNativeDialog.ts),
  [process cleanup](src/main/process-tree.ts),
  [bounded response reads](src/main/network/response-body.ts),
  [storage operations](src/main/storage/file-operations.ts) (`atomicWrite`,
  `readBoundedUtf8`, `commitWithRollback`),
  [run tracking](src/main/agents/runtime/run-tracker.ts) (`ActiveRunTracker`) and
  [adapter tool bridges](src/main/agents/adapters/tool-bridge.ts).
  Callers still own domain validation, error feedback, cancellation and rollback.
- [Executable](src/main/execution/executable.ts) only provides awaited pre/core/post
  execution. Permissions, retries, SDK resources and recovery belong to concrete
  implementations. A post-hook failure must never repeat the action or post hook.
- Follow strict TypeScript and existing Prettier formatting. Prefer typed contracts,
  guards and composition over casts, duplicated helpers or a new general-purpose
  framework. Surface actionable failures through the existing error/reporting paths.

## State and runtime invariants

- A Provider is the model source; a Harness is the internal execution engine.
  Agents select one Provider connection and a model. Resolve the Harness by
  account type or protocol; never expose a separate runtime selection or fall
  back to another connection.
- Custom connections use independent child environments built with
  [providerProcessEnvironment](src/main/providers/environment.ts) (narrow
  allowlist, Windows uppercase normalization, and reserved-variable blocking
  across all harness adapters), and every saved environment value is secret.
  Endpoint or authentication changes require a new connection. Do not replay an
  Agent's discussion across connection IDs.
- Keep credentials in the existing protected stores (never in snapshots, logs,
  `argv`, portable exports, `localStorage`, or Team configuration). Secret
  encryption uses Electron `safeStorage` via
  [credentialCipher](src/main/storage/credential-cipher.ts) with no plaintext
  fallback, strict v1 bound envelopes (`{ v, id, name, binding, value }`), and
  retained-only decryption on save for recovery. Use `0o700`/`0o600` atomic
  writes, startup sweeps of orphaned runtime temp directories,
  [providerRedactionSecrets](src/main/tools/redaction.ts) (avoiding
  over-redacting short non-credential tuning flags), and macOS dev/packaged
  Keychain name isolation (`Cohort Dev` when unpackaged on `darwin`). See
  [credential security](docs/credential-security.md) for full invariants.
- Create, edit and remove custom connections only in Global Providers settings.
  Custom connection creation keeps its Harness selector aligned 1:1 with the
  official Built-in accounts; vendor quick-fill templates and environment
  variable shorthands stay a thin draft layer scoped to the selected Harness.
  Chat and Team model controls select existing connections without editing them.
- Model controls use the actual Provider's catalogue through the shared
  [ModelSelect](src/renderer/providers/ModelSelect.tsx). Preserve loading, unavailable
  selections, errors and retry; never add a free-text model-ID fallback or invent a
  catalogue from configuration hints.
- Settings, Team YAML, histories and owned imports live under application user-data,
  using existing stores and [StoragePaths](src/main/storage/paths.ts). Do not introduce
  project-side configuration.
- Repository identity, source-version identity and actual-directory identity are
  different. Worktrees share repository settings/history; `SourceWorkspace.id` changes
  with source/branch/HEAD. It is not a stable terminal or process key. Scoped file/Git
  operations revalidate ownership and source before and after asynchronous work.
  Files and Git Diffs use the [scoped Workbench bridge](src/shared/workbench.ts).
- Instant is `state.personal`, outside `state.projects`. Use
  [workspaceContexts](src/shared/personal.ts) for cross-space history and references.
  Instant keeps a single assistant (no Multi-Agent Team CRUD/delegation tools or
  project-workspace host tools) and starts with no Skills or MCP services selected
  by default (matching Project Agents, with direct library listing, Select all, and
  persistence in `personal/space.json`), while enabling all cohort built-in tools
  (Files, Fetch, Git, GitHub, Shell) by default under normal permissions and keeping
  its isolated per-session scratch directory. `normalizePersonalTeam` keeps
  `team.tools.builtins` aligned to `BUILTIN_PROVIDERS` so Instant built-in controls
  cannot be locked out by persisted team-level state. Its manual terminal remains
  separate from the assistant.
- Session scratch storage lives under `scratch/` in application user-data via
  [StoragePaths](src/main/storage/paths.ts), physically separated from host-owned
  `sessions/<id>/` metadata (`history.json`, `tool-grants.json`, `attachments/`,
  `tool-results/`). Deleting a discussion removes both directories. Dedicated
  session file tools confine paths lexically and reject symlinks and hard links.
- Terminal ownership is trusted window owner + canonical directory + tab instance,
  independent of the selected discussion and HEAD. `TerminalManager.prepare` never
  spawns; a visible restored Terminal tab auto-starts once without stealing focus
  (while hidden restored tabs remain prepared until selected). Loaded hidden hosts
  keep consuming output and ACKs without stealing focus. Window/tray hide is not
  true Quit.
- Passive account/catalogue/Git reads remain cancellable and tracked for shutdown,
  but must not become active Agent work or trigger active-work quit confirmation.
- Skills are passive instruction resources; importing a Skill/MCP does not enable it
  for an Agent or grant Tool permissions. Previews are bounded, immutable snapshots.
  Consume them only after persistence succeeds, retain approved bytes on failure and
  never evict an active import. Add import formats through existing source adapters,
  not by executing source tools or reading login stores.
- Global Plugins manages the resource library, not the current Agent. Assign
  capabilities from a named Agent's editor or quick controls. Keep Team-wide
  definitions in Team settings; deselecting does not remove shared definitions.
- Do not add old-version compatibility or data migration layers unless requested.
  Conversely, pure refactors must not churn history formats, version numbers or
  storage keys; upgrade a format only when its actual structure requires it.

## LLM Provider support standard

To qualify as a **supported LLM Provider**, the connection and its runtime must
fully support all four capabilities in cohort's Project mode:

- **Project instructions:** Enable each Harness's own instruction discovery,
  including `AGENTS.md`, when adding or updating a Harness. Keep native file
  selection, scope and precedence within the selected workspace. Do not parse
  the instructions in cohort or enable repository hooks, native MCP, Plugins
  or tool access to discover them.
- **Skills:** Load and use `SKILL.md` instructions and supporting resources for
  Skills assigned to the Agent. Importing or listing a Skill is not enough.
- **MCP:** Discover and invoke tools from MCP services assigned to the Agent.
- **Project tools:** Use the full set of enabled cohort project tools, including
  file reads and writes, Shell and project checks.

Route MCP and project tool calls through the shared
[tool runtime](src/main/tools/agent-runtime.ts) to enforce project scope and
existing permissions and approvals. Skills do not grant tool permissions.
Verify all four capabilities end to end, including tool approval and denial.
Use a project fixture with only a root `AGENTS.md` to verify that the native
runtime sends its contents to the model without manual prompting.
If any capability is missing, label the integration partial rather than supported,
even if login, model discovery and chat work.

## Performance and asynchronous work

- Coalesce text/reasoning deltas and check output rather than publishing and saving a
  full workspace per chunk. Approvals, failures and non-streaming state remain timely.
  Subscribers must still receive isolated snapshots, not shared mutable objects.
- Preserve structural sharing for equal renderer snapshots and stable props/callbacks
  for memoized message rows. Keep draft/derived-data dependencies narrow. Fingerprint
  caches must notice in-place content/status changes, not just object identity.
- Scroll positions are live refs with batched persistence and unload/page-hide/unmount
  flushes. Expose immutable per-render scroll snapshots to layout observers: a live
  shared map lets browser scroll anchoring corrupt restoration and unread behavior.
  Chat drafts and navigation retain immediate UI-state persistence.
- Persistence caches reuse validated partitions and serialized text. Prepared content
  is not durable content; failed writes remain retryable. Capture submitted data
  before asynchronous writes and coalesce only batches that have not started.
- Reuse an existing project inspection for per-file Diff reads. Keep the final full
  Code State check; Git status/revision or timestamps cannot prove unchanged contents.
- Bound file/network reads, output, concurrency and cancellation. Reject obsolete
  asynchronous results using existing scope/generation checks. Keep syntax work in
  its bounded worker and heavy terminal code on first-use loading.

## UI design and interaction

- **UI feature requests:** Share a small ASCII sketch or other lightweight mockup,
  then describe what the user will see and do. Wait for the developer to confirm
  the proposed experience before writing code.
- **Visual character:** a compact, quiet, monochrome desktop workbench, with reading
  and task controls ahead of introductory prose or decorative cards. Reserve color
  for meaningful status, errors, diffs and syntax rather than unrelated brand accents.
- **Tokens first:** use [theme tokens](src/renderer/tokens.css) and existing component
  styles for colors, borders, radii, spacing and elevation. Keep System/Light/Dark
  support; do not hardcode a dark-only surface or introduce a parallel theme system.
- **Materials:** navigation and floating surfaces can use existing acrylic tokens;
  conversations, code and evidence keep opaque reading surfaces. Tint backgrounds,
  not whole containers of active text. Respect reduced transparency, increased
  contrast and forced colors; solid fallbacks are part of the design.
- **Selection:** selected tabs and navigation items use whole-item highlights.
  Do not add a leading accent strip, left-side emphasis line or directional inset
  shadow. Keyboard focus remains separately visible.
- **Typography and icons:** reuse the UI/monospace stacks and control scale in
  [base styles](src/renderer/styles/base.css), `lucide-react` icons and
  [shared branding assets](resources/branding/). Expanded navigation normally uses the
  wordmark; collapsed and narrow macOS navigation use the symbol. Do not invent
  another logo or icon family.
- **Integrated chrome:** Windows/macOS have no separate system title bar. Preserve
  shared header sizing and native-control clearance tokens, including Windows DPI
  changes and macOS traffic lights. Keep interactive elements outside drag regions.
- **Core Git access:** Any open project discussion inside a Git repository,
  including nested folders and worktrees, keeps a visible branch/worktree
  selector at the top-left of the workspace header. Opening discussions,
  collapsing navigation or changing Workbench views must not hide it or require
  opening Git Diffs first. On the dedicated Project Startup page (before a
  discussion is open), the header omits the redundant repository name,
  branch/folder selector and `Workspace` breadcrumb because those workspace
  choices live directly on the Startup page. Instant discussions must not show
  this project-only selector, even when a manual terminal uses a Git directory.
  Do not remove, relocate or weaken this core feature as incidental UI cleanup;
  any necessary change needs an explicitly justified requirement, documentation
  and focused regression coverage.
- **Responsive layout:** use existing pane measurement, limits, resize handles and
  container breakpoints, not independent viewport guesses or duplicated constants.
  Compact/expanded presentation must not overwrite saved size preferences or remount
  conversations, forms and running terminal hosts.
- **Three-part dialogs:** use [Import from tools](src/renderer/plugins/ImportFromToolsDialog.tsx)
  as the layout reference for all cohort-owned dialogs, including confirmation and
  result dialogs. Keep the same frame across steps and states, with subtle dividers
  between the three regions using existing theme tokens.
  - **Header:** left-align the title. Never add a top-right close (`×`) button when
    the footer provides Cancel, Close or Done.
  - **Body:** place the main content, form or result here. Only the body scrolls
    when space is limited; the header and footer stay visible.
  - **Footer:** put the primary action on the right, after any secondary actions.
    A Back action may sit on the left. Cancel and Escape close the dialog directly
    (when not busy with an in-flight request) without showing a discard-draft
    confirmation warning.
- **Accessibility and focus:** reuse native dialogs/popovers and shared lifecycle
  hooks. Preserve labels, keyboard navigation, focus return and IME behavior. Hidden
  surfaces must not remain interactive, steal focus or mark unread content as read.
  Dialog-specific busy, dirty and cancellation policies remain with their owner.
- **Conversation cards:** every card in the chat timeline defaults to a compact,
  collapsed summary that the user can expand by mouse or keyboard. Keep streaming
  content and pending choices expanded by default; collapse that card when
  streaming ends or the choice is saved. Each card opens independently: updates
  to other cards must not close one the user opened. Keep spacing between cards
  and adjacent replies consistent whether the card is collapsed or expanded.
  Compact-row icons align with the first text line when targets wrap. The
  [timeline architecture](docs/architecture.md#conversation-timeline) covers
  event identity, grouping and disclosure.
- **Feedback:** keep concise loading, disabled, empty, error and retry states. Failed
  operations retain drafts and selections; prevent duplicate submissions without
  disabling unrelated passive reads or silently replacing user choices.
  Preserve save contracts: per-Agent runtime selections save immediately, while
  Team forms and Provider/endpoint definitions retain their explicit save controls.
  Do not repeat what the interaction already communicates in UI copy. For example,
  omit reminders that selections save immediately when the controls make this clear.
- **CSS organization:** [styles.css](src/renderer/styles.css) and its domain modules
  have an intentional cascade order. Preserve import/rule order during splits;
  Workbench overrides stay after its layout/files/terminal/syntax rules. These local
  imports are resolved at build time, not extra browser request chains.

## Development and validation

Use the Node engine and dependencies declared in [package.json](package.json).
Initial setup is `npm ci`; `npm run dev` prepares native Electron dependencies and
starts development. Restore dependencies when setup/dependency changes require it,
not as a routine response to unrelated failures.

For desktop tests and UI acceptance screenshots, build first and use the test
runner's default headless mode. Add `--headed` when a visible window is needed.

| Check                              | Command                                                   |
| ---------------------------------- | --------------------------------------------------------- |
| Types                              | `npm run typecheck`                                       |
| Unit/integration tests             | `npm test -- <file-or-filter>`                            |
| Production bundles                 | `npm run build`                                           |
| Electron regression after building | `npm run test:desktop -- "reading[.]desktop[.]spec[.]ts"` |

- All new tests and fixtures go under `test/`, never beside production source.
  Vitest uses `*.test.ts`; Electron Playwright uses `*.desktop.spec.ts` and stays
  serial. Prefer existing support fixtures over another harness.
- Cover changed behavior with focused tests first. Cross-process, lifecycle or UI
  ownership changes also need a build and relevant desktop regression. For structural
  UI changes, check retained drafts/DOM, scroll/unread state, focus, pending operations,
  narrow widths and both themes, not just a successful screenshot.
- After UI changes, capture the affected feature in the running application using
  the existing Electron/Playwright tooling with isolated sample data. Whenever a
  user-facing workflow changes, walk through it end to end and capture every
  user-visible step, not just the final state. In the final response, provide the
  screenshots or clickable links in step order for review without waiting for a
  separate request. Cover the changed states and relevant themes/window sizes.
  Use real UI captures, not generated mockups, and keep images in session artifacts
  rather than the repository unless requested. Screenshots supplement, not replace,
  validation.
- Transcript comparisons use matching fixtures and viewport sizes. Checks confirm
  the applied theme after fixture updates and that affected details are visible
  above the composer.
- Use isolated application data, tool homes and synthetic credentials for native
  tests. Real-account/model/public-network smoke checks under `test/smoke/` are opt-in.
- Playwright file arguments are regex filters. On Windows, use filename patterns
  such as the example above rather than backslash-separated file paths.
- Format only the files being changed. For documentation-only work, check Markdown
  formatting, references and factual accuracy; application tests are unnecessary
  unless a documentation check requires them.
- Keep this guide about durable conventions. Update it when ownership or design
  rules change; leave detailed workflows in [architecture](docs/architecture.md),
  [credential security](docs/credential-security.md) and [releasing](docs/releasing.md),
  rather than duplicating feature inventories, SDK versions, test counts or benchmark
  results here.
