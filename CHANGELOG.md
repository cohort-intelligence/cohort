# Changelog

All notable changes to cohort will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

<!-- Add user-facing changes under this section. Run `npm run release:prepare -- <version>` to cut a release. -->

### Added

- Project Teams now support up to 20 Agents, including the Coordinator.
- Empty Agent Libraries receive six editable templates once, including on upgrade.
  Existing templates stay unchanged and later deletions are respected.
  New project Coordinators plan and delegate work
  based on available teammates rather than requiring specific roles.
- Follow direct replies in one discussion, address a teammate with `@` or
  **Reply**, and manage members, models, Skills and MCP from the header.
- Agents can ask a teammate for read-only advice and try one other teammate
  if the first is busy, without queuing or interrupting work.
- Choose a longer context window per Agent in chat or Team settings for
  supported GitHub Copilot, Claude Code and Codex models. The Coordinator can
  also request long context for a teammate when needed.
- Disable or remove assigned Skills and MCP servers from the global library
  without stopping active Agents. Calls already running can finish, and new
  calls explain why the capability is unavailable.
- Save teammates to **Agent Library** and reuse independent copies across
  projects. Ask the Coordinator to reuse a template or prepare a save preview.
  Creating a project teammate never adds it to the library automatically.
- Search, filter, select or clear matching Skills and MCP services when
  configuring Agents and templates. Use **Selected only** to review choices.
- Import Cursor Skills and MCP servers from user and repository settings
  through **Skills & MCP > Import from tools**.
- Preview floating surface transparency on a miniature chat as you adjust
  the slider in **Settings > Appearance**.
- Find imports by app and scope, search by name, and filter by source and
  status without losing selections. Review hidden selections before importing.
- Manage Skills and MCP servers in separate tabs under **Skills & MCP**.
  **Manage library** opens the matching tab from chat.
- Import Skills or MCP servers separately from their respective setup dialogs.
  Agent imports start with no items selected. Global imports show selections
  across filters and link to credential setup for servers that need it.
- In Git Diffs, use Ctrl/Cmd+click or Shift+click to select files and right-click
  to stage, unstage or discard changes together. Discard keeps staged edits and
  moves untracked files to the system trash after confirmation.

### Changed

- View or copy the active configuration file path and reload Global or Repository
  settings directly from the Settings header.
- The cohort logo now has a wider, straight cut that stays visible in small
  app and tray icons.
- Scan Skills and MCP servers in compact global library cards. Open **More
  actions** (⋯) to check an MCP connection, update, disable, enable or remove
  an item. **Details** stays alongside the menu.
- Define Agents by their instructions and capabilities instead of selecting
  a role. Existing Teams keep their designated Coordinator.
- Chat history shows readable actions such as **Update Agent** instead of
  internal tool names for non-MCP tools. Expand a call to see its original ID.
- Recent projects now show the last known branch and open directly in chat.
  Each worktree remembers its selected discussion while sharing the repository's
  Team and discussion history.
- New Claude Code connections use the API key or Bearer token you enter under
  **Environment variables**, without a separate authentication selector.

### Fixed

- A failed Skill or MCP source no longer prevents other sources from saving.
  Retry skips entries already saved to the library.
- VS Code MCP discovery no longer reports empty or comment-only configuration
  files as invalid JSONC.

## [0.0.5] - 2026-12-28

### Added

- Local image thumbnails in conversations now show filenames. Zoom with the
  mouse wheel or trackpad, drag to pan, and use the arrows to browse images
  without leaving the Workbench preview.
- Cursor (Preview) is available in Instant and Project. Sign in through the
  browser or save a Cursor API key, then choose a model for your Agent.
  Project turns discover `AGENTS.md` and Cursor rules automatically. Cursor
  uses cohort permissions for project tools and MCP calls.

### Changed

- The chat model picker now shows **Connect to load models** below a disconnected
  account. Trying to send opens the picker and keeps your draft for later.
- When an Agent starts its next reply, completed tool calls and reasoning
  summaries fold into one expandable row. A blank final reasoning event no
  longer clears a streamed summary.
