# Contributing Guide

This repository ports third-party npm packages to OpenHarmony. This guide follows a typical contribution from environment setup to PR creation. See the [NPMBUILD specification](port-spec.md), [npm-ports CLI](cli.md), and [verification guide](verification.md) for detailed rules, commands, and requirements.

## 1. Decide what to contribute

Before adding a package, confirm that it meets the acceptance rules:

- Always prefer upstream native support, then an official community fork or port, and only then temporary inclusion in this repository. Before adding a package, check whether upstream already has an adaptation PR planned or in progress.
- Ports must not break behavior on other platforms. A package that only works on OpenHarmony cannot support real production projects.
- Do not change original author information or open-source licenses.

See [Choosing a porting path](porting-guide.md) for the decision process. The [NPMBUILD specification](port-spec.md) defines package names, version lines, revisions, slots, and patch rules.

## 2. Prepare a branch and development environment

Fork this repository and create a branch based on the latest `main`. Build and debug inside the ci-runner container:

```sh
docker pull ghcr.io/ohos-node/ohos-npm-ports-ci-runner:latest
docker run -itd --name=ohos ghcr.io/ohos-node/ohos-npm-ports-ci-runner:latest
docker exec -it ohos sh
git clone https://github.com/<your-account>/ohos-npm-ports.git
cd ohos-npm-ports
git switch -c my-change
export PATH="$PWD/cli:$PATH"
```

- If GHCR is inaccessible, replace `ghcr.io` with `ghcr.nju.edu.cn`.
- See [`docker/Dockerfile`](../../../docker/Dockerfile) for the image source. Pull the latest image before starting work.
- Use native arm64 hardware. x86_64 instruction translation is not suitable for these build tasks.
- Network access to GitHub and the npm registry is required.

## 3. Write or update a port

Choose the operation for your contribution type:

- **New port**: Run `npm-ports create <upstream>` to generate an NPMBUILD and a minimal `test.mjs`, then complete the build logic, patches, and real functional tests by referring to similar packages.
- **Existing port**: Run `npm-ports edit <port>` to open the target NPMBUILD.
- **Upstream upgrade**: Run `npm-ports bump <port> --write` and regenerate patches as needed.
- **Port-only fix**: Run `npm-ports revision <port>` to increment the revision.

See the [npm-ports CLI](cli.md) for arguments and update rules. New and updated ports must conform to the [NPMBUILD specification](port-spec.md). Do not change only metadata and submit without building.

## 4. Verify the change

Follow the [verification guide](verification.md) inside the container to complete static checks, a real build, publish-and-install validation, and any necessary functional tests. Upgrades and port revisions require a real build. Add or update the port's `test.mjs` when cross-platform behavior needs coverage.

Container verification does not cover every on-device scenario. If your change can affect other platforms, also confirm that the package still works on darwin, linux-glibc, win32, and other supported platforms.

## 5. Prepare the commit

**Each PR must contain exactly one commit.** This applies to every change, including documentation, CI, and other non-port work. Clean up the history before submitting instead of including temporary development commits.

When changing `ports/**`, the single commit message must also follow these conventions:

- New port: `<port>: add port <version>`
- Upstream upgrade: `<port>: bump to <version> ...`
- Revision only: `<port>: bump port revision to <version>`
- Fix or cleanup: `<port>: <what changed>`

Changes outside `ports/**` do not use these formats, but the one-commit rule still applies. The PR `lint-commits` check validates applicable commit messages and reports the reason for any failure.

## 6. Create and update the PR

Push the branch to your fork and open a PR against `main` in the community repository. Community pipelines perform builds, temporary Verdaccio validation, and cross-platform consumer tests. Your fork does not share the community repository's Trusted Publisher relationship, so it can only dry-run the official publish step. See [Pipelines](../maintainer/pipeline.md) for the complete checks.

To make further changes, use `git commit --amend` or squash commits into one, then run `git push --force-with-lease` on your source branch. Do not keep development history by adding new commits. The `PR commit count` check runs when a PR is created and whenever its source branch is updated, and fails if more than one commit is present.

## 7. Publish after merge

After a PR is merged, the pipeline builds automatically. Once all platform checks pass, the publish workflow releases the verified tarballs. Contributors do not need to run `npm publish` and must not run it manually.
