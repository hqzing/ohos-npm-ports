import { execFileSync } from 'node:child_process';
import { closeSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';

const [packageDir, llvmBin] = process.argv.slice(2);
if (!packageDir || !llvmBin) {
  throw new Error('usage: verify-ohos-bundle.mjs <package-dir> <llvm-bin>');
}
const readelf = join(llvmBin, 'llvm-readelf');

const systemLibraries = new Set([
  'libc.so',
  'libm.so',
  'libdl.so',
  'libpthread.so',
  'librt.so',
  'libc++_shared.so',
  'libc++abi.so',
]);
const nativeDirectory = join(
  packageDir,
  'lib',
  'binding',
  `node-v${process.versions.modules}-openharmony-arm64`,
);
const libraryDirectory = join(nativeDirectory, 'lib');
const typelibDirectory = join(nativeDirectory, 'girepository-1.0');
const addon = join(nativeDirectory, 'node_gtk.node');
const requiredLibraries = [
  'libgirepository-1.0.so.1',
  'libglib-2.0.so.0',
  'libgobject-2.0.so.0',
  'libgio-2.0.so.0',
  'libgmodule-2.0.so.0',
  'libcairo.so.2',
  'libintl.so.8',
];
const requiredTypelibs = [
  'GLib-2.0.typelib',
  'GObject-2.0.typelib',
  'Gio-2.0.typelib',
  'GModule-2.0.typelib',
  'GLibUnix-2.0.typelib',
  'GioUnix-2.0.typelib',
  'GIRepository-2.0.typelib',
  'cairo-1.0.typelib',
];

function assertRegularFile(file) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`OpenHarmony bundle entry must be a regular file: ${file}`);
  }
  if (stat.size === 0) throw new Error(`OpenHarmony bundle entry is empty: ${file}`);
  if ((stat.mode & 0o111) !== 0) throw new Error(`OpenHarmony bundle entry must not be executable: ${file}`);
}

function assertAarch64Elf(file) {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  if (header.subarray(0, 4).toString('hex') !== '7f454c46') throw new Error(`${file} is not ELF`);
  if (header[4] !== 2 || header[5] !== 1 || header.readUInt16LE(18) !== 183) {
    throw new Error(`${file} is not a 64-bit little-endian AArch64 ELF`);
  }
}

function assertRpath(file, expected) {
  const output = execFileSync(readelf, ['-d', file], { encoding: 'utf8' });
  const entries = [...output.matchAll(/\((?:RPATH|RUNPATH)\).*\[(.+)\]/g)].map((match) => match[1]);
  if (entries.length !== 1 || entries[0] !== expected) {
    throw new Error(`${file} must have runtime path ${expected}, found: ${entries.join(', ') || 'none'}`);
  }
  return [...output.matchAll(/\(NEEDED\).*\[(.+)\]/g)].map((match) => match[1]);
}

function assertNoSymlinks(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) throw new Error(`OpenHarmony bundle contains a symlink: ${path}`);
    if (entry.isDirectory()) assertNoSymlinks(path);
    else if (!entry.isFile()) throw new Error(`OpenHarmony bundle contains a non-regular entry: ${path}`);
  }
}

for (const name of requiredLibraries) {
  const file = join(libraryDirectory, name);
  assertRegularFile(file);
  assertAarch64Elf(file);
  const needed = assertRpath(file, '$ORIGIN');
  for (const library of needed) {
    if (!systemLibraries.has(library)) assertRegularFile(join(libraryDirectory, library));
  }
}
for (const name of requiredTypelibs) assertRegularFile(join(typelibDirectory, name));
assertRegularFile(join(nativeDirectory, 'node-gtk-probe.typelib'));

assertRegularFile(addon);
assertAarch64Elf(addon);
const addonNeeded = assertRpath(addon, '$ORIGIN/lib');
for (const library of addonNeeded) {
  if (!systemLibraries.has(library)) assertRegularFile(join(libraryDirectory, library));
}
assertNoSymlinks(nativeDirectory);
