# ibm_db

The OpenHarmony package ships a source-built `openharmony-arm64` N-API addon together with its unixODBC driver manager (`libodbc.so.2`) and `libltdl.so.7` runtime libraries, so `npm install` performs no compilation or binary download. Upstream desktop prebuilds for `darwin-arm64`, `darwin-x64`, `linux-x64`, and `win32-x64` are preserved and selected through the package loader.

IBM does not publish a linux-arm64 clidriver, so this OpenHarmony build targets unixODBC instead of `libdb2`. Consumers provide an AArch64 database ODBC driver and configure the DSN through `ODBCSYSINI`/`ODBCINI` or the default `odbcinst.ini`/`odbc.ini` locations. Standard ODBC connection, query, prepared statement, cursor, transaction, metadata, type info, function info, and pool APIs are available through the package.

DB2 CLI-only extensions that unixODBC does not provide (`createDbSync`, `dropDbSync`, `SQLBindFileToParam`, and `SQLBindFileToCol` file binding) return SQL errors on OpenHarmony. Desktop prebuilds still require the platform's IBM DB2 clidriver or an `IBM_DB_HOME` installation.
