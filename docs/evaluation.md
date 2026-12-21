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

All scripts under [test/smoke/](../test/smoke/) use disposable application data
and synthetic fixtures—never this repository's source.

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

Checks a custom Anthropic-compatible service against cohort's
[Provider support standard](./providers.md#provider-support-standard):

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

Optional environment variables:

- `COHORT_SMOKE_PROVIDER_CATALOGUE` — same-origin catalogue endpoint if models
  are listed on a separate path
- `COHORT_SMOKE_PROVIDER_AUTH=api-key` — use `x-api-key` instead of Bearer token

Each capability is reported separately; any failure keeps the service classified
as a preview. Verify native instruction discovery separately with a synthetic
Project containing only a root `AGENTS.md`. Check that the real Harness delivers
its content to the model request without including it in the user prompt or
enabling unassigned tools.
