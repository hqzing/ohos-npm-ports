# node-rdkafka-imhoff on OpenHarmony

This port packages the `node-rdkafka-imhoff` native Node.js bindings for
OpenHarmony ARM64. It builds the bundled `librdkafka` and the addon from source
with the Harmonybrew `llvm@22` toolchain and publishes the result at
`prebuilds/openharmony-arm64/node-librdkafka.node`; the upstream loader is
patched to prefer that packaged prebuild. Install and prepack scripts are
removed so OpenHarmony consumers never compile native code during installation.

On OpenHarmony, OpenSSL, zstd, and librdkafka are linked statically into a
self-contained addon, while a position-independent static zlib is built from a
pinned source resource because the Harmonybrew zlib archive is not
position-independent. The optional libcurl HTTP client/OIDC and Cyrus GSSAPI
support are disabled because self-contained static variants are unavailable;
gzip, snappy, lz4, zstd, SSL, SASL PLAIN/SCRAM, regex, plugins, and
OAuthBearer support remain enabled.

Only the OpenHarmony ARM64 native prebuild is published. Desktop consumers
should continue using the upstream package or build it from source with their
system librdkafka dependencies. `npm-ports pack` signs AArch64 ELF files in the
published tarballs; final installation on commercial HarmonyOS devices still
requires on-device signing, sandbox, and runtime verification.
