<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./design/brand-options/cohort/identity/wordmark-inverse.svg" />
    <img src="./resources/branding/wordmark.svg" alt="cohort" width="220" />
  </picture>

  <p>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-blue.svg" alt="License: Apache-2.0" /></a>
    <img src="https://img.shields.io/badge/Node-%3E%3D24.18-339933.svg" alt="Node.js >= 24.18" />
    <img src="https://img.shields.io/badge/Platforms-macOS%20%7C%20Windows-lightgrey.svg" alt="Platforms: macOS and Windows" />
  </p>

  <h2>One desktop workspace for multi-agent teams.</h2>

  <p>
    Open source and local-first. Mix official accounts and custom env-var
    connections so focused agents implement, review, and verify changes side by
    side on your machine.
  </p>

  <p>
    <a href="#quick-start"><strong>Quick Start</strong></a> &nbsp;·&nbsp;
    <a href="./docs/user-guide.md"><strong>User Guide</strong></a> &nbsp;·&nbsp;
    <a href="./docs/architecture.md"><strong>Architecture</strong></a> &nbsp;·&nbsp;
    <a href="./SECURITY.md"><strong>Security</strong></a>
  </p>
</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/hero-dark.png" />
    <img src="./docs/assets/hero-light.png" alt="cohort desktop workspace showing image attachments in conversation, multi-agent delegation to Implementer and Reviewer, branch selector, and side-by-side Git Diffs" width="100%" />
  </picture>
</p>

## Why cohort

- 🤖 **Built for multi-agent collaboration:** Coordinate specialized teammates
  (Coordinator, Implementer, Reviewer, Researcher) in one project—delegating
  implementation, independent cross-model review, and team discussions with
  clickable handoffs.
- 🔌 **No vendor lock-in:** Mix official accounts and multiple isolated env-var
  connections side by side—for example, implement with GitHub Copilot and review
  with Claude Code.
- 🧹 **Zero repo clutter:** Team configs, discussion histories, and OS-encrypted
  secrets stay in local app data—never written into your repositories.
- 🧩 **Reuse your existing setup:** Import Skills and MCP servers from local
  Claude Code, Codex, Copilot CLI, Cursor, and VS Code configs via read-only preview
  without copying secrets.
- 🌿 **Worktree-native Workbench:** Switch branches or Git worktrees from the
  header without interrupting discussions or terminals, and inspect, stage, and
  commit diffs side by side.

## Features

### Agent Teams & Cross-Model Review

Give **Coordinator** a goal to delegate across focused teammates—implementing
with GitHub Copilot, reviewing with Claude Code—with clickable handoffs and live
per-agent model switching. ([User Guide →](./docs/user-guide.md))

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/demo-multi-agent-dark.gif" />
    <img src="./docs/assets/demo-multi-agent-light.gif" alt="Coordinator delegates to GitHub Copilot and Claude Code, switches live models per agent, and reviews Git Diffs side by side" width="100%" />
  </picture>
</p>

### Official Accounts & Multi-Instance Env Providers

Use official accounts or launch multiple isolated **environment-variable**
connections side by side. Built-in **Quick fill** presets and env shorthands
cover major vendors—Ollama, DeepSeek, Zhipu GLM, MiniMax, Kimi, and Alibaba
Bailian. ([Providers & Harnesses →](./docs/providers.md))

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/demo-providers-dark.gif" />
    <img src="./docs/assets/demo-providers-light.gif" alt="Official built-in accounts alongside multiple custom environment-variable connections and Quick fill presets for major vendors" width="100%" />
  </picture>
</p>

### Skills, MCP, and Explicit Tool Control

Import local Skills and MCP servers from existing tools with read-only previews,
assign them per agent, and approve sensitive actions with scoped grants.
([Plugins, Tools & Permissions →](./docs/plugins-and-tools.md))

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/demo-plugins-approvals-dark.gif" />
    <img src="./docs/assets/demo-plugins-approvals-light.gif" alt="Import Skills and MCP servers from existing tools, toggle per-agent capabilities, open slash commands, and approve Shell commands with scoped grants" width="100%" />
  </picture>
