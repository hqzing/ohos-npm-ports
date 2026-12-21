# dumpme

OpenHarmony port of `dumpme`.

The package ships a source-built OpenHarmony arm64 N-API addon at
`prebuilds/openharmony-arm64/dumpme.glibc.node`, which `node-gyp-build` selects
automatically. The native code uses the Linux-compatible
`prctl(PR_SET_PTRACER)` path on OpenHarmony so `gcore` can attach to the current
process.

`dumpme` still requires a `gcore` executable at runtime. By default it runs
`gcore` from `PATH`; callers can pass an explicit path to a compatible `gcore`
binary as the first argument. On-device verification should confirm the target
OpenHarmony device permits process dumps through its installed `gcore` tool.
