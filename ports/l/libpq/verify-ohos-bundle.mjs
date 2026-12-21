import { execFileSync } from 'node:child_process';
import { closeSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';

const [directory] = process.argv.slice(2);
if (!directory) throw new Error('usage: verify-ohos-bundle.mjs <prebuild-directory>');

const required = ['addon.node', 'libpq.so.5'];
const systemLibraries = new Set([
  'libc.so',
  'libm.so',
  'libdl.so',
  'libpthread.so',
  'librt.so',
  'libc++_shared.so',
  'libc++abi.so',
]);

function neededLibraries(file) {
  const output = execFileSync('llvm-readelf', ['-d', file], { encoding: 'utf8' });
  return [...output.matchAll(/\(NEEDED\).*\[(.+)\]/g)].map((match) => match[1]);
}

const entries = readdirSync(directory);
for (const name of entries) {
  const stat = lstatSync(join(directory, name));
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`OpenHarmony bundle entry must be a regular file: ${name}`);
  }
}
for (const name of required) {
  if (!entries.includes(name)) {
    throw new Error(`OpenHarmony bundle is missing required file: ${name}`);
  }
}

const files = entries
  .filter((name) => name === 'addon.node' || name.includes('.so'))
  .map((name) => join(directory, name));

for (const file of files) {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  if (header[0] !== 0x7f || header[1] !== 0x45 || header[2] !== 0x4c || header[3] !== 0x46) {
    throw new Error(`${file} is not ELF`);
  }
  if (header[4] !== 2 || header[5] !== 1 || header.readUInt16LE(18) !== 183) {
    throw new Error(`${file} is not a 64-bit little-endian AArch64 ELF`);
  }

  const output = execFileSync('llvm-readelf', ['-d', file], { encoding: 'utf8' });
  const runtimePaths = [...output.matchAll(/\((?:RPATH|RUNPATH)\).*\[(.+)\]/g)].map((match) => match[1]);
  if (runtimePaths.length !== 1 || runtimePaths[0] !== '$ORIGIN') {
    throw new Error(`${file} must have exactly the $ORIGIN runtime path, found: ${runtimePaths.join(', ') || 'none'}`);
  }
  for (const library of neededLibraries(file)) {
    if (!systemLibraries.has(library) && !entries.includes(library)) {
      throw new Error(`${file} depends on unbundled library: ${library}`);
    }
  }
}

if (!neededLibraries(join(directory, 'addon.node')).includes('libpq.so.5')) {
  throw new Error('addon.node does not link against libpq.so.5');
}
