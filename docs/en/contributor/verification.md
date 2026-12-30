# Verification

A successful build does not prove that a package works. A native addon can compile and be signed correctly yet still crash during a real `require()` because of an incorrect loader branch. Verification includes build-time assertions, publish-and-install checks, and consumer functional tests, but each port has only one functional test entry point: `test.mjs`.

## 1. Build-time assertions

NPMBUILD no longer has a separate `check()` phase. Source and artifact assertions belong in the corresponding lifecycle phases:

1. `build()` verifies source hashes, required porting constraints, compilation results, and upstream tests.
2. `package()` verifies the published file layout, loader wiring, port-specific manifest constraints, and entry-point syntax.
3. Normalize injects and verifies package names, repository metadata, final release versions, and slot references for every published package. Ports do not need to repeat these generic assertions.

`npm-ports package` automatically runs `prepare()`, `build()`, `package()`, and normalize. Artifacts still have the bare upstream version when `package()` finishes, and the framework then normalizes them. Signing and `readelf` checks do not belong in NPMBUILD. `npm-ports pack` handles AArch64 ELF signing uniformly.

Real `require()`, API, CLI, and project behavior that requires an installed package belongs in `test.mjs`, not in a duplicate set of consumer tests during the build. `npm-ports lint` only checks structure and cannot replace real verification.

## 2. Pre-submit local verification

Run these checks for one port inside the ci-runner container:

```sh
npm-ports lint <port>
npm-ports package <port>
npm-ports validate-publish <port>
```

- `npm-ports lint` checks the port structure and static constraints.
- `npm-ports package` runs the complete build lifecycle, package assertions, and normalize.
- `npm-ports validate-publish` packs all artifacts, publishes them to a temporary Verdaccio instance, verifies tarballs and integrity, and installs them into a clean directory.

Run `npm-ports clean <port>` first if old build outputs could affect the result. Clean preserves source files and the download cache but deletes artifacts, so you must rebuild instead of immediately using `--no-build`.

Every port must provide `test.mjs` and run:

```sh
npm-ports test <port>
```

By default, `npm-ports test` rebuilds and packs, then installs through a temporary registry and runs functional tests on the current platform. If artifacts from the current source already exist, use `npm-ports test <port> --no-build` to reuse them. For routine publish checks, use `npm-ports publish --dry-run` or a temporary Verdaccio instance, never the central npm registry.

`test.mjs` default-exports a test function and returns `{ result, assets? }`. The runner provides context including `requirePackage`, `importPackage`, `resolvePackage`, `run`, `mode`, `version`, `revision`, and `projectDir`. `version` and `revision` have the same meanings as in NPMBUILD. Use `${version}-${revision}` when the final release version is needed. Load installed packages through this context instead of relying on the repository's `node_modules`, and do not write report files manually. Additional test helpers can live in other files inside the port.

For pre-install preparation, use a named export `setup(context)` and declare `// @test-setup: true` at the top of the file. Setup runs before `npm install` and `npm ci`, and can add dependencies or prepare fixtures.

## 3. CI verification boundaries

Builds run inside the ci-runner container. Passing in the container does not prove that a package can be deployed to a device. It does not cover:

- Sandbox behavior differences on commercial HarmonyOS devices.
- On-device code-signing verification details.
- Performance and stability under real production workloads.

Perform additional on-device verification for the target environment before release.

## 4. Pre-release private-registry validation in CI

After each port build, CI runs `npm-ports pack --no-build` for every artifact declared by NPMBUILD and publishes the results to a temporary Verdaccio instance:

- The package list from the dry run must match the actual local publish.
- Main packages and slots are published in `packages` order.
- Tarballs downloaded from the registry must come from that temporary registry, and their SHA-512 integrity values must match.
- Run `npm install`, including install scripts, in a clean directory.

This step runs on both PRs and pushes and never publishes to the central npm registry. Once it passes, the same tarballs and manifest are uploaded as the `port-<port>` artifact and retained for 7 days. It proves that a package can be published and installed, not that its functionality is correct.

## 5. Multi-platform consumers

Every port enters the generic install matrix for the targets enabled in `.github/consumer-targets.json` and must provide `test.mjs`. The default targets are Windows x64, Linux x64/arm64, macOS arm64, and OpenHarmony arm64. OpenHarmony is required. Other targets can be removed temporarily to reduce runner demand and added back to restore their checks. Disabled targets do not start jobs and are not required by `conclusion`.

The runner selects ports from the build matrix, verifies artifact integrity, installs main packages through a temporary Verdaccio instance, checks slots by `os` and `cpu`, verifies installed versions and bins, and then runs `npm ci`. A full dispatch covers every port, while ordinary changes cover affected ports. Changes limited to CI or consumer scripts only test the sentinel ports in `sentinel-ports.json`; use manual dispatch for full validation. When only consumer scripts change, sentinels are not rebuilt and the published packages from npm are tested instead. CI enforces functional test coverage with `CONSUMER_REQUIRE_ALL=true` and fails when a required file is missing.

`test.mjs` verifies real APIs, CLIs, loading behavior, and project behavior. Configured primary ports run functional tests on the enabled targets. On desktop operating systems, the runner compares baseline and overrides results; on OpenHarmony, it verifies overrides. Slots use artifacts from the same port and do not get separate port jobs. Generic installation and functional tests complement each other, and passing one cannot replace passing the other.
