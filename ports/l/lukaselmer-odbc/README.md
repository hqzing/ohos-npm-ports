# lukaselmer-odbc

The OpenHarmony package ships a source-built `openharmony-arm64` Rust N-API addon together with its unixODBC driver manager (`libodbc.so.2`) and `libltdl.so.7` runtime libraries, so `npm install` performs no compilation or binary download.

Consumers still provide and configure the database-specific ODBC driver. Driver definitions and DSNs are read from `ODBCSYSINI`/`ODBCINI` or the standard `odbcinst.ini`/`~/.odbc.ini` locations, and any driver loaded on OpenHarmony must be an AArch64 shared library.

Upstream desktop prebuilds for `darwin-arm64`, `linux-x64`, and `win32-x64` are preserved and selected by the package loader in `dist/native.js`; they require the platform's own unixODBC installation and driver.
