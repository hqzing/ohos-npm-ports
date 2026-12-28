# npm-ports CLI

The `npm-ports` command-line tool creates, edits, builds, checks, packs, and rolls forward NPMBUILD ports.

## Setup and port arguments

Run this command in the repository root:

```sh
export PATH="$PWD/cli:$PATH"
```

Then use `npm-ports <command>`. `<port>` can be a short publish name, a version-line short name, or a full port directory. For example:

```sh
npm-ports info parcel-watcher
npm-ports info lightningcss@1.32
npm-ports info ports/p/parcel-watcher
```

## Create and edit ports

```sh
npm-ports create <upstream> [--set-name <port>] [--set-version <version>] [--no-fetch]
npm-ports edit <port>
```

`npm-ports create` accepts an upstream npm package name, such as `is-number` or `@parcel/watcher`:

- By default, it queries the registry for the latest version and tarball, then downloads the tarball to calculate its SHA-256.
- `--set-name` overrides the default short publish name. Scoped upstream names are flattened from `scope/name` to `scope-name`.
- `--set-version` selects a specific upstream version instead of the latest one.
- `--no-fetch` skips registry access, leaving any undetermined version and SHA-256 for manual entry.
- It generates `ports/<first-letter>/<port>/NPMBUILD` and a minimal `test.mjs`, without overwriting existing ports.
- The skeleton includes download verification, extraction, basic publish-name rewriting, and installed package name and version checks. Porting patches, actual build logic, and real functional tests still need to be completed.

Both `npm-ports create` and `npm-ports edit` open the NPMBUILD. The editor is selected from `VISUAL`, then `EDITOR`, and defaults to vim. `npm-ports edit` accepts exactly one port and also supports version-line short names.

Maintainers can also enter an upstream package name manually in the `AI port` workflow. AI completes the port and tests, then creates a PR after independent verification. See [Pipelines](../maintainer/pipeline.md#8-ai-porting-new-packages).

## Queries and static checks

```sh
npm-ports list
npm-ports info <port|--all> [--json]
npm-ports lint [port|--all]
```

`npm-ports list` lists all ports. `npm-ports info` shows upstream metadata, versions, dist-tags, and artifacts.

`npm-ports lint` checks metadata, first-letter directories, publish-name collisions, artifact paths, Bash syntax, orphaned patches, legacy `publish.sh`, legacy metadata aliases, version literals, duplicate global declarations, duplicate SHA-256 values, `readelf`, signing logic, consecutive blank lines, and direct publishing inside builds. It cannot replace a real build or prove that upstream patches still apply.

## Build, test, and pack

```sh
npm-ports clean <port>
npm-ports prepare <port>
npm-ports build <port>
npm-ports package <port>
npm-ports test <port> [--no-build]
npm-ports pack <port> [--no-build]
```

`npm-ports clean` accepts one port and deletes the main and independent slot `build/` and `artifacts/` directories while preserving source files and the download cache. Run clean before a fresh build instead of guessing which output directories to delete.

Build commands run through `prepare() → build() → package() → normalize` as needed:

- `npm-ports prepare` runs `prepare()`.
- `npm-ports build` runs `prepare()` and `build()` automatically.
- `npm-ports package` also runs `package()` and its artifact assertions, then injects all publish names, repository metadata, final release versions, and slot references for the port.
- `npm-ports test` packs, installs through a temporary registry, and runs the port's `test.mjs` on the current platform. `--no-build` reuses existing artifacts.
- `npm-ports pack` runs the complete lifecycle, signs AArch64 ELF files in the publish directories, and creates npm tarballs. `--no-build` reuses the publish directories.

Build assertions belong in `build()` or `package()`. Installed functional tests live in `test.mjs`; there is no separate `check()` phase. Hooks for the main package or a slot run in the same Bash process, while different slots are isolated. Declare slots in the main NPMBUILD rather than creating independent ports. See the [NPMBUILD specification](port-spec.md) for fields, hooks, and execution rules.

## Upstream upgrades and revisions

```sh
npm-ports bump <port|--all> [--write] [--registry URL]
npm-ports bump-pr <port> [--base main]
npm-ports revision <port> [--set N]
```

These commands check upstream versions, create upgrade PRs, and increment port revisions:

- `npm-ports bump` queries dist-tags and version lists from the npm registry using `upstream`. Main ports follow their configured dist-tag, while `@` ports select the highest semver within their version line. Preview lines can use `upstream_tag`.
- `npm-ports bump --write` precisely updates `version`, the main `source` and `sha256`, and `resource` declarations that reference version fields. It recalculates download digests and resets revision to 1. Resources with independent version variables, fixed toolchain versions, or pinned commits remain unchanged. It does not globally replace comments, ordinary build arguments, or patches.
- Use `bump_<variable>` to map a port variable to an upstream manifest field, for example `bump_vips_version="config.libvips"`. Bump reads that field from the target version, selects a value satisfying the minimum version requirement, and updates the digest of any resource referencing that variable.
- If a source tag only needs the npm prerelease suffix removed, use the Bash expression `${version%%-*}` in the source directory or resource URL. Bump computes the resource URL and digest using the base semver first. If that URL returns 404 for a prerelease, Bump retries with the full prerelease version, without an additional version variable.
- Set `bump=false` when an npm prerelease has no reliable mapping to a source tag or commit, preventing automatic upgrades from creating mismatched PRs.
- `npm-ports bump-pr` handles one port at a time: it updates the port, names a branch for the target version, commits, pushes, and creates a PR. The configured GitHub App supplies credentials. If an open PR already changes the same port, bump-pr skips it regardless of version or author and never force-pushes or overwrites that PR.
- `npm-ports revision` increments the port revision while keeping the upstream version unchanged. The final package version is `<upstream version>-<revision>`.
- Revision is a release version number, not a rebuild switch. Increment it only when new artifacts need publishing. Format-only changes do not need it, but a new artifact for the same upstream version requires it because npm does not allow overwriting published versions.

Run a real build after an upgrade or revision instead of changing only metadata. Patch compatibility still requires human review and verification.

## Publish and validate

```sh
npm-ports publish <port> [--dry-run] [--registry URL]
npm-ports validate-publish <port>
```

`npm-ports publish` publishes only verified tarballs and does not rerun the lifecycle. Use `--dry-run` or a temporary Verdaccio instance for routine validation. Official releases are performed by the release workflow; never run `npm publish` inside NPMBUILD.

`npm-ports validate-publish` packs all artifacts, publishes them to a temporary Verdaccio instance, verifies tarballs and integrity, and installs them into a clean directory. See the [verification guide](verification.md) for the recommended check order. Run `npm-ports --help` for the full command overview.
