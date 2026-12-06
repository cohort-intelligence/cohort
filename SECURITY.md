# Security Policy

Security and explicit user control are foundational to Cohort. We appreciate
responsible disclosure of vulnerabilities and take every report seriously.

## Reporting a vulnerability

**Please do not report security vulnerabilities through public GitHub issues or
discussions.**

Instead, report vulnerabilities privately through
[GitHub Security Advisories](https://github.com/cohort-intelligence/cohort/security/advisories/new)
(Private Vulnerability Reporting) on this repository.

Please include as much of the following as possible:

- Affected Cohort version, OS, and architecture
- Affected component (e.g., IPC bridge, credential storage, harness adapter,
  MCP/Skill import, permissions, packaging)
- Clear reproduction steps or proof of concept
- Potential security impact

We aim to acknowledge reports within **3 business days** and provide an initial
assessment and remediation plan promptly.

## Security model and explicit boundaries

Understanding what Cohort protects—and what it intentionally does **not**
claim—helps users configure permissions safely.

### What Cohort protects

- **Renderer isolation:** Electron windows run with `sandbox: true`,
  `contextIsolation: true`, `nodeIntegration: false`, and `webSecurity: true`
  ([src/main/index.ts](./src/main/index.ts)). Native operations flow through a
  typed preload bridge validated on the main process.
- **OS-backed secret storage:** Custom Provider environment variables and MCP
  credentials are encrypted at rest with Electron `safeStorage` (Windows DPAPI
  / macOS Keychain) using versioned, context-bound envelopes with **no
  plaintext fallback**. Secrets are write-only and never returned to the
  renderer, Team YAML, or exports.
- **Isolated harness child environments:** Custom connections launch child
  processes from a narrow allowlist with reserved executable/config/policy
  variables blocked.
- **Managed tool authorization:** Project tools and MCP calls route through
  Cohort's shared permission runtime (`auto`, `ask`, `ask_once`, `deny`).
  Importing or selecting a Skill or MCP service never executes code or grants
  permissions.
- **Defense-in-depth redaction:** Common secret patterns and known saved secret
  values are redacted from tool output and logs.
- **Local-first storage:** No telemetry or analytics; discussions and
  credentials stay on your machine.

For full implementation invariants, see
[docs/credential-security.md](./docs/credential-security.md).

### What Cohort is NOT (important limitations)

- **Not an OS sandbox:** Tool permissions control whether a tool is invoked,
  not OS-level containment. `cwd` sets a starting directory rather than a
  filesystem or network boundary. Authorized Shell commands, filesystem writes,
  and MCP servers execute with your OS user's privileges and may access files,
  credentials, or network services outside the open project directory.
- **Shell grants are broad:** Approving `builtin/shell` for a discussion or
  project allows subsequent shell commands with any arguments in that scope.
- **Redaction is best-effort:** Output redaction helps prevent accidental leaks
  but cannot guarantee that arbitrary command output contains no sensitive data.
- **Untrusted content:** External web pages, GitHub issues/PRs, Skill files,
  and MCP tool outputs are untrusted data. Review Skills and MCP servers before
  enabling them.
