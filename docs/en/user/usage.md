# Usage

See the [project homepage](https://ohos-node.com/ohos-npm-ports/) for the list of available packages.

## Direct dependencies: replace a package with an npm alias

If your project directly depends on an available package, such as `sqlite3`:

```json
{
  "dependencies": {
    "sqlite3": "npm:@ohos-npm-ports/sqlite3"
  }
}
```

## Indirect dependencies: use overrides

If the dependency is introduced indirectly by another package:

```json5
{
  "dependencies": {
    "sqlite-tool": "^0.1.0" // This project depends on sqlite3 indirectly through sqlite-tool.
  },
  "overrides": {
    "sqlite3": "npm:@ohos-npm-ports/sqlite3"
  }
}
```

To pin a specific version, use a form such as `npm:@ohos-npm-ports/sqlite3@5.1.7-7`.

## No need to install platform-specific subpackages manually

Packages with names ending in `-openharmony-arm64`, such as `@ohos-npm-ports/parcel-watcher-openharmony-arm64` and `@ohos-npm-ports/tailwindcss-oxide-openharmony-arm64`, are platform binary slots referenced automatically by their main packages through `optionalDependencies`. You do not need to declare them as direct dependencies. Installing the main package, such as `@ohos-npm-ports/parcel-watcher`, also installs the appropriate slot.

## Compatibility

This repository primarily targets OpenHarmony. Not every package has been verified against every commercial system release. Verify loading and runtime behavior on your target device. If behavior differs from the OpenHarmony community release, please open an issue with the system version and the differences you observed.
