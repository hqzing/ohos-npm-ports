# seydx-win-job OpenHarmony port

On OpenHarmony the native `Job` is implemented with procfs process-tree discovery, POSIX `SIGKILL`, and a forked keeper process that enforces `killOnClose` when the owning Node process exits or crashes. The Windows job object implementation and optional Windows bindings are unchanged.

Limitations:

- `allowBreakaway` is accepted for API compatibility but has no effect because OpenHarmony has no Windows job object breakaway flag.
- `terminate(exitCode)` kills processes with `SIGKILL`; the numeric exit code is not applied to killed processes.
- Descendants are discovered by scanning `/proc`; a short-lived child that exits or is reparented before a scan cannot be tracked.

On-device verification should exercise real process trees, a hard kill of the owning process, and `killOnClose` behavior on the target OpenHarmony device.
