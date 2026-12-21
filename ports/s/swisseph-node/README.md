# swisseph-node

This port preserves the upstream desktop prebuilds and adds an OpenHarmony arm64 prebuild compiled from the bundled Swiss Ephemeris C sources and C++ binding with the container's OpenHarmony toolchain.

Build scripts, build sources, and `binding.gyp` are omitted because the package ships prebuilt bindings and does not install `node-gyp` in consumer projects; this prevents npm from falling back to an install-time source build.

Functional tests run on the platforms with matching prebuilt bindings (`darwin`, `win32`, and `openharmony`). Linux functional tests are excluded because upstream 1.6.0 has no `linux-arm64` prebuild and the generic Linux consumer job covers both x64 and arm64.

On-device verification should confirm loading the signed OpenHarmony prebuild, access to the bundled ephemeris files, and the documented astronomical calculations.
