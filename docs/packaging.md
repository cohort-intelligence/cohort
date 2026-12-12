# Packaging and Distribution

Cohort packages standalone Electron desktop builds for Windows (`win-x64`) and
macOS (`darwin` native architecture) using
[electron-builder.yml](../electron-builder.yml) and the shared pipeline under
[scripts/packaging/](../scripts/packaging/).

For macOS-specific details (runtime layout, `node-pty` `spawn-helper`
permissions, Finder `PATH`, and installed-app smoke checks), see
[macOS Packaging Guide](./packaging-macos.md).

## Prerequisites

- **Node.js >= 24.18** with `npm` and **Git**
- Run `npm ci` on a fresh checkout or after lockfile changes (**do not** omit
  optional dependencies—platform-specific native runtimes are required).
- Cross-compilation is not supported: build `win-x64` on Windows x64 Node.js and
  macOS on the target Mac architecture (`arm64` or `x64`).

## Commands

| Platform                | Package and install locally | Package artifact only (CI / no install) |
| ----------------------- | --------------------------- | --------------------------------------- |
| **Windows (`win-x64`)** | `npm run pack:win-x64`      | `npm run pack:win-x64 -- --no-install`  |
| **macOS (`darwin`)**    | `npm run pack:mac`          | `npm run pack:mac -- --no-install`      |

Each run executes the same serialized pipeline:

1. Type-checks (`tsc --noEmit`), runs packaging tests (Windows), prepares the
   pinned Electron runtime, and repairs native PTY permissions where needed.
2. Regenerates [THIRD_PARTY_NOTICES.txt](../THIRD_PARTY_NOTICES.txt) and builds
   the production bundles (`npm run build`).
3. Packages Electron, the UI, [LICENSE](../LICENSE), [NOTICE](../NOTICE),
   notices, and runtime dependencies (`asar: false`).
4. Copies the unpacked app outside the checkout and runs an offline smoke test
   (project file evidence, Copilot startup/auth discovery, bundled Claude/Codex
   CLI versions, PTY terminal I/O, npm availability, discussion persistence
   across restart, and clean shutdown—no model prompts or account required).
5. Produces the verified artifact (NSIS `.exe` on Windows, `.zip` + `.app` on
   macOS) and `snapshot.json` under `dist/releases/`.
6. Unless `--no-install` is passed, cleanly quits recognized running Cohort
   instances, updates the per-user installation (`%LOCALAPPDATA%\Programs\Cohort`
   on Windows or `~/Applications/Cohort.app` on macOS) with rollback backup,
   re-runs the smoke test on the installed copy, and removes older verified
   snapshots.

## Output layout and data isolation

```text
dist/releases/
  Cohort-<version>-win-x64-<timestamp>-<revision>[-dirty]/
    win-unpacked/Cohort.exe
    Cohort-<version>-win-x64-Setup.exe
    snapshot.json
  Cohort-<version>-<arch>-<timestamp>-<revision>[-dirty]/
    mac-arm64/Cohort.app          # or mac/Cohort.app on Intel
    Cohort-<version>-<arch>-<timestamp>-<revision>[-dirty].zip
    snapshot.json
```

- Packaging includes the current working tree (marking `-dirty` in `snapshot.json`
  when uncommitted changes exist) and never commits, tags, or pushes.
- Pass `--version <semver>` (for example,
  `npm run pack:win-x64 -- --no-install --version 0.2.0-feat-demo.202612071530.g7dac11`)
  to override the packaged app version via `electron-builder` without modifying
  [package.json](../package.json) or marking the snapshot dirty.
- Installed copies use `%APPDATA%\Cohort\` (Windows) or
  `~/Library/Application Support/Cohort/` (macOS), isolated from `npm run dev`'s
  `cohort-desktop` profile. Application data is never deleted during upgrades or
  uninstall. There is no auto-updater yet.

## Release workflow (GitHub Actions)

CI release preparation, manual GitHub Actions releases, GitHub Releases, tag
protection, and branch preview builds are documented in
[Releasing](./releasing.md).

## Public distribution requirements

Local contributor builds are **unsigned** on Windows and **ad-hoc signed**
(`identity: '-'`, `hardenedRuntime: false`) on macOS so anyone can package
locally without certificates.

Before publishing public installers to end users:

- **macOS:** Sign with an Apple Developer ID certificate, enable
  `hardenedRuntime: true`, and notarize so Gatekeeper allows launch without
  quarantine warnings (see [Credential Security](./credential-security.md) for
  Keychain/signing continuity notes).
- **Windows:** Sign the executable and NSIS installer with a trusted Windows
  code-signing certificate to avoid SmartScreen unknown-publisher warnings.
- **Third-party runtime redistribution:** Review
  [THIRD_PARTY_NOTICES.txt](../THIRD_PARTY_NOTICES.txt) and upstream license
  terms for bundled SDK runtimes before publishing prebuilt binaries.
