# @replit/ruspty OpenHarmony port

- The OpenHarmony arm64 N-API binding is built from source and published as `ruspty.openharmony-arm64.node`; both `dist/wrapper.js` and `index.js` select it on `openharmony`.
- The upstream ptrace sandbox, cgroup, and AppArmor options require desktop Linux and are rejected on OpenHarmony; `getSandboxBinaryPath()` remains Linux x64 only.
- Upstream desktop optional dependencies and the bundled Linux x64 `ruspty-sandbox` executable are preserved unchanged.
- On-device verification should confirm that signed PTY bindings load and that interactive PTY, resize, and pipe-output sessions work on HarmonyOS.
