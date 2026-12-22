# Credential and harness environment security

cohort stores custom Provider environment variables and Plugin credentials under
application user-data and passes Provider values only to isolated harness child
processes. This document records the durable security invariants implemented for
Windows and macOS.

## 1. Encryption at rest and OS backends

All secret persistence flows through Electron `safeStorage` via
[credentialCipher](../src/main/storage/credential-cipher.ts) (used by
[ProviderStore](../src/main/providers/store.ts) and
[PluginLibrary](../src/main/plugins/plugin-library.ts)).

- **No plaintext fallback:** `credentialCipher` rejects any runtime where
  `safeStorage.isEncryptionAvailable()` is `false` or where
  `getSelectedStorageBackend()` reports `basic_text` (Linux unencrypted
  fallback). Operations fail closed with an actionable error instead of writing
  unencrypted secrets.
- **Windows backend:** Chromium `os_crypt` wraps an AES-256-GCM key with
  Windows DPAPI (`CryptProtectData`, scoped to the current OS user) and stores
  the wrapped key in `<userData>/Local State`. Ciphertexts carry the `v10`
  prefix.
- **macOS backend:** Chromium `os_crypt` generates a random secret stored in
  the user's Login Keychain under `<app.name> Safe Storage` and derives an
  AES-128-CBC key (`v10` prefix).

## 2. Structured encrypted envelopes and binding

Every saved Provider environment variable in `provider-environments.json` is
encrypted by [ProviderStore](../src/main/providers/store.ts) as a strict version
1 JSON envelope before passing it to `safeStorage.encryptString`:

```json
{
  "v": 1,
  "id": "<profileId>",
  "name": "<VAR_NAME>",
  "binding": "<sha256([profileId, providerConfig])>",
  "value": "<secret>"
}
```

Stored ciphertexts are validated against strict base64 syntax and length limits,
and the outer record also stores the profile `binding` hash. Wrapping every
value in a bound JSON envelope serves two security and reliability purposes:

1. **Empty-string safety on macOS:** Chromium's `os_crypt_mac.mm` treats an
   empty plaintext buffer as an error or empty ciphertext edge case; a JSON
   envelope is always non-empty even when `value` is `""`.
2. **Cryptographic context binding without AEAD:** macOS `safeStorage` uses
   unauthenticated AES-128-CBC. Embedding `(id, name, binding)` inside the
   encrypted payload and verifying all three on decrypt prevents cross-profile
   ciphertext swapping, variable renaming, or replaying a secret after the
   Provider endpoint/protocol definition is tampered with on disk.

## 3. Undecryptable secret recovery

When `ProviderStore.save()` updates an existing connection, it compares incoming
variable names case-insensitively and decrypts **only retained variables** that
are neither overwritten nor deleted by the update. Overwritten or removed
entries are dropped from the stored ciphertext map before decryption runs.

This avoids a recovery deadlock if OS Keychain or DPAPI state is invalidated
(for example, after a profile reset or macOS signature change): users can always
recover by re-entering or removing the affected variables, or by removing the
connection, without old undecryptable ciphertexts blocking the save.

The [Cursor built-in account](../src/main/agents/adapters/cursor/account.ts)
uses browser sign-in with SDK storage disabled. The main process stores only
a bound, encrypted v1 credential in `cursor/account.enc` under application data.
Sign-out removes that file. Named API key connections use the Provider store
and remain independent of this sign-in.

## 4. Child process isolation and reserved blocklist

Custom Provider child environments are constructed by
[providerProcessEnvironment](../src/main/providers/environment.ts) and used
across all five harness adapters
([Claude](../src/main/agents/adapters/claude/provider.ts),
[Codex](../src/main/agents/adapters/codex/provider.ts),
[Copilot](../src/main/agents/adapters/copilot/client.ts),
[Cursor](../src/main/agents/adapters/cursor/client.ts), and
[Gemini](../src/main/agents/adapters/gemini/client.ts)):

- **Narrow allowlist, never mutating `process.env`:** Child environments start
  from an `Object.create(null)` map populated only with a minimal OS
  `systemKeys` allowlist (`PATH`, `SYSTEMROOT`, `HOME`, `USERPROFILE`,
  `APPDATA`, `TEMP`, locale/CPU basics, etc.), stripping ambient credentials,
  developer tokens, and proxy variables from the host process.
- **Case normalization on Windows:** On `win32`, both allowlisted system keys
  and Provider variable names are normalized to uppercase before inserting into
  the child environment so Windows child processes never receive duplicate
  case-insensitive environment entries.
