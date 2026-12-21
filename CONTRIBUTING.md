# Contributing to cohort

Thank you for your interest in contributing to cohort! Whether you are fixing a
bug, improving documentation, adding a tool-import adapter, or refining the
desktop UI, this guide will help you get started smoothly.

## Before you start

- Check existing issues and discussions to avoid duplicate work.
- For significant changes (new Providers/Harnesses, architectural changes, or
  UI workflow changes), open an issue or discussion first to align on design.
- Review cohort's architecture and durable conventions in
  [docs/architecture.md](./docs/architecture.md) and [AGENTS.md](./AGENTS.md).

### Project non-goals

Keeping cohort focused and calm is an explicit design choice. Contributions that
conflict with these boundaries will generally not be accepted:

- **Not a full IDE:** cohort's Files pane is intentionally read-only; no
  embedded code editor (e.g., Monaco) or language server host.
- **Not a project-side config system:** Team definitions and settings belong in
  application user-data, never written into target repositories.
- **Not a free-text model picker:** Model menus always reflect the selected
  Provider connection's real catalogue—never invent model lists or accept
  arbitrary model strings as a fallback.
- **Not a bypass around managed tool permissions:** Harness adapters must route
  project tools and MCP calls through cohort's shared `ToolAgentRuntime`, not
  enable unmanaged native file/shell/MCP paths.

## Development setup

### Prerequisites

- **Node.js >= 24.18** with `npm`
- **Git**
- Optional: [uv](https://docs.astral.sh/uv/getting-started/installation/) (for
  built-in `Git` and `Fetch` MCP servers) and `gh` CLI (for read-only GitHub
  PR/Issue tools)

### Install and run

```sh
npm ci
npm run dev
```

`npm run dev` prepares the pinned Electron runtime, verifies `node-pty` under
Electron, and starts the desktop app using an isolated `cohort-desktop`
development profile (separate from installed builds). You can also set
`COHORT_DATA_DIR` to test with a disposable profile.

## Validation and tests

All tests and fixtures live under [test/](./test/), mirroring production
domains under [src/](./src/).

| Check                                | Command                                        |
| ------------------------------------ | ---------------------------------------------- |
| Type checking                        | `npm run typecheck`                            |
| Unit & integration tests             | `npm test` (or `npm test -- <path-or-filter>`) |
| Production bundle build              | `npm run build`                                |
| Desktop Electron E2E (after `build`) | `npm run test:desktop`                         |
| Packaging pipeline tests             | `npm run test:packaging`                       |
| Changelog & version sync check       | `npm run check:changelog`                      |
| Code formatting check                | `npm run format:check`                         |
| Code formatting (Prettier)           | `npm run format`                               |

- On Windows, Playwright file filters are regular expressions (e.g.,
  `npm run test:desktop -- "reading[.]desktop[.]spec[.]ts"`).
- Desktop tests run real Electron windows without showing them by default.
  Use `npm run test:desktop -- --headed` to show the windows while debugging.
  Playwright screenshots are available in either mode. Assertions about native
  Windows title-bar insets require headed mode.
- The desktop test runner sets `COHORT_SKIP_QUIT_CONFIRMATION=1` to skip the
  active-work quit confirmation for instances using a test `COHORT_DATA_DIR`.
  The shared workspace fixture also accepts that specific confirmation on each
  launch of an older build. Quitting still stops active work and saves state normally.
- Offline tests must never require live API keys, real user profiles, or public
  network access. Live checks under `test/smoke/` and `npm run eval` are
  opt-in.
- Architecture boundary tests in [test/architecture.test.ts](./test/architecture.test.ts)
  enforce layer isolation (main / preload / renderer / shared) and SDK adapter
  boundaries.

## Pull request guidelines

1. Keep PRs focused on a single bug fix, feature, or refactor.
2. Add focused tests covering new or fixed behavior (including edge cases).
3. Update relevant documentation under [docs/](./docs/) or [README.md](./README.md)
   when user-facing behavior changes.
4. For UI changes, verify both **Light** and **Dark** themes, narrow window
   widths, keyboard/focus behavior, and attach before/after screenshots to your
   PR description.
5. Format changed files with Prettier (`npm run format`) without unrelated
   formatting churn.
6. Ensure `npm run typecheck`, relevant `npm test` suites, and `npm run build`
   (plus relevant desktop specs for UI/IPC changes) pass before requesting
   review.

For cutting a versioned release or running branch preview builds, see
[docs/releasing.md](./docs/releasing.md).

## Licensing of contributions

By submitting a pull request or other contribution to cohort, you agree that
your contribution will be licensed under the
[Apache License, Version 2.0](./LICENSE), as stated in Section 5 of the
license.

## Code of Conduct

All participants are expected to follow the
[Code of Conduct](./CODE_OF_CONDUCT.md).
