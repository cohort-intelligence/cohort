# Plugins, Tools, and Permissions

cohort separates **library management**, **per-Agent assignment**, and
**execution permission**:

- **Global > Skills & MCP** manages the reusable library of Skills and MCP services,
  credentials, and updates. **Skills** shows sources, versions and descriptions
  for newly imported or updated Skills. **MCP Servers** shows connection checks,
  credential setup and discovered tools. **Import from tools** and **Update all**
  cover both tabs. Library changes never assign capabilities to an Agent.
- **Agent controls** (the composer **Skills** / **Tools** popovers or
  **Settings > Repository > Agent Team**) assign capabilities to an Agent.
  Keep Team-wide definitions in Team settings; deselecting a capability does not
  remove the shared definition.
- **Tool permissions** govern when an assigned tool can actually run. Importing
  or selecting a Skill or MCP service never starts a server or grants execution
  permission.

## Skills and MCP services

### Adding capabilities

- **From Skills & MCP:** Preview Skills from a local folder or public GitHub
  URL (`tree/<branch-or-commit>/<folder>` or repo root) and choose which Skills
  to import into application data. Add MCP services from an HTTP URL, a single
  MCP server JSON object, or a `mcpServers` JSON object (supporting local stdio
  commands, `args`, `env`, HTTP `headers`, and environment variable references).
- **From chat / Coordinator:** Ask the Coordinator to prepare a setup card for a
  Skill, Skill collection, or HTTPS MCP service, or click **Add Skill** /
  **Add tools** directly in the composer popover or Agent/Team editor.
- **Safety limits:**
  - Skills require `SKILL.md` frontmatter (`name`, `description`). Symlinks and
    submodules are rejected. Scripts inside Skills are listed during preview and
    never executed during preview, import, or file checks.
  - Snapshots are immutable and bounded: 4 MiB per file, 32 MiB overall, 1,000
    files per Skill, 10,000 files per source; up to 1,000 Plugins total in the
    global library.
  - GitHub Skills are pinned to the resolved commit and verified against Git
    blob hashes on download. Private GitHub repositories and background updates
    are not supported.
  - MCP credentials are OS-encrypted per Plugin and bound to its connection
    configuration hash (no plaintext fallback). Changing a copied connection
    invalidates its saved credentials.
  - **Connect and check** (HTTP) or **Start and check** (stdio) discovers tools
    without invoking them and closes the connection afterward. On a library card,
    open **More actions** (⋯) to run the check.

### Disabling and removing assigned capabilities

**Disable** stops new calls across Teams and Instant without deleting assignments,
files or credentials. **Enable** makes the capability available on the next Agent
invocation. Deselecting a capability on one Agent affects only that Agent.
**Remove** also clears Team defaults, Agent assignments, template references and
saved MCP credentials. It deletes only cohort's imported Skill copy, never the
source. If a read is in progress, cleanup waits for the last reader. Interrupted
cleanup resumes at startup. Reimporting does not restore old assignments.

An already dispatched operation may finish. Before a new MCP call or Skill read,
cohort checks the current assignment and availability again, including after
approval. A stale call returns a named, non-retryable denial (`executed: false`)
instead of invoking the resource. Disabling and re-enabling does not revive a
pending approval. Previously read instructions and historical results remain.

### Updating and recovering

- Open **Settings > Global > Skills & MCP** and choose **More actions** (⋯) >
  **Update** on a card or **Update all** above the library
  to review version changes, file diffs, or connection updates before applying
  (Agent **Skills** tabs can also update library Skills).
- Updating a Skill replaces only cohort's managed copy, never the original
  source folder. Updating a changed MCP connection clears saved credentials and
  prior approvals for that connection so you re-verify explicitly.
- If an assigned MCP service fails at runtime, cohort displays a collapsed
  recovery card in the discussion distinguishing **Auth** (`401`/`403`) and
  **Check** failures, with inline credential update, re-check, tool disable, or
  service detach actions (scoped to the affected Agent only).

## Importing from existing tools

Open **Settings > Global > Skills & MCP > Import from tools** to discover and copy
portable Skill and MCP definitions from installed tools without modifying their
original configs or executing any commands.

