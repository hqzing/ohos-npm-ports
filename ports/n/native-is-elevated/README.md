# native-is-elevated OpenHarmony port

Upstream `native-is-elevated` checks whether the current process is elevated:
root on Unix-like systems and Administrator on Windows. This port targets
OpenHarmony arm64 and adds a packaged native N-API backend selected when
`process.platform === 'openharmony'`.

## OpenHarmony behavior

On OpenHarmony, `index.js` loads `iselevated.openharmony-arm64.node`, which is
compiled from the upstream `src/iselevated.cc` source and checks
`geteuid() == 0`. The public API remains the default-exported `isElevated`
function returning a boolean. The upstream Windows and generic Unix branches
remain in the loader. The published manifest is restricted to OpenHarmony arm64,
disables implicit node-gyp rebuilds, and ships only the runtime loader, types,
addon, license, and README.

## On-device verification

Container tests install the packed package, verify the regular AArch64 ELF addon
is selected by the installed loader, compare native and public API results with
the process effective UID, exercise repeated calls and a separate Node process,
and verify a dropped-privilege child reports a non-elevated result. Real device
root and sandboxed-application privilege behavior still requires on-device
verification.
