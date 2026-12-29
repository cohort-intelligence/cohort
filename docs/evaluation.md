# Evaluation and Live Smoke Checks

cohort separates fast, offline automated tests (`npm test`, `npm run test:desktop`)
from opt-in live evaluation and smoke scripts that invoke real AI models or
external services.

## Multi-agent evaluation runner (`npm run eval`)

The opt-in evaluation runner in [test/eval/run.ts](../test/eval/run.ts) compares
three schemes on the synthetic tasks under [test/eval/tasks/](../test/eval/tasks/):

- `single` — a single Agent working alone
- `team` — a Coordinator with an Implementer and a Reviewer on one model
- `cross-review` — the same team with the Reviewer on a second model

```sh
npm run eval -- --list
npm run eval -- --provider copilot --task bug-retry,feature-cache-ttl
npm run eval -- --provider codex --model <id> --review-provider claude-code --review-model <id>
npm run eval -- --help
```

### How it works

- Each task runs real Agents against a disposable copy of its fixture outside
  this checkout, with application data isolated from your normal profile.
- Hidden verification tests are copied in afterward and determine pass/fail.
- Requires a signed-in Built-in account (`copilot`, `codex`, `claude-code`, or
  `gemini`) that can list its models (`cross-review` needs a second model from
  the same or another account). Saved custom connections are not used.
- Spends account quota and enables **Allow all** with automatic question
  handling inside each temporary discussion—run only with bundled tasks or tasks
  you trust.
- Prints success rates and median duration, runs, tokens, and reported cost per
  scheme, and writes full JSON results to the system temp directory (or
  `--out <file>`).

The offline test suite validates the tasks and runner without an account via
[test/eval/harness.test.ts](../test/eval/harness.test.ts).

## Opt-in live smoke checks

The [smoke checks](../test/smoke/) use disposable workspaces and synthetic
fixtures. The role swap uses the selected development profile for sign-in.

### Codex and Cursor role swap

The [two-Agent smoke test](../test/smoke/codex-cursor-review.ts) runs through
the real workspace controller. Use an existing development profile with a
built-in Cursor sign-in and a signed-in native Codex account. Quit the app
using that profile first. Electron needs the profile for credential decryption.
The Node evaluation runner uses disposable data and cannot restore that login.

In PowerShell, after `npm run setup:electron` and `npm run build`, run

```powershell
$env:ELECTRON_RUN_AS_NODE = $null
$profileDir = '<absolute path to the development user-data directory>'
$reports = Join-Path $env:TEMP 'cohort-review'
$entry = 'out/main/codex-cursor-review.mjs'
.\node_modules\.bin\esbuild.cmd test/smoke/codex-cursor-review.ts --bundle --format=esm --platform=node --packages=external --target=node24 --outfile=$entry
.\node_modules\electron\dist\electron.exe $entry $profileDir $reports catalogue
```

Use the IDs in `catalogue.jsonl`. Each of the next commands spends quota
on both accounts. The first argument after the output directory selects
the supervisor. Model arguments always use Codex then Cursor order.

```powershell
.\node_modules\electron\dist\electron.exe $entry $profileDir $reports codex '<codex-model>' '<cursor-model>'
.\node_modules\electron\dist\electron.exe $entry $profileDir $reports cursor '<codex-model>' '<cursor-model>'
```

Each run creates a temporary Git repository with the same pagination bug.
The supervisor delegates the implementation, rereads the source and runs
the test script. The runner limits writes to the rounding function in the
fixture and automatically approves that write and the fixture test. It
checks the delegation, tool order and hidden tests. Reports include the
temporary workspace path, model replies, diff, checks and usage. Both the
reports and temporary workspaces remain available for inspection.

### Codex, Cursor and Gemini review

Use the same profile and build as the role swap above, with Google Gemini
also signed in. The first command checks the three built-in catalogues.
Use the returned model IDs in the second command, which consumes quota on
all three accounts.

```powershell
.\node_modules\electron\dist\electron.exe $entry $profileDir $reports trio-catalogue
.\node_modules\electron\dist\electron.exe $entry $profileDir $reports trio '<codex-model>' '<cursor-model>' '<gemini-model>'
```

Codex delegates the edit to Cursor, then asks Gemini for a read-only review
of the changed source and public tests. Codex reads the file and runs the
project check. Inspect `trio.jsonl` for the temporary workspace and report
paths. The discussion's `history.json` records each `app/call_agent` request,
the returned conclusion and its message IDs. Match the child runs to the
coordinator using `parentRunId` and compare the recorded replies with the
returned conclusions. The runner checks the three runs and source reads,
then tests the fix against both public and hidden cases.

### `npm run test:copilot`

Verifies streaming, non-streaming invocation, and clean shutdown through cohort's
portable runtime API in an empty temporary workspace. Requires an authenticated
GitHub Copilot account.

### `npm run test:tools`

Verifies live baseline tool providers. Optional flags:

- `-- --github` — verifies public GitHub PR reads via hosted MCP
- `-- --agent --worktree` — runs a real Copilot call opening a public PR from a
  disposable linked worktree

### `npm run test:provider`

Checks Cursor or a custom Anthropic-compatible service against cohort's
[Project runtime requirements](./providers.md#project-runtime-verification).
The smoke runner takes its own endpoint and token. It does not verify native
sign-in, launching from a saved connection or discovering existing Skills and
MCP configurations. Verify those separately using the
[Harness integration checklist](./providers.md#new-harness-integration-checklist).

```sh
# 1. List available models from the catalogue
COHORT_SMOKE_PROVIDER_ENDPOINT="https://example.com/anthropic" \
COHORT_SMOKE_PROVIDER_TOKEN="<your-token>" \
npm run test:provider

# 2. Verify chat, Skill read, MCP tool call, and approved/denied project file writes
COHORT_SMOKE_PROVIDER_ENDPOINT="https://example.com/anthropic" \
COHORT_SMOKE_PROVIDER_TOKEN="<your-token>" \
COHORT_SMOKE_PROVIDER_MODEL="<model-id>" \
npm run test:provider
```

For Cursor, set `COHORT_SMOKE_PROVIDER_ENDPOINT` to the literal `cursor` and
`COHORT_SMOKE_PROVIDER_TOKEN` to a Cursor API key. Leave the model unset to
list available IDs first. Setting a model spends quota on synthetic requests.
The Cursor check also verifies native Project discovery by asking for a random
marker defined only in the temporary project's root `AGENTS.md`, with tools off.

Optional environment variables for Anthropic-compatible services only:

- `COHORT_SMOKE_PROVIDER_CATALOGUE` — same-origin catalogue endpoint if models
  are listed on a separate path
- `COHORT_SMOKE_PROVIDER_AUTH=api-key` — use `x-api-key` instead of Bearer token

Each capability is reported separately; any failure keeps the service classified
as a preview. Verify native instruction discovery separately with a synthetic
Project containing only a root `AGENTS.md`. Check that the real Harness delivers
its content to the model request without including it in the user prompt or
enabling unassigned tools.
