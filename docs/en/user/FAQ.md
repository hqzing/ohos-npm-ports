# Frequently Asked Questions

**How is this repository related to the official npm registry?**

They do not conflict. Packages published here use the independent `@ohos-npm-ports/*` scope and are repackaged versions with OpenHarmony adaptations. They do not overwrite or affect normal installation of the original packages from npm. Consumers choose whether to use them through aliases or overrides (see [Usage](usage.md)).

**Will these packages be maintained indefinitely?**

This repository contains packages that are needed but have not yet been officially accepted upstream. Once upstream officially supports a package, we will gradually remove it from this repository. You should then prefer the upstream version.

**Are these packages safe? Could they be maliciously modified?**

Ports must not change author information or open-source licenses (see the contributing guide). Changes are limited to OpenHarmony adaptations, such as loader branches, binary signing, and dependency versions, and can be audited. CI performs builds; see [Verification](../contributor/verification.md) for the exact coverage. Container verification is not a substitute for full on-device validation, so verify packages before deploying to production.

**Why does my installed version have an unusual suffix, such as `5.1.7-8`?**

This is our port revision, formatted as `<upstream version>-<revision>`. When the upstream version stays the same but the port itself is improved, the revision increases. This lets us fix porting bugs without conflicting with upstream version numbers.

**Why does `optionalDependencies` contain packages I never explicitly installed?**

These are platform-specific subpackages, such as `xxx-openharmony-arm64`. They are binary slots selected automatically by the main package on OpenHarmony and require no manual intervention.

**Can these packages run on commercial HarmonyOS distributions, or only on the OpenHarmony community release?**

This repository primarily targets OpenHarmony and has not verified every package against every commercial release. Actual compatibility depends on the system version, signing policy, and package behavior. Verify packages on your target device before deployment, and please report any differences in an issue.

**How should I report a broken package?**

Open an issue with the package name and version, reproduction steps, error messages, and your OpenHarmony system version. Maintainers or community contributors will follow up. If you have already identified the cause, you are also welcome to submit a PR.
