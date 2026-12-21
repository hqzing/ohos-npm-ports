# Mapnik for OpenHarmony

This port builds Mapnik core from source with the OpenHarmony toolchain and
packs the node-mapnik N-API addon, core library, datasource plugins, utility
binaries, and their runtime library closure under
`prebuilds/openharmony-arm64/`.

## Platform notes

- Upstream desktop prebuilds and optional Mapnik core packages remain for Linux
  and macOS consumers. On OpenHarmony, the install script skips the desktop
  symlink/settings step because the packaged `prebuilds/openharmony-arm64`
  directory already contains `mapnik_settings.js` and a self-contained runtime.
- The `csv`, `geobuf`, `geojson`, `raster`, `shape`, `sqlite`, `tiles`, and
  `topojson` input plugins are built and registered by default.
- The GDAL/OGR and PostgreSQL-based plugins are not built because GDAL and
  PostgreSQL are not part of the container toolchain; use the local input
  plugins above on OpenHarmony.
- `libc++_shared.so` is provided by the OpenHarmony runtime and is intentionally
  not duplicated in the package bundle.

## On-device verification

Verify the packed AArch64 binaries load after `npm-ports pack` signs them, and
confirm that `/system/fonts` or the bundled DejaVu fonts register on the target
device. Rendering and projection can be checked with `test.mjs` using the
installed package.
