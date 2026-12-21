# ironcalc-nodejs-darwin-universal

Upstream `@ironcalc/nodejs-darwin-universal` only ships the macOS universal
N-API prebuild of `@ironcalc/nodejs`. This port builds the pinned upstream
IronCalc source tag with the OpenHarmony Rust host and republishes it as an
OpenHarmony arm64 package whose published binding replaces the macOS universal
binary.

The upstream `@ironcalc/nodejs` loader expects an OpenHarmony binding from a
separate platform package, so OpenHarmony consumers should load this platform
package directly or alias it to the platform package name expected by their
loader.

On-device verification on signed HarmonyOS devices remains required; the packed
addon is signed by `npm-ports pack`, but container tests only prove loading and
workbook behavior in the CI runner environment.