- Start from **Add Skill** or **Add tools** to import only that type. When
  importing for an Agent, check the target name and select items explicitly.
  **Add to library only** skips assignment. Draft selections take effect only
  after saving the Team or creating the Agent.
- **Import Skills** and **Import MCP Servers** show only the corresponding sources.
  Only **Import from tools** in the global library combines both types. New,
  enabled items that need no configuration are preselected for library imports.
  Review the selection before importing. Expand **Details** for full descriptions.
- Sources are grouped by app and scope (**User** or **This repository**).
  Choose a Skill folder or MCP file manually if no matching source appears.
  In chat, **Hide sources** gives the results more room.
- Search names and combine type, source and status filters without rescanning.
  A shared item matches each of its source apps but appears only once. The footer
  counts hidden selections; **Select all shown** affects only visible eligible
  items. **View selected** ignores filters, **Back to results** restores them,
  and **Clear filters** resets the search without changing the selection.
- The library import result lists imported and skipped counts and names servers
  needing configuration. Choose **Configure** to open the credential editor.
  Checking a connection is a separate action; its result appears on the card
  without expanding **Details**.

Supported sources:

| Source                        | Supported portable definitions                                                                                                    |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **Codex**                     | Shared `.agents/skills`, Codex Skills, and `config.toml` MCP servers (`CODEX_HOME` respected)                                     |
| **Claude Code**               | User/repository Skills, cached Plugin Skill components, user/project MCP records, and `.mcp.json` (`CLAUDE_CONFIG_DIR` respected) |
| **GitHub Copilot CLI**        | User/shared/repository Skills, installed Plugin Skill components, and native MCP JSON (`COPILOT_HOME` respected)                  |
| **Cursor**                    | User and repository `.cursor/skills`, shared `.agents/skills`, and `.cursor/mcp.json` (`mcpServers`)                              |
| **GitHub Copilot in VS Code** | User/profile and repository `mcp.json` (including JSONC and explicit input placeholders)                                          |

- Cursor imports local stdio and HTTP servers. Use explicit `env` references instead of `envFile`. OAuth `auth` settings, explicit SSE transports and unsupported variable expressions are reported per server, not executed or silently dropped.
- VS Code discovery reads server definitions from `mcp.json`, not the running
  editor's list of tools. Empty or comment-only files contribute no servers.
  Servers provided only by extensions are not discovered through these files.
- Configured secret values are **not** copied unless you opt in to **Copy
  configured values to encrypted storage**.
- Native hooks, tool-specific agents, dynamic input/secret commands, OAuth
  sessions, and extension code are intentionally not migrated.
- Previews are bounded to 2 MiB per config file, 4 MiB per Skill file, 32 MiB
  combined Skill content, and 1,000 capabilities. Imports save up to 30 items
  at a time from one source. If a source fails, other sources continue and
  successful batches stay in the library. Retry the same preview to skip saved
  items. Agent assignment waits until the selected import completes. Cancellation,
  library-wide validation and rollback failures can stop the whole operation.
- Additional import formats can be added by implementing a
  [ToolSourceAdapter](../src/main/plugins/sources/base.ts) (see
  [Architecture](./architecture.md)).

## Built-in tools

