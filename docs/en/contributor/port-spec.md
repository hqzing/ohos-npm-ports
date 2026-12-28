# NPMBUILD Specification

This document defines the required port directory layout, NPMBUILD fields, lifecycle, and artifact rules. See the [npm-ports CLI](cli.md) for complete command usage and the [verification guide](verification.md) for validation requirements.

## 1. Port directories and naming

Each npm package has one port in its own directory, for example `ports/p/parcel-watcher`:

```text
ports/<first-letter>/<port>/
├── NPMBUILD                  # Required: metadata, artifacts, and complete lifecycle implementation
├── patches/                  # Optional
├── test.mjs                   # Required: consumer functional tests
├── README.md                 # Optional: port-specific limitations and on-device verification
└── slots/<slot>/             # Optional: slot helpers sharing version and revision
```

Port directories use the **short publish name**, and the main package is `@ohos-npm-ports/<pkgname>`. Scoped upstream packages are flattened by default. For example, `@ast-grep/napi` maps to `ports/a/ast-grep-napi`, while the `upstream` field remains exactly `@ast-grep/napi` rather than being inferred from the directory. Lint rejects different upstream packages that map to the same short name, so choose an unambiguous name when necessary.

Ports use rolling updates, and each directory keeps only the latest version's data. To retain a version line, add an `@<version-line>` suffix to the package name and register it as a separate port, such as `ports/l/lightningcss@1.32`.

Version-line suffixes usually use `@major`, `@major.minor`, or a complete version suffix. For 0.x, retain at least the minor version. The `@` suffix is not part of the npm package name and must use a dist-tag other than `latest`. Confirm that an older version line is actually needed before adding it.

`README.md` is only for port-specific usage, limitations, and on-device verification. Do not repeat generic build or CI procedures, and do not record the current version or revision there.

## 2. Metadata and declarations

NPMBUILD is a Bash package recipe loaded by `npm-ports`. Its basic structure is:

```bash
#!/usr/bin/env bash
pkgname="example"
upstream="@upstream/example"
version="1.2.3"
revision=1
dist_tag="latest"
packages=("build/example-${version}")

prepare() {
  # Install tools, download, verify, and extract.
}
build() {
  # Compile and optionally apply source patches.
}
package() {
  # Generate the publish directories declared by packages and verify layout and loader wiring.
}
```

Required fields are `pkgname`, `upstream`, `version`, `revision`, `dist_tag`, `packages`, and `build()`. `packages` lists every artifact in publish order. The main package declares only an output directory, with its publish name derived from `pkgname`, and that directory must be under `build/`. Other packages use `publish-name:output-directory`. Independent slot outputs live under `slots/<slot>/build/`, for example `@ohos-npm-ports/example-openharmony-arm64:slots/openharmony-arm64/build/example-openharmony-arm64-${version}`. Every port must have exactly one main package output, and every publish name must be in the `@ohos-npm-ports/` scope. `prepare()` and `package()` are optional and skipped when absent.

Place pure declarations such as version, source URL, SHA-256, and shared paths before lifecycle functions, and define each variable only once. Use `${version}` for the current port's upstream version and `${pkgname}` for its short publish name instead of repeating them in hooks. `prepare()` and `package()` must not redeclare the same source parameters. Pin cross-port dependency versions separately instead of using the current port's revision.

The framework provides `NPMBUILD_WORK_DIR=build` in the main package directory and `NPMBUILD_WORK_DIR=slots/<slot>/build` in an independent slot directory, creating the directory before hooks run. Keep intermediate files and release artifacts there instead of choosing separate workspace layouts. `NPMBUILD_DIR` is always the main port directory, while `NPMBUILD_SLOT_DIR` is the current main or slot directory. Locate patches and other inputs through these variables.

Use `lower_snake_case` for the port's own local variables, such as `build_dir`, `source_dir`, `archive_dir`, and `slot_name`. Use uppercase only for `NPMBUILD_*` variables supplied by `npm-ports` or environment variables required by external tools and subprocesses, such as `PATH`, `CARGO_HOME`, and `CC`. Do not rewrite those environment variables merely for stylistic consistency.

