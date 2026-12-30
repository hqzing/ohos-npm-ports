# Pipelines

## 1. Triggers and overall structure

| Workflow | Trigger | Responsibility |
|---|---|---|
| `pr-commit-count.yml` | PRs targeting main, on creation and subsequent updates | Requires exactly one commit per PR and rechecks when the source branch changes |
| `port-lint.yml` | PRs changing ports | Checks NPMBUILD, helper scripts, patches, and commit messages |
| `ci.yml` | Changes to ports or infrastructure, pushes to main, and manual dispatch | Builds automatically, downloads already published tarballs when inputs are unchanged, uses temporary Verdaccio, uploads artifacts, and runs configured consumer targets. After a green `conclusion`, an independent `publish` job on the allowlisted main branch performs the official release |
| `bump.yml` | Every Sunday at 00:00 UTC and manual dispatch | Uses the GitHub App to run `npm-ports bump-pr` for each port and creates an independent PR when no open PR exists |
| `ai-repair.yml` | A maintainer adds `request-ai-repair` to an automated or same-repository PR | Repairs builds in an isolated container, independently verifies the result, amends the original commit, and pushes to trigger full CI |
| `ai-port.yml` | A maintainer manually enters an upstream npm package name | AI creates a new port recipe and tests, then the App creates a single-commit PR after independent verification |

Port directories have the form `ports/<first-letter>/<name>` or `ports/<first-letter>/<name>@<version-line>`. Change detection builds matrices at this level. Manual dispatch builds every port by default and can be used to force a rebuild. Artifact replay still requires matching `sourceSha` and unchanged inputs.

## 2. Verify first, publish after approval

PRs created by humans automatically run full builds, temporary Verdaccio validation, and configured consumer targets after basic checks pass; no administrator approval is required for the build itself. Once the [GitHub App guide](github-app.md) is configured, PRs created by the bot and fixes pushed by AI automatically run the same checks. Maintainers review and merge to authorize a release. The `publish` job runs only on a main push in the allowlisted organization repository and after a fully green `conclusion`.

## 3. Protection for first-time external contributors

Non-bot PRs from authors associated as `FIRST_TIMER` or `FIRST_TIME_CONTRIBUTOR` require approval from required reviewers in the `external-ci` environment before full builds:

- Basic lint runs first to help administrators review the change.
- The approval job has no matrix and does not check out the PR. Each SHA requires only one approval.
- Ordinary contributors, maintainers, and bot PRs whose source repository matches the target repository bypass this approval. The exemption relies only on `pull_request.head.repo.full_name`, never on a branch name chosen by a contributor.
- No additional approval is required after merging to main.

This gate only prevents first-time external contributors from abusing expensive build resources. It does not change the main rule that all checks precede release review.

## 4. port-lint and change detection

`npm-ports lint` checks that NPMBUILD parses, versions and tags are valid, first-letter directories and publish names do not conflict, and artifact paths are safe. It also checks Bash syntax, orphaned patches, legacy `publish.sh`, legacy metadata aliases, version literals, duplicate global declarations, duplicate SHA-256 values, `readelf`, signing logic, consecutive blank lines, and direct publishing inside builds. `lint-commits` checks only commit messages that change `ports/**`. This is independent of the one-commit gate applied to every PR.

## 5. Builds, private registry, and artifacts

```sh
npm-ports package "${{ matrix.dir }}"
```

Then `npm-ports validate-publish` runs `npm-ports pack --no-build`. Normalize has already injected publish names, repository metadata, revision, and slot references after `package()`. The packer normalizes idempotently again, signs AArch64 ELF files in the publish directories using `/storage/Users/currentUser/.harmonybrew/opt/ohos-selfsign/bin/selfsign --force`, and creates tarballs. It then starts temporary Verdaccio, actually publishes, and installs every main and slot package. Uploaded tarballs are the exact exports from the private registry and pass integrity verification; no separate bottle is created.

### Which ports build and which download from npm

`detect-changes` first decides which ports must produce tarballs (`matrix`: changed ports and their dependents, or sentinel ports from `sentinel-ports.json` when only infrastructure changes; on main pushes, also ports whose versions are missing from npm so publishing can heal itself). It then splits them into two paths:

- `build-matrix`: Build from source when any of these conditions holds: a port directory other than `test.mjs` changed, a file in `build-infrastructure.json` changed (in which case the matrix contains only sentinels and changed ports), the version is absent from npm, or the run was a manual dispatch covering all ports.
- `fetch-matrix`: All remaining ports. The `fetch` job uses `fetch-published.mjs` to download published main and slot packages, verifies registry integrity, writes a manifest in the same format as build artifacts with `origin: "npm"`, and uploads them as `port-<name>` artifacts. Consumers do not need to distinguish the source.

`infrastructure.json` lists every file that triggers CI, while `build-infrastructure.json` is the subset that can change build outputs, including build steps in `ci.yml`, build code in `cli/`, and `tool-versions.json`. Infrastructure-only changes test only the sentinel ports in `sentinel-ports.json`, which must be lightweight ports with primary `test.mjs`. Build-infrastructure changes rebuild sentinels, while consumer-script and other test-infrastructure changes test already published packages from npm. Use manual dispatch when full verification is needed.

Two additional details:

- Slot packages exist only in build artifacts, so they are discovered from the main package's published dependencies. The discovered `@ohos-npm-ports/*` slot references at the same port version must match the number declared by NPMBUILD in `packages`; otherwise the run fails rather than skipping a slot.
- Changes to the `ci-runner:latest` image or the Homebrew formula index cannot be detected. After updating the image or toolchain, run a manual full build to confirm.

Packages fetched from npm are never published again because their versions already exist and are not in the publish list. `npm-ports publish` also rejects manifests with `origin: "npm"`.

On main pushes, the publish list includes only ports whose main package version returns 404 on npm. PRs and manual runs do not publish. `detect-changes` also outputs `publish-order`, placing prerequisites before dependents.

An independent `publish` job, not the build job, performs the release:

- It depends on `conclusion`, so no release happens if any build or consumer fails. Retry flaky failures with “Re-run failed jobs”. After a real fix is pushed, the publish list is recalculated from npm and missing versions are included automatically.
- It downloads this run's `port-*` artifacts and publishes the exact verified tarballs without rebuilding. `--expect-sha` requires the manifest's `sourceSha` to match the current commit.
- The job uses the `production` environment and `id-token: write` on a GitHub-hosted runner. npm CLI authenticates with OIDC Trusted Publishing and generates provenance automatically, without an npm token or credential file. Each published package must have a trusted publisher bound to this repository, `ci.yml`, and `production`. A new npm package needs its first version published through an account with 2FA and a trusted publisher configured before subsequent CI releases.
- Dependencies are published first, and any port failure stops the sequence. Within each port, slots are published before the main package. `--skip-existing` skips versions with identical content and fails on different content. If a dist-tag already points to a newer version, the older version is published with the `stale` tag instead of moving `latest` backward. See [Release incident handling](release-rollback.md).

The manifest records `sourceSha`, `portDir`, and each package's name, version, file name, and SHA-512. Changing only `test.mjs` does not trigger a new release.

## 6. Configurable consumer targets and conclusion

After `build` and `fetch` finish and first-time external approval passes, the `artifacts` job decides whether to start consumers. Consumers run only when build and fetch both succeed. Any failure causes `conclusion` to report the build error immediately instead of starting consumers that would lack artifacts.

`.github/consumer-targets.json` is the single list of enabled consumer targets. The default enables Windows x64, Linux x64/arm64, macOS arm64, and OpenHarmony arm64. OpenHarmony is required. Remove another target to disable its generic installation and functional test jobs temporarily, or add it back to restore full acceptance. The change is audited through the normal PR process and does not remove platform support from the runners or recipes.

Generic installation no longer requires `test.mjs`: `consumer-install` forms a matrix from the enabled desktop targets, while `consumer-install-openharmony` runs in ci-runner. They select ports from the build matrix, download this run's artifacts, publish and install main packages in temporary Verdaccio instances on each platform, check slots by `os` and `cpu`, verify all required packages, versions, and bins, and run `npm ci`. Full dispatch covers every port, ordinary changes cover affected ports, and artifact replay also runs without any port-specific entry point.

`test.mjs` provides additional functional verification. Each primary port runs real project or API tests on the enabled targets. Desktop operating systems compare baseline and overrides, while OpenHarmony verifies overrides. Comparisons ignore package name and version fields, which are validated separately, so identity metadata cannot make otherwise equivalent functional results fail. Slots and main packages come from the same manifest, and a missing `test.mjs` is not interpreted as skipping generic installation.