All non-MCP tools, including Team management actions, must follow the
[chat history title standard](ui-guidelines.md#tool-titles-in-chat-history).

| Built-in provider | Implementation and prerequisites                                                                                 |
| ----------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Filesystem**    | Bundled official MCP reference server; known reads default to `auto`, writes to `ask`.                           |
| **Fetch**         | Official `mcp-server-fetch` run via `uvx` (pinned version).                                                      |
| **Git**           | Official `mcp-server-git` run via `uvx` (pinned version).                                                        |
| **GitHub**        | GitHub's official hosted MCP (`https://api.githubcopilot.com/mcp/`), read-only (repository, Issue, PR, Actions). |
| **Shell**         | cohort-owned cancellable shell tool with starting directory, timeout, process-tree cleanup, and paged output.    |

### Prerequisites for optional built-ins

- **Fetch and Git:** Install
  [uv](https://docs.astral.sh/uv/getting-started/installation/) so `uvx` is on
  `PATH` (with Python 3.10+, which `uv` can provision). Pinned MCP packages may
  download on first invocation.
- **GitHub:** Provide `GH_TOKEN` / `GITHUB_TOKEN`, or authenticate GitHub CLI
  via `gh auth login --hostname github.com` (verify with
  `gh auth status --hostname github.com`). Paste any GitHub PR or Issue URL into
  chat so Agents can inspect diffs, comments, reviews, and status checks. The
  built-in GitHub tool is read-only and cannot push, merge, or mutate remote
  resources.

## Permissions and security boundary

Configure default built-in groups and per-tool overrides in **Settings >
Repository > Agent Team > Tool permissions**:

| Mode       | Behavior                                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------- |
| `auto`     | Executes without prompting (default for known read-only built-ins).                               |
| `ask`      | Prompts unless a saved grant or discussion **Allow all** applies; defaults to **This call only**. |
| `ask_once` | Prompts with **This tool / this discussion** suggested as the scope (default for Shell).          |
| `deny`     | Hides and blocks the tool, even under **Allow all**, and revokes matching grants.                 |

- **Approval scopes:** **This call only** (never remembered), **This tool / this
  discussion** (all Agents in the discussion), and **This tool / always in this
  project**. Grants persist locally in application data (never exported with
  Team YAML) and invalidate if a tool's schema or provider identity changes.
- **Manual vs. Allow all:** New discussions start in **Manual**. **Allow all**
  permits enabled tools with any arguments (including newly discovered tools)
  while still enforcing `deny`, Agent-disabled tools, and explicit user
  questions. Team tool/Plugin changes reset **Allow all** back to **Manual**.
- **Tool activity:** Existing permissions no longer add a separate approval
  message for each call. Expand a managed tool row to see its recorded
  authorization source separately from the result. Requests that need your
  decision still appear in the approval queue.
- **Shell grants cover all commands and arguments** within their granted scope.
  Revoke individual grants, reset a discussion, or revoke project-wide grants at
  any time from the permission mode control.
- **Not an OS sandbox:** `cwd` sets a starting directory, not a filesystem or
  network boundary. Shell commands and MCP servers execute with your OS user's
  privileges. Common secret patterns and known saved secret values are redacted
  from tool output, which is defense-in-depth rather than a containment
  guarantee. See [SECURITY.md](../SECURITY.md) and
  [Credential Security](./credential-security.md).

## Tool results and local storage

Text tool output exceeding **12,000 UTF-16 characters** is split into local
pages; Agents fetch subsequent pages via `read_tool_result(resultId, page)`
without rerunning the tool. Stored output is capped at **16 MiB per result** and
**256 MiB per conversation**.

All cohort state lives under a single user-data root (never inside your project
repository), selectable via [Electron bootstrap](../src/main/index.ts) and
[StoragePaths](../src/main/storage/paths.ts):

- **Installed macOS:** `~/Library/Application Support/Cohort/`
- **Installed Windows:** `%APPDATA%\Cohort\`
- **Development (`npm run dev`):** Electron's separate `cohort-desktop` profile
- **Override (all modes):** `COHORT_DATA_DIR`

```text
<dataRoot>/
  settings.yaml                         Appearance, Provider, and Plugin library definitions
  workspace.json                        Version-2 repository index, active scope, and recent folders
  providers/credentials.json            Encrypted Provider credentials
  plugins/
    credentials.json                    Encrypted MCP credentials
    skills/<skillId>/                   Managed imported Skill files
  personal/
    space.json                          Instant assistant settings and ordered session IDs
    tool-grants.json                    Instant-wide tool grants
    sessions/<discussionId>/            Instant history.json, attachments/, tool-grants.json, tool-results/
  repositories/<repoKey>/
    repo.json                           Repository metadata and ordered session IDs
    team.yaml                           The repository's persisted Team definition
    tool-grants.json                    Repository-wide tool grants
    sessions/<discussionId>/            Project history.json, attachments/, tool-grants.json, tool-results/
  scratch/
    personal/<discussionId>/            Isolated Instant scratch & cwd (deleted with chat)
    repositories/<repoKey>/<id>/        Isolated Project session scratch (deleted with chat)
  copilot/                              Native SDK state (not authoritative chat history)
```

To relocate a profile, quit cohort completely from the tray/menu bar, copy the
entire data root, point `COHORT_DATA_DIR` to the new location (keeping it
outside source workspaces), and restart.