- Tool summaries place the expand arrow next to the action or status instead of
  repeating the current Agent's name. Expand a tool call to see who ran it.
- Chat shows the purpose of a shell command on up to two lines, followed by
  a short inline command preview. File edits show a readable action and path.
- The message box gives short drafts more room on larger screens while keeping
  the Send button in place. It stays compact in narrow or short windows.
- Codex and Claude Code now use cohort-specific sign-ins, like Google Gemini.
  Signing out of cohort does not sign out your CLI or browser.

### Fixed

- For GitHub Copilot, **Connect** uses an existing Copilot CLI or `gh` login.
  **Disconnect** takes effect without a confirmation dialog and leaves your CLI
  signed in. Checking accounts does not connect Copilot on its own.
- Tool calls already permitted by **Allow all**, saved grants, or a configured
  Auto rule no longer add an approval message to the conversation. Expand the
  tool row to see the recorded authorization source and the actual result.

## [0.0.4] - 2026-12-21

### Added

- Fenced `mermaid` blocks in Instant and Project chats render locally after the
  reply finishes, without loading external assets. Switch between **Diagram**
  and **Source**, or copy the original Mermaid text from either view. If a
  diagram cannot render, its source stays visible.
- In Project discussions, GitHub Copilot, Claude Code, Codex, and Google Gemini
  (Antigravity) discover repository instructions such as `AGENTS.md` or
  `CLAUDE.md` according to each Harness's native rules. This does not apply to
  Instant or change tool approvals.
- Right-click files or groups in **Git Diffs** to stage or unstage them without
  losing the current diff or commit draft. Commits still include only staged
  changes.
- **Pull** and **Push** stay available in the **Git Diffs** header and show the
  last known upstream counts when available. Pull fetches and only fast-forwards;
  it stops if history has diverged or local changes would be overwritten. Use
  **Push** to publish a branch or send later commits. cohort uses the destination
  Git selects, or asks you to choose a remote when Git has no default.
- **Git Diffs** offers recovery for locked indexes, stale views, and rejected
  pushes. Use **Check remote** to verify an unconfirmed push without resending it.

### Changed

- Web links in chat use colored text and underlines and still ask before opening
  an external page. Agents are prompted to link GitHub PR references when their
  full HTTPS addresses are already available.
- Embedded HTTPS Markdown images render inline in chat without a separate
  **Load image** control. Regular links to remote images stay links.
- Chat tool activity shows actions, targets, and status, including service and
  tool names for MCP calls. Adjacent completed reads from the same Agent run
  can share a collapsed group. Expand a call to inspect its original tool name,
  arguments, and result.
- Tool and Skill rows use smaller, regular-weight titles. A single successful
  step no longer shows a separate completion summary, and file reads show
  **Read file** with a path when available.
- In **Git Diffs**, **Refresh Git Diffs** only reloads the local view. **Pull**
  handles remote updates without a separate Fetch control. Open the branch
  picker by click or keyboard rather than from a right-click menu.
- The source workspace dialog gives **Choose workspace**, **New branch**, and
  **New worktree** equal space. It removes the generic checkout explanation
  but keeps actionable warnings. The **Starts at** label now matches the
  other **New branch** field labels.
- `npm run pack:win-x64` and `npm run pack:mac` build and verify artifacts
  without replacing the installed app. Pass `-- --install` to update the
  local installation too. The `--no-install` flag has been removed.

### Fixed

- You can save a replacement model from the chat composer even if another Agent
  still uses the retired model. Other Agents keep their selections.
- Images in the current discussion's scratch folder show thumbnails, like images
  in the selected workspace. Open other local images directly in Workbench by
  click or keyboard, without a project-folder restriction or a second
  confirmation. These files are loaded only when opened.

## [0.0.3] - 2026-12-18

### Added

- Chat shows centered, responsive thumbnails for local and HTTPS links to PNG,
  JPEG, and WebP images. Open a thumbnail to view the original in Workbench
  with **Fit**, **Fit width**, or **100%**. Remote images load only on request.
