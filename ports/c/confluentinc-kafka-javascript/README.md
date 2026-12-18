# confluentinc-kafka-javascript on OpenHarmony

This port packages the `@confluentinc/kafka-javascript` Node.js bindings for
OpenHarmony ARM64 alongside the upstream prebuilds for the desktop platforms.
The install-time `node-pre-gyp` download script is removed; the loader selects
the bundled native addon for the current platform, architecture, and Node ABI.

On OpenHarmony, `librdkafka` is built from the bundled sources with the
Harmonybrew LLVM toolchain. OpenSSL and zstd are linked statically from
Harmonybrew, while a PIC zlib is built from the pinned source resource because
the Harmonybrew zlib static archive is not position-independent. The resulting
`.node` addon is self-contained and links only against the system C library.

The OpenHarmony build disables the optional libcurl HTTP client and Cyrus
GSSAPI support because self-contained static variants are unavailable in the
build environment. Core Kafka producer, consumer, admin, compression
(gzip, snappy, lz4, zstd), TLS/SSL, SASL PLAIN/SCRAM, and OAuthBearer support
remain enabled.
