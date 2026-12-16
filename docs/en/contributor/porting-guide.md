# Choosing a Porting Path

If an npm package cannot be installed or run on OpenHarmony, use the following decision process before writing any patches.

## 1. Check upstream support

The Node.js runtime already supports OpenHarmony (see the [official documentation](https://github.com/nodejs/node/blob/main/BUILDING.md)), but this does not imply support in every npm package, especially packages with native addons (`.node`).

**Check whether the latest upstream version has an `openharmony` branch.** Inspect loader source files such as `js-binding.js`, `binding.js`, and `lib/*.cjs` for checks like `process.platform === 'openharmony'`, and look for platform packages named `openharmony-arm64` or `linux-arm64-ohos`. Naming differs across toolchains, so check both. If upstream already supports the platform, users should simply upgrade and this repository does not need to intervene.

Only after confirming that upstream does not yet support the platform should this repository include the package. The `@ohos-npm-ports` ecosystem should remain self-contained and avoid depending on artifacts from other third-party scopes, which would leave users unsure which package to install.

## 2. Failure types and repair models

### 2.1 Missing platform binaries

A native addon may publish prebuilt binaries only for darwin, Linux (glibc), and win32, but not OpenHarmony. Always build the OpenHarmony artifact from source inside the container (see the toolchain notes below and [Porting native npm packages](build-frameworks.md) for framework-specific details). Put the result into the repackaged npm directory, then use `npm-ports pack` to sign it and create the tarball.

OpenHarmony artifacts must be built from source. Prebuilt artifacts for other platforms may be reused and distributed after their origin, ABI, signature, and functionality have been verified. Never substitute another platform's artifact for the OpenHarmony target.

### 2.2 `dlopen` failures or SIGSYS crashes

If a native binary exists but fails to load or crashes at runtime, check for these common causes:

- **Missing signature**: Commercial HarmonyOS distributions verify ELF code signatures, and unsigned `.node` modules cannot load on HarmonyOS PCs. `npm-ports pack` signs AArch64 ELF files in the publish directory, so normal releases do not contain unsigned files. Copying intermediate build outputs directly to a HarmonyOS PC without running `npm-ports pack` can cause signature-related loading failures.
- **Unresolved UND symbols during dlopen**: The OpenHarmony musl dynamic linker does not use lazy binding. Every referenced but undefined symbol in a `.so` or `.node` file must resolve at dlopen time; one missing symbol causes the entire load to fail, even if that symbol is never called. This often happens when an addon depends on a symbol missing from musl, such as `pthread_tryjoin_np`. Add a weak declaration and a runtime null-check fallback. Use `__attribute__((weak))` in C/C++ and `.linkage = .weak` with an `orelse` fallback in Zig.
- **Unconditional syscall probes killed by the kernel**: Some syscalls, such as `fanotify_init` and `close_range`, return SIGSYS rather than ENOSYS on OpenHarmony. Code that probes before choosing a fallback never reaches its error branch. Detect the kernel type at runtime, for example with `uname()` to recognize HongMeng/HarmonyOS, skip the probe, and use the upstream fallback path. Many projects already have a similar special case for Android that can be reused.
- **Modules loaded with dlopen cannot resolve symbols from the main executable**: OpenHarmony's dynamic linker isolates namespaces, so a module loaded with dlopen does not see symbols exported by the main binary by default. This affects plugin mechanisms in projects such as zsh, Ruby, and Perl. Link with `-Wl,-z,global` to restore global symbol visibility similar to standard Linux.
- **C++ ABI boundaries**: The caller and host must use the same C++ standard library implementation, either libstdc++ or libc++. Different mangled names cannot be bridged by a compiler option. An addon compiled against one implementation cannot load into a Node.js binary using the other.

## 3. Toolchain notes

Each toolchain has different requirements:

- **Rust**: The container's `rustc` host triple is already `aarch64-unknown-linux-ohos`, so `cargo` and `napi build --platform` build natively without a cross target. Different napi-rs major versions support OpenHarmony hosts differently. The 2.x series may not recognize an OpenHarmony host; bypass `napi build`, use `cargo build --release`, and rename the artifact to the file name expected by the loader. The 3.x series uses the fixed platform name `openharmony-arm64`. Loader naming also varies between `openharmony-arm64` and custom `linux-arm64-ohos`, so read the target package's loader before choosing a name.
- **Zig**: Cross-compile for `aarch64-linux-musl`, not `aarch64-linux-ohos`. The latter references `__emutls_get_address`, which is absent from OpenHarmony libc and prevents the binary from running. The `aarch64-linux-musl` result has the same structure as upstream's official musl build and can be reused directly.
- **Go**: Static compilation may work when cgo is disabled and dependencies allow it. cgo or dynamic dependencies require additional library-path and signing work. Use `-ldflags="-s -w" -trimpath` to reduce binary size.
- **Patching vendored dependencies**: Some older Rust crates, including certain `nix` versions, have no OpenHarmony target support, while a project's `^0.x` semver requirement prevents a direct upgrade. Vendor a newer source version and patch it through `[patch.crates-io]` or by replacing the version in the vendor directory. `[patch.crates-io]` itself cannot cross a 0.x minor-version boundary, so changing only the version number in `Cargo.toml` is insufficient.
- The `ci-runner` image already includes `git`, so both `git clone` and `git submodule` are available; `oxlint-tsgolint` uses this to fetch the `typescript-go` submodule. When no submodules are needed and only a tagged source archive is required, downloading the tarball directly from `codeload.github.com` with `curl` is faster and uses fewer resources. Both approaches are valid; choose as needed.

## 4. npm ecosystem notes

When installing, loading, and repackaging npm packages, also keep these behaviors in mind:

- `npm install file:<directory>` installs a symlink and does not install that package's own dependencies. Run `npm pack` first and install the resulting tarball for normal dependency resolution.
- Tarballs published by this repository are signed during `pack`, so consumers do not need an additional postinstall signing hook. Using a build directory that has not been packed does not count as a signed artifact.
- If the upstream `package.json` has a `packageManager` field, such as `pnpm@x`, and that package manager has no corresponding OpenHarmony release, remove the field when repackaging. Otherwise consumers may fail to resolve an executable for their platform.

For framework-specific packaging details, see [Porting native npm packages](build-frameworks.md).
