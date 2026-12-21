# aws-lambda-ric on OpenHarmony

This port builds the bundled curl, aws-lambda-cpp and rapid-client native addon
from the verified archives in the upstream npm package using the Harmonybrew
LLVM 22 toolchain. The resulting `rapid-client.node` is a self-contained
AArch64 OpenHarmony addon that links only against the system C library.

The published package ships that prebuilt addon together with the upstream
`index.mjs`. Upstream `preinstall`/`postinstall` scripts and build-only
dependencies are removed, so installation performs no compilation or downloads.
The entry point is unchanged: pass `_HANDLER`, `LAMBDA_TASK_ROOT` and
`AWS_LAMBDA_RUNTIME_API` through the environment as usual.

On OpenHarmony, `test.mjs` verifies the installed package by running a handler
against a local Lambda Runtime API and checking native long-polling, context
headers, success and error responses, and initialization errors. Verify
streaming and full runtime behavior against the target Lambda Runtime Interface
Emulator or runtime on a device before release.
