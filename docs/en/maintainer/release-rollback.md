# Release Incident Handling

## Principle: never unpublish; always move forward

npm explicitly discourages `npm unpublish`. If another project has installed or cached a release, or locked it in a lockfile, unpublishing can break that project's build without warning. **This repository does not unpublish releases.** Handle incidents using the following forward-fix approaches.

### 1. Mark the bad version with `npm deprecate` and publish a fixed revision

```sh
npm deprecate @ohos-npm-ports/<port>@<bad-version> "Explain the problem and which version to use instead"
```

`deprecate` does not prevent projects that already locked the version from continuing to install it, avoiding new breakage, but it warns users during `npm install` and encourages them to upgrade. Fix the port's patches or build, then run `npm-ports revision <port>` to increment the revision. The packager generates `<upstream version>-<N+1>` and synchronizes slot references. Merge and publish the fixed version through the normal process.

### 2. Move a dist-tag back (if the bad version is already `latest`)

```sh
npm dist-tag add @ohos-npm-ports/<port>@<previous-good-version> latest
```

Point `latest` back to the previous good version so new installations do not default to the bad one. Users who already installed the bad version or locked it in a lockfile are unaffected by this step, which is why the `deprecate` warning is still needed.

## Interrupted or duplicate releases: no manual republishing

CI decides whether to publish based on whether a version exists on npm, not on what a commit changed:

- On every main push, CI checks the main package of each port in the build matrix using `npm view @ohos-npm-ports/<port>@<version>`. **Only versions returning 404 are published.** Network, authentication, and other errors fail the check and are not interpreted as unpublished.
- Slot packages are published before the main package. If the main package is visible on npm, its slots have already been published. If the main package was not published, `latest` will not point to a version missing its slots.
- `npm-ports publish --skip-existing` checks each package again: if the version exists and its integrity matches the tarball being published, it is skipped. This makes reruns idempotent and covers another run publishing between the check and this publish. **An existing version with different integrity is an error** because the same version number already contains different content. Bump the revision instead of overwriting it.

No manual publishing is needed in these cases:

| Situation | Action |
|---|---|
| The `publish` job fails or is cancelled | Rerun the run; already published versions are skipped. The next main push affecting that port also publishes any missing versions automatically. |
| A build or consumer fails and nothing is published | This is expected. Rerun the failed job or fix and push again; missing versions are published after the checks pass. |
| An older version is published after a newer one | Tags are not moved backward. If the dist-tag already points to a newer version, the older version is published with the `stale` tag. |
| Only CI, `test.mjs`, documentation, or directory names changed | The version is unchanged and already exists on npm, so no publish is attempted. |
| A patch or NPMBUILD changed without bumping revision | Nothing is published after merging. PR port-lint emits a warning; run `npm-ports revision <port>` to add the revision. |
| `already published with different content` | The same version already contains different content. Do not overwrite it; bump revision and publish again. |

## When to use this process

Use this process for incidents such as:

- `require()` starts crashing after release, or a missing signature prevents installation on a device.
- Release artifacts are incomplete, such as a platform-specific subpackage whose `optionalDependencies` version does not match the main package, preventing installation of the correct binary slot.
- An intermediate artifact, such as a debugging version number, is published accidentally.

## Follow-up

After resolving the incident:

- In the port's next revision or upstream upgrade, record the root cause in the commit message or patch comments to help prevent recurrence.
- If the root cause was a missing CI check that should have caught the scenario, add the corresponding rule. Introduce it using the existing coverage-first approach described in [Pipelines](pipeline.md).
