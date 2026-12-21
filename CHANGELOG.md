# Changelog

All notable changes to cohort will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

<!-- Add user-facing changes under this section. Run `npm run release:prepare -- <version>` to cut a release. -->

### Added

- Instant and Project chats render Mermaid diagrams locally after the reply
  finishes. Switch to **Source** to see or copy the original text.
- In Project discussions, each Harness discovers instructions such as
  `AGENTS.md` using its own native rules.
- Right-click files and groups in **Git Diffs** to stage or unstage them. Use
  **Push** with or without an upstream. It sends directly when Git selects a
  remote and prompts for one otherwise. The panel offers recovery for locked
  indexes, rejected pushes, and unconfirmed remote updates.
- The **Git Diffs** header keeps **Pull** and **Push** available and shows known commit counts.
  Refresh reloads the local view without contacting the remote. Pull fetches and
  only fast-forwards, stopping before overwriting local changes.

### Changed

- Web links in chat are easier to spot with colored text and underlines.
  Agents are prompted to link GitHub PR references when their full HTTPS
  addresses are already available.
- Chat tool calls show the action and target first. Related reads can share a
  group, and expanding a call reveals its tool name, arguments, and result.
- Desktop packaging no longer replaces the installed app by default. Append
  `-- --install` to the Windows or macOS packaging command to also install it.
- The source workspace dialog gives all three actions equal space, removes the
  generic checkout explanation, and keeps warnings that need your attention.
  In **New branch**, the starting commit text now matches the field labels.
- Embedded HTTPS images render inline in chat without a separate preview control.
  Regular links to remote images stay links.
- Chat tool and Skill titles use smaller, regular-weight text. A single
  successful step no longer shows a separate completion summary, and file reads
  show **Read file** with a path when available.

### Fixed

- You can save a replacement model from the chat composer even if another Agent
  still uses a retired model.
- Chat thumbnails include images saved in the current discussion's scratch
  folder. Click other local image links to open them in Workbench without a
  project-folder restriction or an extra confirmation.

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

[Unreleased]: https://github.com/cohort-intelligence/cohort/compare/v0.0.3...HEAD
[0.0.3]: https://github.com/cohort-intelligence/cohort/compare/v0.0.2...v0.0.3
[0.0.2]: https://github.com/cohort-intelligence/cohort/compare/v0.0.1...v0.0.2
[0.0.1]: https://github.com/cohort-intelligence/cohort/releases/tag/v0.0.1
