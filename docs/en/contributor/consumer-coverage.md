# Full Consumer Functional Coverage

Every NPMBUILD port includes a valid `test.mjs` at its root. Primary ports run consumers on five operating systems. Slots live in the same port as their main package and are covered by that port's artifacts and tests rather than acting as independent support ports. CI sets `CONSUMER_REQUIRE_ALL=true`, so missing functional tests block the gate directly.

Tests use minimal Node projects by default. Each port implements its own API, CLI, database, Bun, terminal, or browser tests. Frontend templates are used only when needed, and port-specific fixtures live inside the port. See `.github/fixtures/consumer/README.md` for the test protocol.

`consumer-coverage.mjs` generates the CI summary dynamically. A registered test only means coverage is wired up, not that it has passed. Missing tests, artifacts, or runtimes, timeouts, and failed functional assertions all count as failures. Slots are checked on OpenHarmony for installation and main-package behavior, and on other platforms for not being selected incorrectly.

After the build, the NPMBUILD manifest is used to publish to a temporary Verdaccio instance and export the actual published tarballs and integrity values. Each OS republishes the current dependency closure in its own Verdaccio instance, then runs install, `npm ci`, and functional tests. Desktop operating systems compare deterministic baseline and overrides results, while OpenHarmony runs overrides. Never substitute an older port version from npmjs for the current artifacts.

Bun-specific tests use Bun from the same run. Playwright uses a temporary browser service on the host on OpenHarmony to verify remote browser operations; it does not claim support for a browser running locally on OpenHarmony. Build concurrency is 4, other consumers use their job matrix limits, OpenHarmony consumer concurrency is 4, and artifacts are retained for 7 days.

Full coverage means that every matrix entry passes on the same commit. It does not cover ia32, musl, other CPUs, every Node/npm version, real-device sandboxes, or complete production workloads.
