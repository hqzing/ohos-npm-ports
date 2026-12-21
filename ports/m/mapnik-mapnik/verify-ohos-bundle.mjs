import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, relative, resolve, sep } from 'node:path';

const [directory, mapnikLibrary = 'libmapnik.so'] = process.argv.slice(2);
if (!directory) throw new Error('usage: verify-ohos-bundle.mjs <openharmony-prebuild-directory> <mapnik-library>');
const root = resolve(directory);

const required = [
  '@mapnik+mapnik.node',
  'mapnik_settings.js',
  `lib/${mapnikLibrary}`,
  'lib/mapnik/input/csv.input',
  'lib/mapnik/input/geobuf.input',
  'lib/mapnik/input/geojson.input',
  'lib/mapnik/input/raster.input',
  'lib/mapnik/input/shape.input',
  'lib/mapnik/input/sqlite.input',
  'lib/mapnik/input/tiles.input',
  'lib/mapnik/input/topojson.input',
  'bin/mapnik-index',
  'bin/shapeindex',
];
const systemLibraries = new Set([
  'libc.so',
  'libm.so',
  'libdl.so',
  'libpthread.so',
  'librt.so',
  'libc++_shared.so',
  'libc++abi.so',
]);

for (const entry of required) {
  const file = join(root, entry);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`OpenHarmony bundle entry must be a regular file: ${entry}`);
  }
  if (stat.size === 0) throw new Error(`OpenHarmony bundle entry is empty: ${entry}`);
}

function walk(current, entries) {
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const path = join(current, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`OpenHarmony bundle contains a symbolic link: ${relative(root, path)}`);
    if (entry.isDirectory()) {
      walk(path, entries);
    } else if (entry.isFile()) {
      entries.push(path);
    } else {
      throw new Error(`OpenHarmony bundle contains an unsupported entry: ${relative(root, path)}`);
    }
  }
}

const files = [];
walk(root, files);

function expectedRuntimePath(relativePath) {
  if (relativePath === '@mapnik+mapnik.node') return '$ORIGIN/lib';
  if (relativePath.startsWith('lib/mapnik/input/')) return '$ORIGIN/../..';
  if (relativePath.startsWith('bin/')) return '$ORIGIN/../lib';
  if (relativePath.startsWith('lib/') && relativePath.split(sep).length === 2) return '$ORIGIN';
  throw new Error(`Unexpected ELF file in OpenHarmony bundle: ${relativePath}`);
}

function isElf(file) {
  const header = Buffer.alloc(4);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  return header[0] === 0x7f && header[1] === 0x45 && header[2] === 0x4c && header[3] === 0x46;
}

let elfCount = 0;
for (const file of files) {
  if (!isElf(file)) continue;
  const relativePath = relative(root, file).split(sep).join('/');
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  if (header[4] !== 2 || header[5] !== 1 || header.readUInt16LE(18) !== 183) {
    throw new Error(`${relativePath} is not a 64-bit little-endian AArch64 ELF`);
  }
  const output = execFileSync('llvm-readelf', ['-d', file], { encoding: 'utf8' });
  const runtimePaths = [...output.matchAll(/\((?:RPATH|RUNPATH)\).*\[(.+)\]/g)].map((match) => match[1]);
  const expected = expectedRuntimePath(relativePath);
  if (runtimePaths.length !== 1 || runtimePaths[0] !== expected) {
    throw new Error(`${relativePath} must use runtime path ${expected}, found: ${runtimePaths.join(', ') || 'none'}`);
  }
  const needed = [...output.matchAll(/\(NEEDED\).*\[(.+)\]/g)].map((match) => match[1]);
  for (const library of needed) {
    if (systemLibraries.has(library)) continue;
    const bundled = join(root, 'lib', library);
    if (!existsSync(bundled)) {
      throw new Error(`${relativePath} depends on unbundled library: ${library}`);
    }
  }
  elfCount += 1;
}

const settings = createRequire(import.meta.url)(join(root, 'mapnik_settings.js'));
for (const [name, value] of Object.entries({
  fonts: settings.paths.fonts,
  input_plugins: settings.paths.input_plugins,
  mapnik_index: settings.paths.mapnik_index,
  shape_index: settings.paths.shape_index,
  ICU_DATA: settings.env.ICU_DATA,
  GDAL_DATA: settings.env.GDAL_DATA,
  PROJ_LIB: settings.env.PROJ_LIB,
})) {
  if (typeof value !== 'string' || !existsSync(value)) {
    throw new Error(`mapnik_settings.js path ${name} does not exist: ${value}`);
  }
}
for (const executable of [settings.paths.mapnik_index, settings.paths.shape_index]) {
  if ((lstatSync(executable).mode & 0o111) === 0) {
    throw new Error(`Mapnik utility is not executable: ${executable}`);
  }
}

console.log(`Verified ${elfCount} OpenHarmony ELF files and bundled Mapnik settings`);
