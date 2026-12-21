# java on OpenHarmony

This port ships a source-built AArch64 JNI bridge (`build/Release/nodejavabridge_bindings.node`) for `java@0.20.0`. The addon is compiled with the OpenHarmony `llvm@22` toolchain against the JNI headers from Harmonybrew's OpenHarmony OpenJDK 17 bottle.

At runtime the package needs an OpenHarmony OpenJDK with `lib/server/libjvm.so`. Set `JAVA_HOME` to the JDK root, or install `openjdk@17` with Harmonybrew. The bridge resolves `JAVA_HOME`/`JDK_HOME`, `java` on `PATH`, and the Harmonybrew OpenJDK paths, then loads `libjvm.so` dynamically from the selected JDK (falling back to the loader search path). The published binary therefore does not embed a build-machine JVM path.

The published manifest removes the node-gyp install/postinstall scripts and build-only dependencies, and publishes only the JavaScript loader, `src-java` classes and bundled commons-lang3 jar, TypeScript declarations, and the compiled OpenHarmony binding. Upstream desktop source-build files are excluded from the tarball.

On-device validation should confirm that the signed AArch64 addon loads the device's OpenJDK, creates a JVM, and executes the synchronous, callback, promise, array, field, exception, classpath, and stop lifecycle checks exercised by `test.mjs`.
