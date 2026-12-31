# Model Providers and Harnesses

In cohort, a **Provider** is an account or compatible API connection supplying
models, and a **Harness** is the execution engine behind it. Every Agent selects
one Provider connection and one model from that connection's live catalogue—there
is no separate runtime picker, no free-text model ID fallback, and no silent
fallback to another connection.

cohort does not check accounts at startup or when opening Settings. Open
**Settings > Global > Providers** (or **Manage providers** from the composer
Model popover) and choose **Check accounts** to verify existing connections
without sending prompts or repository content. This never connects GitHub Copilot
on its own. In the composer’s **Model** popover, select **Connect to load models**
below the Provider picker to open Providers and sign in. The link changes to
**Connecting…** during sign-in and disappears once connected. Trying to send
a message while disconnected opens the picker and focuses the link. Your
draft stays in the composer; send it yourself after signing in.

## Built-in accounts

Use **Settings > Global > Providers > Built-in accounts** to connect official
native subscriptions in the following order:

1. **Codex** — uses the bundled Codex CLI (`app-server` JSON-RPC) with your
   ChatGPT / Codex login.
2. **Claude Code** — uses `@anthropic-ai/claude-agent-sdk` with your Claude Code
   login.
3. **Google Gemini** — uses Google's Antigravity CLI over ACP with personal
   Google OAuth.
4. **GitHub Copilot** — uses `@github/copilot-sdk` with your existing GitHub
   Copilot CLI or `gh` login after you choose **Connect**.
5. **Cursor (Preview)** — runs the local `@cursor/sdk` Agent with its own
   browser sign-in.

Codex, Claude Code, and Gemini use cohort-specific sign-ins that persist across
restarts. **Sign out** asks for confirmation and only ends the cohort session.
It does not sign out your CLI or browser, or delete saved Providers, Team
bindings, or discussion history. Cursor sign-out removes the local SDK key
from cohort without revoking it in the Cursor dashboard.

### Connecting GitHub Copilot

Click **Connect** in the GitHub Copilot row. If there is no eligible CLI login,
sign in through the GitHub Copilot CLI or `gh`, then click **Connect** again.
cohort records only whether you let it use the existing login, not the credentials.

Click **Disconnect** to stop using that login and clear cohort's cached Copilot
sessions without a confirmation dialog. Your CLI and browser sessions stay signed
in. Restarting cohort, checking accounts, and loading models cannot restore access
after you disconnect; only **Connect** can. Saved custom Copilot connections are
unaffected.

### Setting up Google Gemini

