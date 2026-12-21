# OpenHarmony policy watcher

This port builds the upstream N-API addon from source for OpenHarmony arm64 and
publishes it at the path probed by the bundled `bindings` loader
(`build/Release/vscodium-policy-watcher.node`). Implicit `node-gyp` rebuilds
and development scripts are removed from the published manifest.

Upstream implements only Windows and macOS policy backends. The OpenHarmony
backend watches a JSON policy document whose top-level keys are policy names and
whose values are strings, numbers, or booleans. The default path is
`/etc/openharmony/policies/<vendorName>/<productName>.json`; administrators or
tests can override it with the OpenHarmony-only `options.policyPath` argument.
The backend polls the file, type-checks values against each declared policy
type (including union policy types), and emits updates when values are added,
changed, or removed. Missing or malformed files produce unset policies.

`test.mjs` verifies the installed addon, argument validation, the default path,
initial and change callbacks, removals, type filtering, union policies,
recovery from malformed files, empty policy maps, and disposal.
