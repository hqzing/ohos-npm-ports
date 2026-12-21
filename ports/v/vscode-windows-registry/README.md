# vscode-windows-registry OpenHarmony port

Upstream `@vscode/windows-registry` is a Windows-only native N-API addon that
queries Windows Registry hives. This port keeps the upstream Windows loader
branch and JavaScript API unchanged, and adds a source-built OpenHarmony arm64
N-API addon selected on `openharmony`.

## OpenHarmony registry store

OpenHarmony has no Windows Registry service. The OpenHarmony addon therefore
reads standard Windows Registry export files (`.reg`) stored in OpenHarmony
filesystem locations:

- `$OHOS_WINDOWS_REGISTRY_DIR`: colon-separated list of directories; when set it
  replaces the default search list, and an empty value disables file lookup.
- `$XDG_DATA_HOME/ohos/windows-registry`
- `$HOME/.local/share/ohos/windows-registry`
- `$HOME/.config/ohos/windows-registry`
- `/system/etc/ohos/windows-registry`
- `/etc/ohos/windows-registry`

A requested hive is read from the first matching `<HIVE>.reg` file in search
order, for example `HKEY_LOCAL_MACHINE.reg` or `HKEY_CURRENT_USER.reg`. Both
UTF-8 (with or without BOM) and UTF-16LE files are accepted. Registry key paths
and value names are matched case-insensitively, as on Windows. Sections define
existing keys, including keys with no values. String values (`REG_SZ`), expand
strings (`REG_EXPAND_SZ` from `hex(2):...`, returned unexpanded), and DWORD
values (`dword:...`) are supported; other value types are kept but return
`undefined` from the string and DWORD getters to match upstream behavior.
Value deletion lines (`"Name"=-`) and key deletion sections are honored.

The public API and error behavior match the upstream addon: invalid hives throw
`Unable to open registry hive`, missing keys throw `Unable to open registry
key`, missing values or mismatched value types return `undefined`, and argument
validation uses the upstream `EINVAL` messages. Hive files are read-only from
this package; provision them through the OpenHarmony system image or
application deployment.

## On-device verification

Container tests load the installed package, verify the signed AArch64 addon is
selected by the loader, and exercise string, expand-string, DWORD, UTF-16LE,
case-insensitive lookup, search-order, argument-validation, and missing-key
behavior against `.reg` fixtures. Reading hive files from real device system
and application directories still requires verification in the target
OpenHarmony environment.