1. Install
   [Google Antigravity CLI](https://antigravity.google/docs/getting-started?tab=cli#download-and-install)
   version `1.5.14` or newer, then restart cohort if `agy` was just added to
   `PATH`.
2. Open **Settings > Global > Providers > Built-in accounts**, click **Sign in**
   on **Google Gemini**, and complete personal Google sign-in in your browser.
3. Select **Google Gemini** in Agent or Team settings and pick a model from its
   live catalogue.

Gemini supports streamed chat, imported images, assigned Skills, and
cohort-managed MCP and built-in tools over Antigravity's ACP HTTP MCP bridge
(omitting project-only Git and Team tools in Instant). The built-in account
never falls back to API keys or Vertex AI.

### Setting up Cursor (Preview)

1. Choose **Sign in** on **Cursor (Preview)** and complete the browser flow.
   The SDK creates a user API key for cohort. It does not reuse the editor login.
   To revoke a key before expiry, use API Keys in the account dashboard.
2. Alternatively, choose **New custom connection** and select **Cursor (Preview)** as
   the Harness. Enter a name and a user or service account `CURSOR_API_KEY`,
   save and choose **Check** to load the account catalogue.
3. Choose the account or saved connection and a listed model in Agent or Team
   settings. The preview accepts text with the model's default reasoning effort.

[Cursor's local SDK](https://cursor.com/docs/sdk/typescript) runs the Agent
loop locally. Inference uses hosted models and counts against the selected
account. Only cohort-assigned tools are exposed. The [adapter](./cursor-agent.md)
has been tested with a live Codex teammate in both roles on Windows. Live
Skills, MCP and denial checks are still pending. Project turns enable native
Cursor discovery in a read-only virtual workspace. The SDK selects instruction
files such as `AGENTS.md` and `.cursor/rules/*.mdc` on demand. For custom connections, cohort sets `CURSOR_API_KEY` in the
isolated worker environment from the saved connection, not the launching shell.

## Custom connections

Create, edit, or remove custom connections only in **Settings > Global >
Providers > Custom connections** (Windows and macOS). Multiple named connections
can coexist alongside Built-in accounts.

Click **New custom connection**, choose a display name, pick one of the five
official **Harnesses**, optionally click a **Quick fill** template, enter
credentials, and click **Save connection**. Use **Check** after saving to verify
the connection by fetching its model catalogue (no chat message is sent).

Keep the Harness selector one-to-one with the official Built-in accounts. Quick
fill templates and environment variable shorthands only populate drafts for the
selected Harness. Endpoints, protocols and authentication modes are immutable
after saving; changing them requires creating a new connection.

| Harness              | Supported custom connection modes                                                                                                                                                                              |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Codex**            | **OpenAI Responses** (compatible Responses endpoint with a named API-key variable) or **Ollama** (local Responses endpoint, default `http://127.0.0.1:11434/v1`, optional API-key variable)                    |
| **Claude Code**      | Compatible Anthropic Messages endpoint (optional same-origin **Model catalogue endpoint**) with **API key** (`ANTHROPIC_API_KEY`) or **Bearer token** (`ANTHROPIC_AUTH_TOKEN`), plus Quick fill templates      |
| **Google Gemini**    | `GEMINI_API_KEY` via Antigravity ACP (preview; restricted to Google's Gemini API; real-CLI Project-mode coverage not yet verified)                                                                             |
| **GitHub Copilot**   | **GitHub Copilot token** (`COPILOT_GITHUB_TOKEN`, separate from the signed-in account) or **Ollama / OpenAI Chat** (Chat Completions endpoint, default `http://127.0.0.1:11434/v1`, optional API-key variable) |
| **Cursor (Preview)** | Cursor SDK user or service account key (`CURSOR_API_KEY`)                                                                                                                                                      |

### Claude Code custom endpoints and Quick fill previews

- For a new connection, set one **Environment variables** row: `ANTHROPIC_API_KEY`
  for an API key or `ANTHROPIC_AUTH_TOKEN` for a Bearer token. Rename the
  prefilled variable or use a shortcut to add the other one. cohort infers
  authentication from the populated row, ignores an empty alternative and
  rejects two populated credentials. To change a saved connection's authentication
  method, create a new connection.
- Set a **Model catalogue endpoint** when a compatible service lists models on a
  separate path on the same site. When set, **Check** and model pickers query
  only that endpoint using the same credential as a Bearer token.

The **Quick fill** buttons only prefill a new Claude Code draft:

| Quick fill (Preview) | Endpoint                                               | Model catalogue endpoint                   |
| -------------------- | ------------------------------------------------------ | ------------------------------------------ |
| Zhipu GLM            | `https://open.bigmodel.cn/api/anthropic`               | `https://open.bigmodel.cn/api/paas/v4`     |
| DeepSeek             | `https://api.deepseek.com/anthropic`                   | `https://api.deepseek.com`                 |
| MiniMax              | `https://api.minimax.cn/anthropic`                     | `https://api.minimax.cn/v1`                |
| Kimi (Moonshot)      | `https://api.moonshot.cn/anthropic`                    | `https://api.moonshot.cn/v1`               |
| Alibaba Bailian      | `https://coding.dashscope.aliyuncs.com/apps/anthropic` | `https://coding.dashscope.aliyuncs.com/v1` |

> **Preview notice:** Quick fill templates are derived from service
> documentation and unauthenticated probes; catalogue listing, chat, Skills,
> MCP, and project tools are not verified with live keys for every service. For
> example, the Bailian Coding Plan catalogue responds without a token, so a
> green **Check** does not validate the token itself. Use
> `npm run test:provider` (see [Evaluation and Smoke Checks](./evaluation.md))
> to verify a service with your own key against cohort's Provider support
> standard.

## Per-connection environment variables and secrets

- Each custom connection runs in an isolated child process environment (total
  variable size capped at 28 KB; names are case-insensitively unique; reserved
  variables controlling executable discovery, config routing, or tool policy are
  blocked). Remote endpoints sending credentials require HTTPS.
- Claude Code connections also support quick-add shorthands for
  `API_TIMEOUT_MS`, `CLAUDE_CODE_MAX_RETRIES`, and
  `CLAUDE_CODE_AUTO_COMPACT_WINDOW` (integer below `10,000,000`; useful when a
  model has a smaller context window than Claude Code's 200,000-token default).
- Every saved environment value is write-only and encrypted at rest using
  Electron `safeStorage` (Windows DPAPI or macOS Keychain) with bound v1
  envelopes and no plaintext fallback. Saved values are never returned to the
  renderer, Team YAML, or exports. Leave an existing value blank to retain it,
  enter a new value to rotate it, or delete it explicitly. See
  [Credential Security](./credential-security.md) for full invariants.

## Provider support standard

### Model context windows

When a Harness supports selecting a model's context window, its built-in
account integration must expose that choice alongside **Reasoning effort**
in Agent and Team settings. Discover the available tiers for the selected
model and account. A maximum token count alone is not evidence of a choice.
Show sizes only when known. Hide the selector for unsupported models and
all custom connections, even if they use the same Harness.

Verify that the Agent's selection survives reload, reaches the native session,
and resets when switching to an incompatible model or connection. Leave the
Harness default untouched unless the user selects an override. Changing an
auto-compaction threshold is not a substitute for changing the context window.

- **Claude Code** groups a base model and its `[1m]` variant only when
  both are listed by the account. Long context uses that exact variant.
  Standalone models remain selectable without an extra window control.
- **Codex** matches the live account list against the native model catalogue
  by model ID. When the maximum exceeds the default, long context sets
  `model_context_window` to that maximum for the current thread only. It does
  not edit the account configuration or override the compaction threshold.

### New Harness integration checklist

Before marking a new Harness integration complete, verify all four workflows
below. Record the results and any upstream limitations in the integration PR.
A successful chat alone does not demonstrate any of these workflows.

1. **Native sign-in or Connect.** Add a [Built-in account](#built-in-accounts)
   that lets the user sign in through the native flow or explicitly connect an
   existing login. Verify model listing and a turn with that account, then sign
   out or disconnect. Restart cohort and confirm that checking accounts does
   not silently reconnect it or change the user's external CLI session.
2. **Launch with a custom connection.** Support a named connection independent
   of native login. Document the Harness's endpoint, authentication and launch
   variables, and how [custom connection](#custom-connections) fields map to
   them. When the Harness accepts a base URL via an environment variable, pass
   the selected endpoint through that variable in the
   [isolated child environment](#per-connection-environment-variables-and-secrets).
   If the upstream API fixes the endpoint, document that limit rather than
   offering an override that has no effect. With native login disconnected,
   verify that **Check** and a turn use the configured catalogue and inference
   endpoints respectively. Invalid settings must fail without falling back to
   the launching shell, a built-in account or another connection.
3. **Discover configured Skills and tools.** Add a read-only
   [source adapter](./architecture.md#third-party-capability-imports) for the
   Harness's user and repository Skill directories and MCP server definitions.
   Document supported paths, configuration overrides and unsupported formats in
   [Import from tools](./plugins-and-tools.md#importing-from-existing-tools).
   With isolated fixtures, verify discovery, preview, shared-item deduplication
   and selective import without login, modifying the originals, running scripts
   or starting servers. Report incompatible entries individually. Importing a
   server definition does not enumerate its tools, assign it to an Agent or
   grant permission to run it.
4. **Enable native Project instruction discovery.** For both built-in accounts
   and custom connections, enable the Harness's native instruction resolver in
   the selected workspace. With tools disabled, verify that the model returns a
   marker defined only in the project's root `AGENTS.md`, without including the
   marker in the user prompt. See [Project runtime verification](#project-runtime-verification)
   for scope and precedence rules.

### Project runtime verification

In addition to the Harness checklist, each **supported LLM Provider** connection
in Project mode must verify all four capabilities end to end:

1. **Project instructions** — use the Harness's native resolver, including
   discovery of a root `AGENTS.md`. Keep native file selection, scope and
   precedence within the selected workspace. For example, Codex prefers
   `AGENTS.override.md` to `AGENTS.md`, and Claude Code defaults to its `CLAUDE.md`
   files when present. Use a fixture with only a root `AGENTS.md` to verify that
   the model receives its contents without manual prompting (see
   [live smoke checks](./evaluation.md#opt-in-live-smoke-checks)).
2. **Skills** — load and follow `SKILL.md` instructions and supporting resources
   assigned to the Agent. Importing or listing a Skill is not enough.
3. **MCP** — discover and invoke tools from assigned MCP services.
4. **Project tools** — use the full set of enabled workspace tools, including
   file reads and writes, Shell and project checks, under cohort's permission rules.

Instructions are context, not permission grants. Do not parse them in cohort or
enable repository hooks, native MCP, Plugins or native tool access for discovery.
MCP and project tools still go through cohort's
[ToolAgentRuntime](../src/main/tools/agent-runtime.ts); verify both approval and
denial. Cursor serves read-only discovery requests within the selected project.
Harnesses that stage files copy only recognized instructions from the selected
workspace root and its standard rule folders. Staging does not load
external imports, repository settings or custom discovery manifests. Rules
triggered by native file operations are not triggered by cohort's tool bridge.
Project instruction discovery does not apply to Instant, account/catalogue checks
or compaction.

Integrations that lack any of the four capabilities or verified end-to-end
coverage remain labeled **preview**, even if login, model discovery and chat work.

## Switching Providers and recovery

- If a model disappears from its Provider's catalogue, open the model settings
  in the chat composer and select an available replacement. The change saves
  for that Agent even if other Agents still use the unavailable model. Their
  selections are not changed automatically.
- Stop active Agent work before editing connections, and reassign any Team,
  Agent, or Instant references before removing a connection.
- Changing an Agent's Provider after it has already run in a discussion does not
  replay its prior history into the new connection; start a new discussion or
  restore the original connection to continue.
- cohort does not migrate legacy CC-Switch or pre-v2 inline `harness` settings.
  If startup or Repository reload reports an unrecognized `harness` key, close
  cohort, back up the file named in the error (`team.yaml` or
  `personal/space.json`), remove only the obsolete `harness` property while
  leaving valid `provider`, `model`, and session references intact, then reopen
  or reload.
