# thesidedoor-flock OpenHarmony port

This port ships a source-built OpenHarmony AArch64 native addon at
`build/Release/fs_ext.node` with the upstream `index.cjs` loader and
`index.d.ts` types. Installation does not run `node-gyp` and has no runtime
dependencies.

The addon keeps the upstream `fs-ext.cc` implementation and exports the
synchronous `flock(descriptor, flags)` entry point and `LOCK_*` constants.
Desktop platforms continue to use the upstream package, which compiles the
same source during installation.
