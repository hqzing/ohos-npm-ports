# rtinternal-java on OpenHarmony

This port ships a source-built AArch64 JNI bridge (`build/Release/nodejavabridge_bindings.node`) for the `@rtinternal/java` fork of node-java. The npm tarball omits the C++ addon sources, so the build restores `src-cpp` from the matching upstream v0.18.0 archive and compiles it with the OpenHarmony LLVM toolchain.

At runtime the package needs an OpenHarmony OpenJDK with `lib/server/libjvm.so`. Set `JAVA_HOME` to the JDK root, or install `openjdk@17` with Harmonybrew. The bridge loads `libjvm.so` dynamically from `JAVA_HOME` (falling back to the loader search path), so the published binary does not contain a build-machine JVM path or an install-time download script.

The package manifest removes the node-pre-gyp install/postinstall scripts and unused runtime dependencies; Java classes, the bundled commons-lang3 jar, and the bridge JavaScript are published unchanged from the upstream tarball.

On-device validation should confirm that the signed AArch64 addon loads the device's OpenJDK, creates a JVM, and executes the synchronous, promise, callback, array, exception, and classpath checks exercised by `test.mjs`.
