# electron-edge-js on OpenHarmony

This port cross-compiles the native addon against the OpenHarmony Node ABI and
bundles the managed bootstrap for the OpenHarmony AArch64 runtime.

## Limitations

- The published OpenHarmony addon targets AArch64; desktop packages keep the
  upstream prebuilt addons.
- On OpenHarmony the loader works from Node.js without Electron and selects the
  bundled `edge_coreclr` addon.
- The target device must provide a compatible .NET 8 runtime. The bootstrap
  assemblies and their dependencies are bundled, but the runtime is not.

## On-device verification

Install the package on an OpenHarmony AArch64 device with a .NET 8 runtime and
verify inline C# interop, callbacks, and marshalling through `edge.func`.
