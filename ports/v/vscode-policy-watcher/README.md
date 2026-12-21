# @vscode/policy-watcher on OpenHarmony

The OpenHarmony build ships a source-built N-API addon at
`build/Release/vscode-policy-watcher.node` and keeps the upstream desktop
source-build path through the conditional `install.js` hook.

On OpenHarmony, policies are read from a JSON object file whose keys are policy
names and whose values are strings, numbers, or booleans. The watcher polls the
file and reports additions, updates, and removals. By default it uses the first
readable file among:

- `/sys_pod/etc/vscode/policy.json`
- `/system/etc/vscode/policy.json`
- `/etc/vscode/policy.json`

Pass `{ policyFile: '/custom/path/policy.json' }` as the fourth argument to
watch a different file. The process must be able to read that file.