- **Reserved variable blocklist:** `validateProviderEnvironment` enforces
  case-insensitive key uniqueness, a 28 KB total size cap, and a `reserved`
  blocklist that rejects loader/runtime injection and hijacking variables—
  including `DYLD_*`, `LD_*`, `NODE_*`, `ELECTRON_*`, `BUN_*`, `DENO_*`,
  `RUST_*`, `PYTHON*` (without trailing underscore, blocking `PYTHONHOME`,
  `PYTHONPATH`, `PYTHONSTARTUP`, etc.), `PERL*`, `RUBY*`, `JAVA_*`,
  `PSMODULEPATH`, `CORECLR_*`, `COR_*`, `COMPLUS_*`, `DOTNET_*`, POSIX shell
  controls (`BASH_*`, `ZDOTDIR`, `ENV`, `BASH_ENV`, `IFS`, `SHELL`,
  `SHELLOPTS`, `PROMPT_COMMAND`, `CDPATH`, `FPATH`, `GLOBIGNORE`, `MAILPATH`),
  macOS runtime/allocator hooks (`MALLOC_*`, `OBJC_*`, `CFNETWORK_*`), TLS/CA
  overrides (`SSL_*`, `OPENSSL_*`, `CURL_*`, `REQUESTS_*`,
  `GRPC_DEFAULT_SSL_ROOTS_FILE_PATH`, `AWS_CA_BUNDLE`), proxies (`*_PROXY`,
  `PROXY`), and Git/CLI/package-manager overrides. Provider-prefixed keys are
  also blocked, including `CURSOR_*` and `GROK_*`, except for the connection's
  primary credential and explicit tuning
  allowlist entries (`API_TIMEOUT_MS`, `CLAUDE_CODE_MAX_RETRIES` and
  `CLAUDE_CODE_AUTO_COMPACT_WINDOW` for Anthropic). The compaction window must
  be a whole number of at most seven digits. Model-routing and context-window
  overrides such as `ANTHROPIC_DEFAULT_*_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL`
  and `CLAUDE_CODE_MAX_CONTEXT_TOKENS` stay reserved.
- **No secondary secret surfaces:** Secrets are never placed in `argv`,
  `config.toml`, `settings.yaml`, `team.yaml`, workspace snapshots, portable
  exports, or renderer `localStorage`. Assigned project Shell and MCP tools run
  in the separate managed tool runtime without Provider environment variables.
- **Transport security:** `validateProviderEnvironment` requires `https:` when
  sending credentials to any non-loopback `baseUrl`, and
  [EndpointModelProvider](../src/main/providers/endpoint-model-provider.ts)
  issues requests with `redirect: 'error'` so bearer tokens and API keys are
  never forwarded across HTTP redirects.
- **Catalogue endpoint:** An Anthropic connection's optional `catalogUrl`
  receives the connection's credential as a Bearer token, so
  `customModelProviderSchema` requires it to share the `baseUrl` origin, and
  with it the scheme. It is part of the Provider definition, so it is covered
  by the credential `binding` hash and cannot change after the connection is
  created; a connection without one hashes as before. `EndpointModelProvider`
  reads only the declared endpoint, never probing or falling back between
  paths, and reports a successful response without a model list as a fixed
  error that does not echo the body.

Built-in Copilot may reuse an existing Copilot CLI or `gh` login only after the
user chooses **Connect**. Its SDK process can discover those CLI accounts but
still does not inherit ambient tokens or load a login shell's environment.
cohort records only permission to use the login; **Disconnect** removes that
permission without modifying the CLI credentials.

## 5. Redaction rules

Output and error redaction uses
[providerRedactionSecrets](../src/main/tools/redaction.ts), wired into
[RoutedAgentRuntime](../src/main/agents/routed-runtime.ts) and
[runtime-factory](../src/main/agents/runtime-factory.ts) via
`withRedactionSecrets`:

- Always redact the resolved `apiKey` when its length is `>= 4`.
- Redact any saved Provider environment value with length `>= 8`, regardless of
  variable name.
- Redact any saved Provider environment value with length `>= 4` when its name
  matches credential patterns (`token`, `secret`, `password`, `api_key`/`apikey`,
  `authorization`, `key`, `auth`).
