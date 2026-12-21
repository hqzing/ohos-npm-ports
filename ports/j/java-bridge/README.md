# java-bridge on OpenHarmony

This port builds the upstream Rust N-API bridge from the matching upstream source tag for the OpenHarmony AArch64 target and ships it as `dist/java.openharmony-arm64.node`. The bundled loader is patched to select that local binding for `openharmony`/`arm64` while preserving the upstream desktop platform packages as optional dependencies.

At runtime the bridge loads `libjvm.so` dynamically. Set `JAVA_HOME` to an OpenHarmony OpenJDK 17 installation, or install `openjdk@17` with Harmonybrew so the port can discover it from the Harmonybrew prefix. The build uses the Harmonybrew OpenJDK 17 bottle for JNI headers and the runtime library.

The published manifest removes upstream build scripts and keeps `dist/JavaBridge.jar`, the JavaScript/type definitions, and the OpenHarmony binding. On-device validation should confirm that the signed AArch64 addon loads the device OpenJDK and passes the synchronous, promise, proxy, classpath, and stdout-redirect checks in `test.mjs`.
