# Project Governance

## Role: a temporary bridge, not a permanent distribution point

This repository selects porting paths in this order: upstream native support, official community fork or port, then temporary inclusion here. A package belongs in this repository only when it cannot yet be accepted upstream but has a real use case. Once upstream officially supports OpenHarmony and publishes that support, maintainers will remove the corresponding package and stop accepting new contributions for it. This prevents the temporary solution from diverging from upstream behavior.

"Accepted upstream" means that OpenHarmony support has been officially released by upstream, not merely promised in a PR or issue.

## Remove a package accepted upstream

Follow these steps when removing such a package:

1. Confirm that the corresponding upstream version has been officially released.
2. Remove the corresponding entry from the package list in the README.
3. The `ports/<first-letter>/<port>/` directory and its `@` legacy version lines can be retained temporarily for historical reference or deleted, at the maintainers' discretion.
4. Include the upstream version and the corresponding PR or release link in the removal PR or commit.

## Maintainer responsibilities

Maintainers are responsible for:

- Deciding whether new packages meet the acceptance rules (see the [contributing guide](../contributor/contributing.md)).
- Confirming that `port-lint` and `ci.yml` pass before merging. Passing CI does not itself approve a merge; maintainers must still review the adaptation scope and patch quality.
- Leaving releases entirely to CI. After a merge and a fully green check run, an independent `publish` job releases the verified tarballs. No manual `npm publish` is needed.

## Automation boundaries

Automation handles only fixed workflows. The following boundaries require human judgment:

- **Bump PRs**: `bump.yml` runs every Sunday at 00:00 UTC and can also be triggered manually. It checks upstream versions and creates independent PRs. Every PR still goes through full CI and human review.
- **No automerge**: Merging triggers an npm release, so the blast radius warrants an explicit human click.
- **No release rollback by unpublishing**: npm discourages unpublish. Use `npm deprecate` and a new revision to fix issues. See [Release incident handling](release-rollback.md).

Community contributors can submit version upgrades manually or use the NPMBUILD bump command to generate the same change. There is no special path around CI.
