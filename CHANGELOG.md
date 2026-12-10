# Changelog

All notable changes to Cohort will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

<!-- Add user-facing changes under this section. Run `npm run release:prepare -- <version>` to cut a release. -->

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
- Cohort-owned slash commands (`/compact`, `/review`, `/new`, `/model`,
  `/permissions`, `/diff`, and `/<skill-name>`).
- OS-backed secret encryption (`safeStorage` via Windows DPAPI and macOS
  Keychain) with bound v1 envelopes and isolated harness child environments.
- Opt-in multi-agent evaluation runner (`npm run eval`) comparing `single`,
  `team`, and `cross-review` schemes.
- Licensed under the Apache License, Version 2.0.

[Unreleased]: https://github.com/cohort-intelligence/cohort/compare/v0.0.1...HEAD
[0.0.1]: https://github.com/cohort-intelligence/cohort/releases/tag/v0.0.1