</p>

### Also in the Box

- **Worktree-first Git:** Switch branches or worktrees from the header without
  dropping discussions or terminals.
- **Integrated Workbench:** Browse **Files**, run **Terminals**, and
  stage/commit in **Git Diffs** side by side.
- **Project & Instant modes:** Multi-agent project workspaces plus quick
  single-assistant **Instant** chats.
- **Uniform `/` commands:** `/compact`, `/review`, `/diff`, `/model`,
  `/permissions`, `/new`, `/stop`, and `/<skill-slug>` across every harness.
- **Native monochrome chrome:** System, Light, and Dark themes with menu bar /
  system tray persistence.

---

## Supported Harnesses & Providers

**Harnesses**

<p>
  <kbd><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/icons/codex-dark.png" /><img src="./docs/assets/icons/codex-light.png" alt="Codex" width="15" valign="middle" /></picture> Codex</kbd> &nbsp;
  <kbd><img src="./src/renderer/providers/account-logos/claude-code.png" alt="Claude Code" width="15" valign="middle" /> Claude Code</kbd> &nbsp;
  <kbd><img src="./src/renderer/providers/account-logos/gemini.png" alt="Google Gemini" width="15" valign="middle" /> Google Gemini</kbd> &nbsp;
  <kbd><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/icons/github-copilot-dark.svg" /><img src="./docs/assets/icons/github-copilot-light.svg" alt="GitHub Copilot" width="15" valign="middle" /></picture> GitHub Copilot</kbd>
</p>

**Providers**

