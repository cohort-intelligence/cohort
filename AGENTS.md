# Agent development guide

This guide applies to the whole repository. cohort is an Electron and React
desktop workspace. See the [README](README.md) for setup and commands and the
[User Guide](docs/user-guide.md) for product workflows.

## Repository-wide rules

- Always write the product name as lowercase `cohort`, including in the app,
  release notes, Release titles and artifact names. Keep established application
  identifiers, data and Keychain names, and `COHORT_*` launch overrides unchanged.

- Main, preload and renderer share contracts, not each other's implementations.
  Renderer native operations go through `window.cohort`; register endpoints and
  events in [IPC contracts](src/shared/ipc.ts) (`ipcEndpoints`/`ipcEvents`) and
  wire them through preload and main helpers together. Main validates arguments
  and senders. Production must not import test fixtures; keep static value
  imports acyclic.
- Keep SDK types and implementations inside [Agent adapters](src/main/agents/adapters/).
  Only the [runtime factory](src/main/agents/runtime-factory.ts) selects concrete
  adapters. Resolve the Harness from the selected Provider's account type or
  protocol; never expose a separate runtime picker or fall back to another connection.
- Route project tools and MCP through the [managed tool runtime](src/main/tools/agent-runtime.ts)
  to enforce scope, permissions and approvals. Instructions and Skill assignment
  do not grant tool permissions.
- Keep credentials in protected stores, never in snapshots, logs, `argv`,
  portable exports, `localStorage` or Team configuration. Use
  [StoragePaths](src/main/storage/paths.ts) and existing stores for settings,
  Team YAML, histories and owned imports in application user-data. Do not write
  app configuration into project directories.
- Follow strict TypeScript and existing Prettier formatting. Prefer typed contracts,
  guards and composition over casts, duplicated helpers or a new general-purpose
  framework. Surface actionable failures through the existing error/reporting paths.
- Do not add old-version compatibility or data migrations unless requested.
  Pure refactors preserve history formats, version numbers and storage keys;
  upgrade a format only when its structure requires it.

## Read before editing

Read each applicable guide before changing that area:

- **Architecture or shared helpers:** [Module boundaries](docs/architecture.md#module-boundaries)
  and [shared helpers](docs/architecture.md#shared-helpers-and-coding-conventions).
- **Workspace state or runtime lifecycles:** [State and workflow ownership](docs/architecture.md#state-and-workflow-ownership),
  [asynchronous work and persistence](docs/architecture.md#asynchronous-work-and-persistence)
  and [Workbench](docs/architecture.md#workspace-workbench).
- **Provider connections, model controls or Harnesses:**
  [Providers & Harnesses](docs/providers.md), including the
  [support standard](docs/providers.md#provider-support-standard) for Harness changes.
- **Credentials, child environments or redaction:**
  [Credential Security](docs/credential-security.md).
- **Skills, MCP, imports or tool permissions:**
  [Plugins, Tools & Permissions](docs/plugins-and-tools.md).
- **Renderer UI, interactions or styling:** [UI Guidelines](docs/ui-guidelines.md)
  covers themes, desktop chrome, branch/worktree access, dialogs and chat cards.
- **Packaging or releases:** [Packaging](docs/packaging.md),
  [macOS packaging](docs/packaging-macos.md) and [Releasing](docs/releasing.md).
- **Tests and evaluation:** [Validation and tests](CONTRIBUTING.md#validation-and-tests)
  for local checks; [Evaluation and Smoke Checks](docs/evaluation.md) for opt-in
  live checks and the evaluation runner.

## Development and validation

- Use the Node engine and dependencies in [package.json](package.json). Initial
  setup is `npm ci`; `npm run dev` prepares native Electron dependencies and
  starts the app. Do not restore dependencies to troubleshoot unrelated failures.
- For UI features, share a small ASCII sketch or other lightweight mockup and
  describe what the user will see and do. Wait for developer confirmation before
  writing code.
- Put all new tests and fixtures under [test/](test/), mirroring production
  domains. Use `npm run typecheck`, `npm test -- <file-or-filter>` and
  `npm run build` as applicable.
- Cover changed behavior with focused tests first. Cross-process, lifecycle or UI
  ownership changes also need a build and relevant desktop regression.
- After UI changes, verify the affected feature in the running app with isolated
  sample data and share ordered screenshots. Follow
  [Desktop acceptance](CONTRIBUTING.md#desktop-acceptance) for coverage and capture.
- Format only changed files. For documentation-only changes, check Markdown
  formatting, links and factual accuracy; skip application checks unless required
  by a documentation check.

Keep this guide limited to repository-wide rules and reading routes. Update the
owning guide when domain rules change rather than repeating details here.
