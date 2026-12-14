# Releasing cohort

The project releases directly from `main` using
[Semantic Versioning](https://semver.org/spec/v2.0.0.html) (`v<version>`),
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) (`YYYY-MM-DD` UTC), and
the manual [Release workflow](../.github/workflows/release.yml).

## Repository rules

- **`main` (`Protect main`):** PR required, Squash Merge only, CI checks
  ([ci.yml](../.github/workflows/ci.yml)) must pass.
- **`v*` tags (`Protect release tags`):** Updates, deletions, and force pushes
  are restricted to Repository Admins.

## Cut a release

1. Record user-facing changes under `## [Unreleased]` in
   [CHANGELOG.md](../CHANGELOG.md).
2. On a branch, prepare the release files:

   ```sh
   npm run release:prepare -- <version>
   ```

   This updates [package.json](../package.json) and
   [package-lock.json](../package-lock.json), moves `## [Unreleased]` into
   `## [<version>] - YYYY-MM-DD`, and updates compare links.

3. Open a Release PR to `main`, confirm CI passes (`npm run check:changelog`
   verifies version sync and changelog format), and merge.
4. In GitHub **Actions → Release**, click **Run workflow** on `main`
   (`workflow_dispatch`). The workflow validates versions and changelog notes,
   checks that `v<version>` does not exist, runs the full CI suite
   ([ci.yml](../.github/workflows/ci.yml)), packages and smoke-tests Windows x64
   and macOS arm64 installers, verifies snapshots, generates `SHA256SUMS.txt`,
   uploads the assets, and publishes the GitHub Release targeting the exact
   tested commit (creating the `v<version>` tag automatically).

Use lowercase **cohort** in release notes. The workflow titles each GitHub Release
`cohort <version>` and publishes `cohort-<version>-win-x64-Setup.exe` and
`cohort-<version>-mac-arm64.zip`; the filenames in `SHA256SUMS.txt` match the
published assets exactly. Existing published releases are not rewritten.

## Branch preview builds

Run **Actions → Release** on any non-`main` branch to build unsigned / ad-hoc
signed test installers without editing tracked files:

- Version format: `<base>-<branch>.<YYYYMMDDHHmm>.g<sha6>` (UTC).
- Output: 14-day workflow artifacts only. Non-`main` branches never create a Git
  tag or GitHub Release.

## Related docs

See [Packaging & Distribution](./packaging.md) for local packaging commands,
output layout, and public code-signing requirements.
