# Standalone macOS snapshot

Build a stable copy of Cohort, then use that copy to develop this repository.
Changing or rebuilding the checkout does not change the installed app.

## Package and install

Prerequisites: macOS, Git, and Node.js >= 24.18 with npm. On a fresh checkout,
run `npm ci` first. Platform-native dependencies must be installed; do not omit
optional dependencies. The script builds for the current Mac's architecture
(Apple Silicon `arm64` or Intel `x64`), not a universal or cross-compiled app.

From the repository:

```sh
npm run pack:mac
```

This command type-checks, prepares the pinned Electron runtime, generates
third-party notices, builds, packages, ad-hoc signs and tests the app. The test
copies the entire app outside the checkout and checks project file evidence,
Copilot runtime startup/authentication discovery, bundled Claude and Codex CLI
versions, Terminal input/output, npm availability, discussion title/content persistence
across restart and clean shutdown. It sends no model prompts or repository source to any
harness and does not require an authenticated account.

Preparation repairs the executable permissions of `node-pty`'s macOS
`spawn-helper` before signing and verifies a real PTY shell under Electron,
not just native-module loading. Repackage an older snapshot to include this fix.

The result replaces `~/Applications/Cohort.app`. Double-click it in Finder
or run:

```sh
open "$HOME/Applications/Cohort.app"
```

The app bundles Electron/Node, its UI, Copilot, Claude and Codex runtimes and their
production dependencies. It does not need VS Code, a development server or this
source checkout to start. Git and an installed Node/npm remain prerequisites
for developing projects and running their checks. Copilot model use requires
your own account access and sign-in.

## Repackage safely

```sh
npm run pack:mac
```

Every successful build leaves the latest macOS snapshot under
`dist/releases/Cohort-<version>-<arch>-<timestamp>-<revision>[-dirty]/`, containing:

- `mac-arm64/Cohort.app` (Apple Silicon) or `mac/Cohort.app` (Intel).
- A ZIP named after the snapshot directory, containing the standalone app.
- `snapshot.json` with version, Git revision, dirty-worktree flag, build time
  and architecture.

Packaging includes the **current working tree**, including uncommitted changes;
it does not commit, create branches or alter the Git index. There is no auto-updater.

After the new package passes verification, the pipeline requests a normal quit
of running Cohort copies in known installation and release locations. If they
do not exit, only their identified PIDs and owned child processes are stopped.
Active work can be interrupted; no process is killed by name. Run packaging from
a separate terminal, not from work owned by an app that must be stopped.

The new app is copied and verified before replacing the stable installation.
The old bundle is retained temporarily so installation failures can restore it.
The installed payload is checked and the standalone smoke test is repeated.
Only after success are the temporary backup, recognized duplicate Cohort bundles
in `~/Applications` and `/Applications`, and older verified Cohort macOS snapshots
removed. Windows snapshots are retained. Unknown directories, symlinks and unrelated
apps are never deleted; copies in other locations are not scanned. Failure to remove
a system-wide copy reports an error instead of requesting elevation.

Use `npm run pack:mac -- --no-install` to leave the installed app untouched and
only build and clean release outputs. `--install` is still accepted but is now
the default. The pipeline does not automatically launch the new app. Copy a ZIP
and its metadata outside `dist/releases/` when you need to archive it.

Back up app data before trying a newer version because executable rollback does
not undo data migrations. Project folders, histories, settings and the app-data
directories are never removed by packaging.

## Shared Windows pipeline

`npm run pack:win-x64` uses the same preparation, verification, process shutdown,
installation verification and cleanup stages. Build it on Windows with x64 Node.js.
Its platform adapter runs the verified per-user NSIS installer silently, reusing
the registered installation directory or `%LOCALAPPDATA%\Programs\Cohort` for a
first install. `--no-install` has the same meaning on both platforms. Windows
cleanup retains the latest verified Windows snapshot and leaves macOS releases
untouched. `%APPDATA%\Cohort` is preserved.
Existing system-wide Windows installations must be uninstalled before a
per-user upgrade; the pipeline reports their paths and does not create a second
installation or request elevation.

The reusable stages, platform adapters and managed-path/process safety checks
live in `scripts/packaging/`. Run their focused tests with `npm run test:packaging`.
Concurrent packaging runs in one checkout are rejected by a lock. If a process
is forcibly terminated, confirm it has stopped before removing its specific
`dist/releases/packaging.lock` file.

## Data and self-development

The packaged app uses `~/Library/Application Support/Cohort/`. Development
launches use a separate `cohort-desktop` data directory. Earlier installations
and their data are not migrated. `COHORT_DATA_DIR` can explicitly override the
directory for tests or a separate profile; never point two running instances
at the same directory.

Open this repository as a project in the installed Cohort. The installed app and
its data are outside the checkout, so editing sources, rebuilding `out/`, or
creating isolated tasks does not modify the running stable copy. Continue to
approve task edits and source application separately; packaging does not grant
Git commit/push or source-edit authority.

For Finder launches, Cohort retains the inherited PATH and adds standard
Homebrew directories and installed nvm versions from `NVM_DIR` or `~/.nvm`
(newest first). It does not source shell startup scripts. Nonstandard Node/npm
installations must be made available on PATH.

## Local distribution limits

These builds are ad-hoc signed (`identity: '-'`) with `hardenedRuntime: false`
for local contributor use, not Developer ID signed or notarized. Sharing with
another Mac may trigger Gatekeeper; use a Developer ID certificate,
`hardenedRuntime: true` and notarization before public distribution. This
workflow does not disable Gatekeeper or remove quarantine attributes.

Ad-hoc signing and `hardenedRuntime: false` directly affect macOS Keychain and
Electron `safeStorage` behavior:

- **Keychain ACL invalidation on rebuild:** Ad-hoc signatures bind Keychain
  access control lists to the bundle's CDHash, which changes on every rebuild
  and causes Keychain password re-prompts or decryption failures for saved
  Provider and Plugin secrets. A stable Developer ID certificate preserves
  Keychain ACL continuity across updates.
- **Hardened Runtime requirement:** Leaving `hardenedRuntime: false` omits
  Hardened Runtime library-validation protections that block
  `DYLD_INSERT_LIBRARIES` injection into a Keychain-authorized process. Enable
  `hardenedRuntime: true` for any public release.
- **Dev vs packaged Keychain separation:** Unpackaged development launches set
  `app.setName('Cohort Dev')` on macOS so `safeStorage` uses
  `Cohort Dev Safe Storage` instead of sharing `Cohort Safe Storage` with the
  packaged `Cohort.app` bundle.

See [Credential security](./credential-security.md) for the full storage,
isolation and public release signing checklist.

Native executables and assets stay on disk inside `Contents/Resources/app`
instead of ASAR: SDK runtimes need real paths to their native libraries and
executables.

To repeat the installed-bundle check manually:

```sh
COHORT_PACKAGED_APP="$HOME/Applications/Cohort.app" \
  npm exec --no -- playwright test test/desktop/packaged.desktop.spec.ts
```