- Preview transparency changes for the composer, approval cards, and slash
  command menu as you adjust the slider in
  **Settings → Global → Appearance → Floating surfaces**.

### Changed

- Approval questions show choices directly instead of in a dropdown. Custom
  answers are retained when switching options or retrying a failed submission.
- Conversation history and its scrollbar stop above the composer. Edge fades
  appear only where there is more to scroll, and the slash command menu opens
  above the composer without shifting the history.

### Fixed

- Commits and branch switches in the same working directory no longer stop
  active Agent runs, invalidate pending approvals, or reset discussion context.
- Refreshing **Git Diffs** also updates the branch picker, changed-file count,
  and **Files** pane. Edits to unrelated files no longer interrupt the
  selected diff preview.
- The Workbench add-tool button stays beside the tabs, and expand and hide
  controls stay right-aligned, even in narrow panes.
- The desktop app, release titles, and downloadable installers now use the
  lowercase product name **cohort**.

## [0.0.2] - 2026-12-14

### Added

- **Settings → Global → About** shows the app version, offers one-click copying
  of build and runtime diagnostics, and links to the repository. Check for
  updates from GitHub Releases to see release notes and links to compatible
  installers and SHA-256 checksums when available.
- Update checks run silently at startup by default. When an update is
  available, a dot appears on the sidebar Settings button and the About tab.
  Turn off **Check for updates on startup** in About or set
  `COHORT_DISABLE_UPDATE_CHECK=1`.
- Conversation code blocks now support syntax highlighting and one-click
  copying.

### Changed

- The conversation composer now floats over the timeline with a translucent
  background.

### Fixed

- Faster, more reliable cleanup of leftover child processes on Windows.

## [0.0.1] - 2026-12-10

### Added

- Desktop coding workspace built with Electron, React, and TypeScript for
  Windows and macOS with System, Light, and Dark monochrome themes.
- **Project** and **Instant** modes with isolated local history, attachments,
  and per-session scratch directories.
- Multi-Agent Teams driven by a Coordinator supporting autonomous teammate
  setup, meetings, delegation, and cross-model review.
- Unified Harness adapters for **Codex**, **Claude Code**, **Google Gemini**
  (Antigravity ACP), and **GitHub Copilot**, plus custom connections (including
  Ollama and compatible Responses/Messages/Chat endpoints).
- Shared Global Plugins library for **Skills** and **MCP** services with
  bounded previews, commit-pinned GitHub imports, updates, recovery cards, and
  portable import from Codex, Claude Code, Copilot CLI, and VS Code.
- Managed built-in tools (**Filesystem**, **Fetch**, **Git**, read-only
  **GitHub**, **Shell**) with per-tool permission policies (`auto`, `ask`,
  `ask_once`, `deny`) and scoped approvals.
- Integrated **Files**, **Terminal** (`node-pty` / `xterm.js`), and **Git
  Diffs** workbench with persistent branch and worktree navigation.
- Built-in slash commands (`/compact`, `/review`, `/new`, `/model`,
  `/permissions`, `/diff`, and `/<skill-name>`).
- OS-backed secret encryption (`safeStorage` via Windows DPAPI and macOS
  Keychain) with bound v1 envelopes and isolated harness child environments.
- Opt-in multi-agent evaluation runner (`npm run eval`) comparing `single`,
  `team`, and `cross-review` schemes.
- Licensed under the Apache License, Version 2.0.

[Unreleased]: https://github.com/cohort-intelligence/cohort/compare/v0.0.5...HEAD
[0.0.5]: https://github.com/cohort-intelligence/cohort/compare/v0.0.4...v0.0.5
[0.0.4]: https://github.com/cohort-intelligence/cohort/compare/v0.0.3...v0.0.4
[0.0.3]: https://github.com/cohort-intelligence/cohort/compare/v0.0.2...v0.0.3
[0.0.2]: https://github.com/cohort-intelligence/cohort/compare/v0.0.1...v0.0.2
[0.0.1]: https://github.com/cohort-intelligence/cohort/releases/tag/v0.0.1
