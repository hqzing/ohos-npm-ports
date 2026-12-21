# libxmljs4

The OpenHarmony package ships a source-built `openharmony-arm64` N-API addon in
the `prebuilds/openharmony-arm64/libxmljs4.glibc.node` slot selected by
`node-gyp-build`. The addon compiles the bundled libxml2 sources from the
upstream tarball with the same toolchain and hardening flags as the Linux build.

The upstream desktop prebuilds are preserved unchanged, so `npm install` does
not compile on supported desktop platforms. Upstream source fallback remains
available for other platforms; `pnpm` package metadata is removed because pnpm
has no OpenHarmony release.

On-device checks should cover native loading and XML/HTML parsing, XPath,
validation, SAX and TextWriter behavior under the target HarmonyOS device
sandbox and code-signing environment.