`conclusion` aggregates change detection, first-time external approval, builds, generic installation, and functional tests. Only enabled targets are required to succeed. Disabled jobs must be skipped and do not block publication. `publish` comes after `conclusion`, is not part of its result aggregation, and never runs on PRs.

## 7. Bump PRs

The bump workflow splits ports into batches of at most 200 so scheduled runs stay below GitHub's 256-configuration matrix limit. Within each batch, a failure does not stop the remaining ports. `bump-pr` handles one port at a time, requires a clean worktree, fast-forwards an outdated base only with `--ff-only`, and rejects unrelated commits. After each PR attempt it returns to the base branch so later ports in the same batch can proceed. It first lists open PRs and their changed files. If any open PR already changes the same port, it skips without updating or overwriting, regardless of whether the target version is newer or older. Otherwise it creates and pushes a branch for the target version without force-pushing. No update means no branch is created. The workflow uses no third-party PR Action and never runs `npm publish`.

Bump queries the npm registry only through `upstream`. Main ports follow their configured dist-tag, while `@` ports select the highest semver within their version line. When writing changes, it precisely updates `version`, `revision`, the main `source` and `sha256`, and resources referencing `${version}`, recalculating corresponding digests. It does not scan or rewrite patches or globally replace strings. Fixed resources are not changed with the main version. Ports whose npm prereleases have no reliable source mapping must disable automatic bump. An automatic update does not guarantee that upstream patches remain compatible, so contributors must review patches and run real builds.

After a build fails, a maintainer can add `request-ai-repair` to an automated upgrade, an automated new port, or a same-repository human PR targeting main. The PR must contain exactly one commit changing one port, including NPMBUILD, and the label actor must have write permission. The workflow removes the trigger label when starting. Check the PR Checks for status; no additional status labels are maintained. Fork PRs are not accepted by this credentialed repair flow.

AI can modify tracked source files in that port, including `test.mjs`, patches, and helper code, while preserving the target version. New source files must be explicitly written to the report directory using repository-relative paths. The host validates them before adding them to verification and treats other untracked files as build outputs. The workflow reads the latest completed failed CI and its failed job logs for platform and error context. The host independently runs `npm-ports lint`, `npm-ports package`, `npm-ports pack --no-build`, and `npm-ports test --no-build`, then applies the repair patch in a fresh clone, amends the original commit, and pushes with force-with-lease. Functional tests reuse build artifacts, so packing and testing do not compile again. AI runs through the image-provided `/opt/pi-coding-agent/bin/pi`, installed independently of Homebrew, and receives no App or repository credentials. An AI success claim cannot replace real verification. Failures on other desktop platforms are still validated by full CI after the push.

## 8. AI porting new packages

Maintainers enter an upstream npm package name, including scoped names, in the `AI port` workflow. The host first uses the same logic as `npm-ports create` to determine the short publish name, target version, source, and SHA-256, and checks actor permissions, existing ports, and duplicate PRs.

Before invoking AI, the workflow rejects an upstream package already represented by any port, a missing or unrecognized open-source license expression, or a source repository that is missing, inaccessible anonymously, or redirects to a login page. It also rejects packages with fewer than 1,000 downloads in the preceding seven days, or whose latest version was published more than one calendar year ago relative to the current UTC date. Exactly 1,000 downloads and a publication date exactly one year ago are accepted. These deterministic checks run before skeleton creation and do not use AI. Their evidence is retained for reviewers but is not included in the AI prompt. Packages with licenses outside the recognized SPDX expressions require manual review rather than automatic porting.

AI works only inside the target port and must explicitly declare the final NPMBUILD, `test.mjs`, and other source files. The host rejects changes outside that directory and changes to package identity or version, cleans undeclared build outputs, and independently runs `npm-ports lint`, `npm-ports package`, `npm-ports pack --no-build`, and `npm-ports test --no-build`. An AI success claim cannot replace real verification.

Only after verification succeeds does the workflow generate an App Token, apply the patch in a fresh clone of the latest main, push an `automation/port-*` branch with a single normal commit, and create a PR. It stops if main changed, a duplicate PR appeared, or the branch already exists, and never overwrites existing work. Failures are recorded only in the Actions summary and do not create incomplete PRs. The generated PR still requires full CI and human review.

## 9. Verification boundaries

Container builds and cross-platform consumers are not proof of on-device deployment. Signing, sandbox behavior, and application behavior on the target device still require separate verification.
