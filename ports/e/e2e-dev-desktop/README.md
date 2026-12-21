# @e2e-dev/desktop on OpenHarmony

Upstream `@e2e-dev/desktop` drives native macOS applications through macOS
Accessibility APIs and ships native drivers only for macOS. OpenHarmony does
not provide those desktop automation APIs, so this port does not claim
on-device macOS application control.

On OpenHarmony the package and both entry points (`@e2e-dev/desktop` and
`@e2e-dev/desktop/engine`) load successfully. Engine option validation, app
declaration checks, key grammar, and engine metadata remain usable, while
`prepare()` and `init()` reject with `UNSUPPORTED_CAPABILITY`,
`doctor()` reports a failing `platform` check, and a project that also has
other targets can still load its configuration and run those targets.

The port defers loading `@napi-rs/image` until a screenshot is decoded or
encoded. Upstream currently imports that native image codec at module load,
which fails on OpenHarmony because no OpenHarmony image binary is published;
desktop screenshots on macOS keep using the same codec lazily.
