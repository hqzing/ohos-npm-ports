<div align="center">
<p>English | <a href="README.zh-CN.md">简体中文</a></p>
</div>

# ohos-npm-ports

## Introduction

ohos-npm-ports ports third-party npm libraries to OpenHarmony.

Node.js supports OpenHarmony, but not every npm package works out of the box, especially packages with native addons. These packages often require additional compilation, patches, or platform-specific binary adaptations. This project provides installable ported versions for them.

The name "ports" refers both to porting software and to the ports maintenance model: the repository stores build scripts and patches rather than complete source trees.

## Available packages

See the [project homepage](https://ohos-node.com/ohos-npm-ports/) for published packages, versions, and installation instructions. Build scripts and patches are available in [ports/](ports/).

## Usage

For a direct dependency such as `sqlite3`, replace it with `@ohos-npm-ports/sqlite3` using an npm alias:

```json
{
  "dependencies": {
    "sqlite3": "npm:@ohos-npm-ports/sqlite3"
  }
}
```

For an indirect dependency, use the `overrides` field to replace it with `@ohos-npm-ports/sqlite3`:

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

> To pin a specific version, use a form such as `npm:@ohos-npm-ports/sqlite3@5.1.7-7`.

## Contributing

See the [contributing guide](docs/en/contributor/contributing.md).

## Governance

Packages in this repository are intended primarily as temporary ports. Once a package is officially accepted upstream, maintainers will remove it from this repository and stop accepting contributions for it.

For questions or help, contact:

- [hqzing](https://github.com/hqzing): hqzing@outlook.com

## License

Code and patches developed by this project are licensed under the BSD Zero Clause License.

Third-party npm packages modified and distributed by this project remain the property of their respective authors and are governed by their original licenses.
