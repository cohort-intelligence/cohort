# Cursor Agent (Preview)

Cursor is the fifth independent Harness. Each invocation uses one
[registered adapter](../src/main/agents/runtime-factory.ts).

```text
Record<HarnessKind, AgentRuntime>
├── codex        → CodexAdapter
├── claude-code  → ClaudeAdapter
├── gemini       → GeminiAdapter
├── copilot      → CopilotAdapter
└── cursor       → CursorAdapter
```

The built-in `cursor` account and each saved `cursor-api` connection
[resolve](../src/shared/provider-runtime.ts) to `CursorAdapter`. Agents
choose a Provider connection and one of its listed models. Standard
[routing](../src/main/agents/routed-runtime.ts) handles connection identity,
cancellation and shutdown. See [setup](./providers.md#setting-up-cursor-preview).

## Credentials and catalogue

[CursorAccount](../src/main/agents/adapters/cursor/account.ts) asks
[Cursor.auth.login](https://docs.grok.com/build/agents-window/sdk/typescript#cursorauth)
to issue a key with SDK persistence disabled. The main process validates the
browser URL, checks the new key and stores it in a bound
[encrypted envelope](./credential-security.md). Signing out deletes this local
copy. Revocation is a separate action in the account dashboard.

The built-in account passes its key over private IPC. Custom connections use
only the selected Provider's `CURSOR_API_KEY` in the worker environment for
catalogue checks and turns, never a key inherited from the shell. Each operation uses a fresh
[worker process](../src/main/agents/adapters/cursor/client.ts) with a scoped
environment, isolated home, working directory and temporary storage.
`Cursor.me` checks identity and `Cursor.models.list` supplies the catalogue.
The worker checks model availability again before each run.

## Execution and tools

The [worker](../src/main/agents/adapters/cursor/worker.ts) is the sole runtime
importer of [@cursor/sdk](https://docs.grok.com/build/agents-window/sdk/typescript).
Its local Agent sends inference requests to hosted models. Each invocation
starts with a fresh JSONL store. For Project turns, the SDK's `project` source
chooses which paths to inspect through a read-only virtual filesystem. The
[discovery bridge](../src/main/agents/adapters/cursor/discovery.ts) serves file
reads, metadata and directory listings on demand without passing the host path
to the worker. It excludes links and Git metadata and limits each turn to 4 MiB
of reads and 1,024 directory entries. It does not parse rules or enable native
tools, project hooks or repository MCP servers.
Instant and compaction use an empty filesystem with no settings sources.
The [adapter](../src/main/agents/adapters/cursor/adapter.ts)
includes Agent instructions and [bounded replay](../src/main/agents/runtime/run-tracker.ts)
in the prompt. It streams text and reasoning and reports usage when available.

[ToolAgentRuntime](../src/main/tools/agent-runtime.ts) prepares the assigned
Skills, MCP services and project tools. The worker enables only the SDK's MCP
category for [custom callbacks](https://docs.grok.com/build/agents-window/sdk/typescript#custom-tools)
and disables all tools when the list is empty. Native approval requests are
rejected. The SDK receives tool definitions without host handlers or MCP
server credentials.

The [tool bridge](../src/main/agents/adapters/cursor/tools.ts) checks the
registered name, call ID, arguments and active context, then delegates to the
same authorization and handlers as the other adapters. A cancelled callback
ends the turn and releases pending approvals. The parent waits for worker
exit and removes temporary state. Startup [cleanup](../src/main/agents/runtime/cleanup.ts)
sweeps orphaned session directories.

## Verification and limits

- The [adapter tests](../test/main/agents/adapters/cursor/adapter.test.ts)
  exercise account isolation, redaction, cancellation and invalid calls.
  The [desktop tests](../test/desktop/cursor.desktop.spec.ts) substitute an
  offline SDK at the worker boundary. They exercise Project and Instant with
  real cohort handlers, including a Skill and supporting file, MCP lookup,
  file reads and writes, Shell, a project check and approval denials.
- The [live collaboration test](./evaluation.md#codex-and-cursor-role-swap) checks
  both directions of delegation, file edits, independent readback and project checks.
- The preview accepts text and uses the model's default reasoning effort.
  Results above the SDK's inline limit return an error asking for a smaller
  range. Test large multibyte responses and pagination with a real account.
- The [opt-in Provider smoke check](./evaluation.md) exercises a live API key.
  Full [Provider verification](./providers.md#provider-support-standard) still
  requires live verification of native Project instruction discovery and workflows,
  including approval and denial. Verify browser
  sign-in and cleanup in [packaged builds](./packaging.md) on Windows and macOS.
- Before distribution, review the pinned [SDK package](https://registry.npmjs.org/@cursor%2fsdk/1.6.1)
  and native dependencies under the [vendor terms](https://cursor.com/terms-of-service)
  referenced by the package license.