## 3. Sources and resources

Declare `source` and `sha256` in pairs. Use the singular `resource` keyword for additional downloads, with an independent name, URL, and SHA-256 for each resource:

```bash
source="https://registry.npmjs.org/example/-/example-${version}.tgz"
sha256="64-character lowercase hexadecimal digest"
resource "source_archive" \
  "https://github.com/example/example/archive/v${version}.tar.gz" \
  "64-character lowercase hexadecimal digest"
resource "pinned_tool" \
  "https://example.com/tool-1.0.0.tar.gz" \
  "64-character lowercase hexadecimal digest"

prepare() {
  extract_source "$NPMBUILD_WORK_DIR/example"
  extract_resource "source_archive" "$NPMBUILD_WORK_DIR/source"
  extract_resource "pinned_tool" "$NPMBUILD_WORK_DIR/tool"
}
```

Use `extract_source` and `extract_resource` for ordinary source archives. These helpers verify SHA-256, clean the destination, extract, and strip one top-level directory by default. Use `--strip-components=N` to change the depth, or append tar options such as exclusion rules after `--`. Use `fetch_source` and `fetch_resource` when you need the original tarball or custom extraction. Do not write separate `curl` downloads and SHA-256 checks in hooks. Resource names use `lower_snake_case`, and resource metadata is available as `${resource_<name>_url}` and `${resource_<name>_sha256}`.

Downloads are cached by SHA-256 in `${NPM_PORTS_CACHE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/npm-ports}/downloads`. Cache hits are verified again. Main packages, slots, and repeated builds share the cache on the same filesystem, but CI does not save caches across jobs. `npm-ports clean <port>` deletes the main and independent slot `build/` and `artifacts/` directories while preserving the port, patches, tests, and download cache.

Preview lines can set `upstream_tag`. If a source tag only needs the npm prerelease suffix removed, use the Bash expression `${version%%-*}` in the source directory or resource URL. Bump first calculates the resource URL and digest from the base semver. If that URL returns 404 for a prerelease, Bump retries with the full prerelease version in place of `${version%%-*}`. No additional version variable is needed. When an npm prerelease has no reliable mapping to a source tag or commit, set `bump=false` and explain the coupling so automatic upgrades cannot create mismatched PRs. Independent version variables, fixed toolchain versions, and commit-pinned resources must be upgraded by maintainers and must not change with the main version.

## 4. Lifecycle and execution rules

The lifecycle is `prepare() → build() → package() → normalize`:

- `prepare()` installs tools, downloads, verifies, and extracts sources.
- `build()` compiles, optionally applies source patches, and verifies sources and build results.
- `package()` generates the publish directories declared by `packages`, verifies file layout, loader wiring, and port-specific manifest constraints, and keeps the bare upstream version in the artifacts.
- Normalize injects and verifies all publish names, repository metadata, final release versions, and slot references for the port. Patches and generated manifests do not need to maintain these fields.

`npm-ports` automatically runs through the phase required by each command. Do not chain later phases manually inside hooks. Put build assertions in `build()` or `package()`; there is no separate `check()` phase. Normalize enforces generic constraints such as publish names, final versions, and slot references, so ports do not need to repeat them.

Hooks for the main package or a slot run sequentially in one Bash process, so variables, environment, and the current directory can carry through that sequence. Normalize runs in the same process and does not create another environment boundary. Main and slot packages use separate processes. The order of `packages` affects only staging and publish order.

Normalize injects revision and updates slot references. During `pack`, the framework signs AArch64 ELF files in the publish directories and aborts on signing failures. Contributors do not need to handle signing or invoke `readelf` in NPMBUILD. Ports are still responsible for loader and real functional verification.

Do not run `npm publish` inside NPMBUILD. `npm-ports` generates and publishes npm tarballs.

Verify real installed `require()`, API, CLI, and project behavior in an independent `test.mjs`, which every port must provide. The file default-exports a function that receives a context and returns `{ result, assets? }` without manually writing a report. The runner supplies `requirePackage`, `importPackage`, `resolvePackage`, `run`, `mode`, `version`, `revision`, and `projectDir`. Use a named export `setup(context)` for pre-install preparation and declare `// @test-setup: true`. Complex checks can use additional files inside the port instead of moving test code back into NPMBUILD.

