# vscode-windows-mutex OpenHarmony port

Upstream `@vscode/windows-mutex` exposes the Windows `CreateMutex` API to
Node.js. This port keeps the upstream Windows loader branch and JavaScript API
unchanged, and adds a source-built OpenHarmony arm64 N-API addon selected on
`openharmony`.

## Named mutex behavior

OpenHarmony has no Windows kernel mutex namespace. The OpenHarmony addon maps
each mutex name to a hashed lock file protected by an OS advisory `flock`
lock. Creating a `Mutex` acquires an exclusive non-blocking lock on that file,
and `isActive(name)` probes the lock without retaining it. Lock files remain
in place so every process always locks the same inode. `release()` or garbage
collection closes the descriptor. If a process exits or crashes without
releasing, the kernel closes the descriptor and releases the lock, so the name
becomes inactive and can be acquired again.

Lock files are stored in the first available directory:

1. `$OHOS_WINDOWS_MUTEX_DIR` when set to a non-empty path.
2. `$XDG_RUNTIME_DIR/ohos-windows-mutex` when `XDG_RUNTIME_DIR` is set.
3. `${TMPDIR:-/tmp}/ohos-windows-mutex-<uid>`.

The directory is created on demand with owner-only permissions. Mutex names
are hashed with SHA-256, so arbitrary UTF-8 names, including separators and
long names, work without hitting filesystem name restrictions. Empty names
create unnamed mutexes that are independent of one another and are never
reported by `isActive(name)`.

Argument validation matches upstream: a missing or non-string mutex name
throws `Provide a mutex name`, creating an already active name throws
`Error mutex already exists`, and failures while preparing the backing store
throw `Error creating mutex`.

## On-device verification

Container tests load the installed package, verify the AArch64 addon is
selected by the loader, and exercise constructors, `isActive`, repeated and
idempotent releases, invalid arguments, Unicode and long names, configurable
storage directories, cross-process exclusion, concurrent creation races, and
lock cleanup after a child process exits without releasing. Sharing mutex
names across real OpenHarmony applications still requires verification in the
target OpenHarmony environment.
