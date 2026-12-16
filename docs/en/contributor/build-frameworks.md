# Porting Native npm Packages

Native npm packages involve native code compilation, binary distribution, and runtime loading. This guide describes common artifact types, distribution models, and build tools. See the [NPMBUILD specification](port-spec.md) for directory and version rules.

## 1. Final artifact types

Start by identifying how the package runs:

- Pure JavaScript packages need no native compilation. Focus on ensuring that the runtime does not hard-code platform names.
- Node addons (`.node`) must be discoverable by the loader and actually load through `require()`. Checking only that an ELF file exists is insufficient.
- Standalone executables do not go through `require()`. Focus on architecture, executable paths, permissions, and signing.

## 2. Binary distribution models

### 2.1 Bundled in the main package

Use this model when the loader already supports a fixed path, or when a patch can make OpenHarmony use a fixed path. Compile during the build and copy the result into the final package directory, then verify it with a real `require()`. `npm-ports pack` handles signing uniformly.

Example: `ports/p/parcel-watcher`. It places the OpenHarmony binding in the upstream loader's fallback path while other platforms continue using upstream platform packages. Independent slots are built in the same NPMBUILD.

### 2.2 `prebuilds` + `node-gyp-build`

Use this model when the loader searches `prebuilds/<platform>-<arch>/`. File names and directories must follow the loader's actual rules.

When upstream uses `prebuild` + `prebuild-install`, installation usually requires access to a GitHub release. Replace it with `prebuildify` + `node-gyp-build`: build the OpenHarmony artifact during the build, obtain and verify artifacts for other platforms when needed, and ship everything in the package. This avoids remote downloads or local compilation during installation.

Examples: `ports/s/sqlite3` and `ports/b/bufferutil`.

### 2.3 Platform-specific binary subpackages

Use this model when upstream already splits packages by platform, or when the main package and binaries must be published independently. The main package references the OpenHarmony subpackage through `optionalDependencies`, and the subpackage contains only the platform binary and a minimal `package.json`.

Subpackage names, versions, entry points, and file names must match the main package loader. Declare the publish name in `packages` as `publish-name:output-directory`; the framework injects it uniformly, so it does not need to be maintained in patches or generated manifests. Build subpackages under `slots/` in the main NPMBUILD, sharing version, revision, artifacts, and the release process with the main package. Do not create separate ports for slots, and do not validate a subpackage without also loading its main package in a clean project.

### 2.4 Remote downloads during installation

Avoid this model. Depending on external releases during installation increases network failure and supply-chain verification risks. If it cannot be eliminated, document the dependency, failure fallback, supported scope, and why the artifacts cannot be shipped with the package.

## 3. Build tools

### 3.1 node-gyp family

A `binding.gyp` file or a build script that invokes node-gyp indicates this family. `nan` and `node-addon-api` are addon API layers and do not change the distribution model.

- No upstream prebuild: run `node-gyp rebuild` during the build and place the `.node` file in the main package or platform slot.
- Upstream uses node-pre-gyp: verify platform identifiers, directories, and file names to avoid remote downloads during installation.
- Upstream uses prebuildify + node-gyp-build: add the OpenHarmony artifact according to the loader's rules.

### 3.2 napi-rs family

Choose commands based on the current `@napi-rs/cli` support for OpenHarmony:

- If supported, use `napi build --platform` and verify the generated file name and loader path.
- Otherwise, use `cargo build --release` to produce a cdylib and place it according to the loader's rules. A `.so` file name alone does not prove the result is correct; it must actually load.

Examples: `ports/l/lightningcss` and `ports/t/tailwindcss-oxide` use napi builds, while `ports/r/resvg-resvg-js` and `ports/a/ast-grep-napi` use cargo directly.

### 3.3 Custom toolchains

When using a custom toolchain, check the following:

- Rust CLIs and native libraries: confirm that dependencies support `aarch64-unknown-linux-ohos`, and handle system calls and vendored dependency differences.
- Go binaries: static compilation may work when cgo is disabled and dependencies allow it. cgo or dynamic dependencies may require additional library-path handling.
- Zig, Bun, and other toolchains also require verification of the final packaged artifacts, not just temporary files in the build directory.

Examples: `ports/t/turbo`, `ports/p/pnpm`, `ports/o/oxlint-tsgolint`, and `ports/t/typescript`.

## 4. Pre-release checks

After building, check the release artifacts in this order:

1. Source and upstream package origins are fixed and have checksums.
2. Patches actually apply, and key changes are visible in the artifacts.
3. `package.json` has the correct name, version, entry points, and dependencies.
4. AArch64 ELF files are signed by `npm-ports pack`; no signing logic is needed in NPMBUILD.
5. The loader selects the OpenHarmony artifact.
6. `npm-ports pack` and temporary Verdaccio installation pass, and the package actually loads in a clean project.