- Do **not** register 1–3 character values or short non-credential tuning flags
  (such as `CLAUDE_CODE_MAX_RETRIES=3` or `API_TIMEOUT_MS=30000`) as redaction
  secrets, preventing false-positive corruption of ordinary numeric output and
  logs. The seven-digit limit on `CLAUDE_CODE_AUTO_COMPACT_WINDOW` keeps it
  below the eight-character threshold for the same reason.

## 6. Filesystem permissions and crash cleanup

- **Atomic writes with restrictive modes:**
  [atomicWrite](../src/main/storage/file-operations.ts) creates parent
  directories with mode `0o700`, writes a unique staging file using
  `mode: 0o600` and `flag: 'wx'` (failing if the target exists or was
  pre-created), and atomically replaces the destination with `rename`.
  Application profile and per-run adapter directories under
  [StoragePaths](../src/main/storage/paths.ts) are likewise created with
  `0o700`.
- **Windows ACLs and `COHORT_DATA_DIR`:** POSIX permission bits are ignored on
  Windows; the default `%APPDATA%\Cohort` directory inherits per-user NTFS ACLs
  from the user's profile. When overriding storage with `COHORT_DATA_DIR` (see
  [main entrypoint](../src/main/index.ts)), ensure the target directory is
  restricted to the current user rather than a world-readable shared folder.
- **Isolated temp directories and startup sweep:** Harness adapters
  ([Claude](../src/main/agents/adapters/claude/adapter.ts),
  [Codex](../src/main/agents/adapters/codex/adapter.ts),
  [Copilot](../src/main/agents/adapters/copilot/adapter.ts),
  [Cursor](../src/main/agents/adapters/cursor/client.ts), and
  [Gemini](../src/main/agents/adapters/gemini/client.ts)) create isolated
  per-run directories with `0o700` and await child process exit before deleting
  them. To recover from hard crashes or power loss,
  [WorkspaceController](../src/main/workspace/workspace-controller.ts) runs
  [cleanupStaleRuntimeDirectories](../src/main/agents/runtime/cleanup.ts) at
  startup to sweep orphaned `claude/connection-*`, `codex/run-*`,
  `copilot/connection-*`, `gemini/session-*`, `cursor/session-*`, and `copilot-catalog-*`
  directories on a best-effort basis while checking `lstat`/`Dirent` so symlinks
  are never followed.

## 7. macOS signing, Hardened Runtime, and Keychain ACLs

Local contributor builds in [electron-builder.yml](../electron-builder.yml) keep
ad-hoc signing (`identity: '-'`, `hardenedRuntime: false`) so `npm run pack:mac`
works without an Apple Developer ID (see [macOS packaging](./packaging-macos.md)).

For any public macOS release, all three requirements apply:

1. **Developer ID Application signing:** Provides a stable code-signing identity
   so Keychain ACLs for `Cohort Safe Storage` survive app updates instead of
   breaking whenever an ad-hoc CDHash changes.
2. **`hardenedRuntime: true`:** Enables Hardened Runtime protections (including
   library validation and blocking `DYLD_INSERT_LIBRARIES`) so untrusted
   libraries cannot inject into a Keychain-authorized cohort process.
3. **Apple notarization:** Required for Gatekeeper acceptance on other Macs.

On macOS, [src/main/index.ts](../src/main/index.ts) sets Electron's internal name
to `Cohort Dev` in development and `Cohort` in packaged builds after resolving
`userData`. This keeps `Cohort Dev Safe Storage` separate from
`Cohort Safe Storage`. The visible product name is `cohort`.

## 8. Threat model boundaries

**What this design protects against:**

- Offline disk, backup, or cloud-sync exposure of `provider-environments.json`
  and Plugin secret stores (encrypted under OS-managed user keys).
- Accidental leaks into Git repositories, workspace snapshots, portable exports,
  `team.yaml`, CLI `argv`, logs, or renderer storage.
- Other OS user accounts on the same machine (subject to user-scoped DPAPI/Keychain
  and `0o700`/`0o600` or user-profile NTFS permissions).
- Cross-provider secret leakage, ambient host-secret inheritance, HTTP redirect
  credential forwarding, and cross-profile ciphertext substitution.

**What OS-level user storage cannot protect against:**

- Malicious or compromised code executing as the **same OS user** (which can
  call DPAPI, query the unlocked Login Keychain, attach a debugger, or inspect
  child process memory/environment).
- Misconfigured shared directories passed via `COHORT_DATA_DIR`, or unsigned /
  non-Hardened-Runtime macOS builds distributed to end users.

See [Architecture](./architecture.md) for overall process and adapter ownership.