- **Official accounts:** Codex, Claude Code, Google Gemini, GitHub Copilot
- **Preview:** [Cursor](./docs/providers.md#setting-up-cursor-preview) with browser sign-in or an API key
- **Quick-fill presets:**
  <kbd><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/icons/ollama-dark.svg" /><img src="./docs/assets/icons/ollama-light.svg" alt="Ollama" width="15" valign="middle" /></picture> Ollama</kbd> &nbsp;
  <kbd><img src="./src/renderer/providers/vendor-logos/deepseek.svg" alt="DeepSeek" width="15" valign="middle" /> DeepSeek</kbd> &nbsp;
  <kbd><img src="./src/renderer/providers/vendor-logos/zhipu.svg" alt="Zhipu GLM" width="15" valign="middle" /> Zhipu GLM</kbd> &nbsp;
  <kbd><img src="./src/renderer/providers/vendor-logos/minimax.svg" alt="MiniMax" width="15" valign="middle" /> MiniMax</kbd> &nbsp;
  <kbd><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/assets/icons/kimi-dark.svg" /><img src="./docs/assets/icons/kimi-light.svg" alt="Kimi (Moonshot)" width="15" valign="middle" /></picture> Kimi (Moonshot)</kbd> &nbsp;
  <kbd><img src="./src/renderer/providers/vendor-logos/bailian.svg" alt="Alibaba Bailian" width="15" valign="middle" /> Alibaba Bailian</kbd>
- **Custom env connections:** Launch multiple isolated connections side by side
  with OS-encrypted environment variables.

Model pickers always load each connection's live catalogue—no manual model IDs
or silent fallbacks. See [docs/providers.md](./docs/providers.md) for setup
details and the
[Provider support standard](./docs/providers.md#provider-support-standard).

## Quick Start

### Prerequisites

- **Node.js >= 24.18** with `npm` and **Git**
- At least one signed-in official account or custom env / local **Ollama**
  connection
- Optional: [uv](https://docs.astral.sh/uv/getting-started/installation/) for
  built-in `Git` and `Fetch` MCP servers; `gh` CLI (or `GH_TOKEN`) for read-only
  GitHub PR/Issue tools

### Run from source

```sh
npm ci
npm run dev
```

`npm run dev` prepares the pinned Electron runtime, checks native `node-pty`
compatibility, and launches cohort using an isolated `cohort-desktop`
development profile.

### Package a desktop build

Build and verify a standalone desktop package under `dist/releases/` without
changing the installed app:

```sh
# macOS (native architecture: arm64 or x64)
npm run pack:mac

# Windows (x64)
npm run pack:win-x64
```

Append `-- --install` to also update the per-user installation. The installed
app's user-data profile is isolated from `npm run dev`. Local builds are unsigned
on Windows and ad-hoc signed on macOS; see [docs/packaging.md](./docs/packaging.md) and
[docs/packaging-macos.md](./docs/packaging-macos.md) for details.

### First 60 seconds

1. Open **Settings → Global → Providers** and click **Check accounts** to reuse
   existing CLI logins—or click **New custom connection** and pick a **Quick
   fill** preset.
2. Open any local Git repository (or switch to **Instant** for a scratch chat).
3. Describe a task to **Coordinator**, watch teammates implement and review, and
   open **Git Diffs** on the right to inspect, stage, and commit locally.

## Security & Privacy

- **Local-first, zero telemetry:** Discussions, Team YAML, and execution
  evidence live under application user-data (`%APPDATA%\Cohort\` on Windows,
  `~/Library/Application Support/Cohort/` on macOS)—never written into your
  repositories.
- **OS-encrypted secrets:** Provider environment variables and MCP credentials
  are encrypted with Electron `safeStorage` using versioned, context-bound
  envelopes and fail closed when OS encryption is unavailable.
- **Honest security boundary:** Electron renderers run sandboxed with
  `contextIsolation: true` and `nodeIntegration: false`, and all Agent tools
  flow through explicit permission rules. However, authorized Shell commands,
  filesystem operations, and MCP servers run with your OS user's privileges and
  are **not an OS sandbox**.

Read [SECURITY.md](./SECURITY.md) and
[docs/credential-security.md](./docs/credential-security.md) for the full threat
model and vulnerability reporting instructions.

## FAQ

<details>
<summary><strong>Does cohort require a subscription, relay server, or account?</strong></summary>

No. cohort is open source and runs entirely on your machine. Bring your existing
official CLI accounts (Codex, Claude Code, Google Gemini, GitHub Copilot), use
Cursor browser sign-in (preview), run Ollama locally, or connect with your own
API credentials.

</details>

<details>
<summary><strong>Does cohort write configuration files into my Git repositories?</strong></summary>

No. Team YAML, discussion histories, tool grants, and encrypted credentials are
all stored under application user-data (`~/Library/Application Support/Cohort/`
on macOS, `%APPDATA%\Cohort\` on Windows).

</details>

<details>
<summary><strong>Are Agent tool calls isolated in an OS sandbox?</strong></summary>

No. All managed tools and MCP calls go through cohort's permission and approval
runtime, and sensitive operations ask for scoped approval by default—but once
approved, Shell commands, file operations, and MCP servers run with your OS
user's privileges. See [SECURITY.md](./SECURITY.md).

</details>

<details>
<summary><strong>Which platforms are supported?</strong></summary>

macOS (Apple Silicon and Intel) and Windows (x64) are supported. Linux desktop
packaging is not currently provided.

</details>

## For Contributors

cohort separates Electron orchestration from SDK adapters and React views. Only
the runtime factory selects concrete harness adapters; every managed tool and
MCP call passes through a single permission-enforced runtime. Read
[CONTRIBUTING.md](./CONTRIBUTING.md), [docs/architecture.md](./docs/architecture.md),
and [AGENTS.md](./AGENTS.md) before opening a pull request.

<details>
<summary><strong>Architecture overview &amp; development commands</strong></summary>

#### Common commands

| Task                                 | Command                  |
| ------------------------------------ | ------------------------ |
| Type check                           | `npm run typecheck`      |
| Unit & integration tests             | `npm test`               |
| Packaging pipeline tests             | `npm run test:packaging` |
| Production bundle build              | `npm run build`          |
| Electron desktop E2E (after `build`) | `npm run test:desktop`   |
| Format check (Prettier)              | `npm run format:check`   |

Desktop E2E tests hide app windows by default. To watch them run, use
`npm run test:desktop -- --headed`.

#### Architecture layers

| Layer                      | Location                                                                     | Responsibility                                                                   |
| -------------------------- | ---------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Runtime contracts          | [src/main/agents/runtime/interfaces/](./src/main/agents/runtime/interfaces/) | SDK-independent request, result, event, tool, permission, and cancellation types |
| Harness adapters           | [src/main/agents/adapters/](./src/main/agents/adapters/)                     | Codex, Claude Code, Gemini, Copilot and Cursor (preview) integrations            |
| Runtime factory            | [src/main/agents/runtime-factory.ts](./src/main/agents/runtime-factory.ts)   | Backend selection and shared execution/tool composition                          |
| Managed tool runtime       | [src/main/tools/](./src/main/tools/)                                         | Shared permissions, MCP connections, Shell, grants, redaction, and output paging |
| Application host tools     | [src/main/agents/tools/](./src/main/agents/tools/)                           | Source evidence, project checks, autonomous Team setup, meetings, and delegation |
| Preload & shared contracts | [src/preload/](./src/preload/), [src/shared/](./src/shared/)                 | Typed IPC bridge and Zod-validated domain schemas                                |
| Desktop UI                 | [src/renderer/](./src/renderer/)                                             | React views, conversation timeline, Workbench, and monochrome theme tokens       |

</details>

## Documentation

| Guide                                                       | Topics                                                                                                                     |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| [User Guide](./docs/user-guide.md)                          | Instant vs. Project modes, Agent Teams, Workbench (Files / Terminal / Git Diffs), worktrees, approvals, Settings           |
| [Providers & Harnesses](./docs/providers.md)                | Built-in accounts, Gemini Antigravity setup, custom connections, Ollama, Quick fill presets                                |
| [Plugins, Tools & Permissions](./docs/plugins-and-tools.md) | Skills, MCP services, Import from tools, built-in tools, approval scopes, local storage layout                             |
| [Architecture](./docs/architecture.md)                      | Layer boundaries, harness adapter internals, state ownership, test architecture                                            |
| [Credential Security](./docs/credential-security.md)        | `safeStorage` envelopes, child-env isolation, redaction, recovery invariants                                               |
| [Packaging & Distribution](./docs/packaging.md)             | Windows and macOS packaging pipeline, data isolation, code-signing requirements ([macOS guide](./docs/packaging-macos.md)) |
| [Releasing](./docs/releasing.md)                            | Release preparation, manual GitHub Actions release workflow, preview builds, and tag protection                            |
| [Evaluation & Smoke Checks](./docs/evaluation.md)           | Opt-in live SDK and provider verification checks                                                                           |
| [Agent Development Guide](./AGENTS.md)                      | Repository-wide rules and what to read before changing a domain                                                            |
| [UI Guidelines](./docs/ui-guidelines.md)                    | Desktop design, layout, interaction and accessibility conventions                                                          |

See [CHANGELOG.md](./CHANGELOG.md) for recent changes and
[CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md) for community guidelines.

## License

cohort is licensed under the [Apache License, Version 2.0](./LICENSE). See
[NOTICE](./NOTICE) for attribution notices.

Third-party dependencies, bundled runtimes, and vendor marks remain subject to
their respective licenses and terms; see
[THIRD_PARTY_NOTICES.txt](./THIRD_PARTY_NOTICES.txt). cohort is an independent
project and is not affiliated with or endorsed by Anthropic, GitHub, Google,
Microsoft, or OpenAI.