## 5. Version and revision

Use `version` and `revision` as follows:

- `version` contains only the upstream version. `revision` starts at 1, and the final package version is `<version>-<revision>`.
- Revision is a release version number, not a rebuild switch. Format-only changes do not require an increment. A new artifact for the same upstream version requires an increment before it can be published.
- The global `revision` is the only source of the current port revision. NPMBUILD must not copy or use this variable or construct the final release version itself. `test.mjs` receives `version` and `revision` with the same meanings in its context; use `${version}-${revision}` when the final version is needed.
- The current port's main package, slots, build assertions, and patches use only the bare `${version}`. Patches must not change their own package.json version fields or retain fixed upstream versions as hunk context, which would make them fail on every upgrade.
- Cross-port dependencies are independently pinned external coordinates and must include the dependency's complete published version, including its revision.
- Reset revision to 1 after an upstream upgrade, and increment it only for porting fixes. See the [npm-ports CLI](cli.md#upstream-upgrades-and-revisions).

All artifacts must be in the `@ohos-npm-ports/` scope, and the main package must be `@ohos-npm-ports/<pkgname>`. Normalize sets `repository` and its `directory` field uniformly. Patches must not change package.json `name`, `description`, or `repository` fields.

## 6. Slot packages

Do not create independent ports for platform slots. Keep patches and other slot helpers in `slots/<slot>/` inside the main port, implement `slot_<slot>_<phase>()` hooks in the same NPMBUILD, and list slots before the main package in `packages`. Replace non-alphanumeric characters in slot names with underscores. For example:

```bash
packages=(
  "@ohos-npm-ports/example-openharmony-arm64:slots/openharmony-arm64/build/example-openharmony-arm64-${version}"
  "build/example-${version}"
)
slot_openharmony_arm64_build() {
  # Use NPMBUILD_WORK_DIR to build the slot.
}
```

The main package and slots share version and revision and go through build, pack, artifact, private-registry validation, and release together. `NPMBUILD_DIR` is always the main port directory, `NPMBUILD_SLOT_DIR` is the current main or slot directory, and `NPMBUILD_WORK_DIR` is the corresponding `build/` subdirectory.

## 7. Patches and static constraints

Ports and patches must also follow these static constraints:

- Name patches `NNNN-description.patch` and apply them in NPMBUILD hooks. The build environment provides GNU patch, so no extra verification of patch markers is needed to guard against toybox no-op behavior.
- Regenerate diffs after changing a patch and preserve normal context. Lint rejects zero-context insertions into existing files but allows new files.
- Use idempotent helpers for simple manifest changes instead of maintaining large patches that drift with upstream versions:
  - Published files: `manifest_add_files package.json <paths...>` appends paths, while `manifest_set_files package.json <paths...>` replaces the published file list.
  - Install scripts: `manifest_remove_script package.json <names...>` removes named scripts, while `manifest_clear_scripts package.json` clears `scripts`.
  - Dependencies: `manifest_set_dependency <field> package.json <name> <value>` sets a dependency, `manifest_remove_dependency <field> package.json <names...>` removes dependencies, and `manifest_pin_dependencies <field> package.json <version>` updates all existing dependencies in that field to the same version. Supported fields are `dependencies`, `devDependencies`, `optionalDependencies`, and `peerDependencies`.
  - Imports: `manifest_set_import package.json <#name> <target>` sets an imports mapping.
- Slot and alias versions always reference `${version}`, and normalize injects the final revision.
- Complex structural changes still use patches.
- Keep assertions for loader wiring, platform behavior, and other porting constraints even when patches apply successfully.
- Every port must pass `npm-ports lint`. See the [npm-ports CLI](cli.md#queries-and-static-checks) for the exact checks.
- Lint does not prove that upstream patches still apply. After adding, upgrading, or revising a port, complete a real build and verification as described in the [verification guide](verification.md).
