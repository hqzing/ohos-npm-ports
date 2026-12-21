import { execFileSync } from 'node:child_process';
import { closeSync, lstatSync, openSync, readSync } from 'node:fs';
import { join } from 'node:path';

const [directory] = process.argv.slice(2);
if (!directory) throw new Error('usage: verify-ohos-bundle.mjs <prebuild-directory>');

const addon = 'node-napi-v10.node';
const library = 'libturbojpeg.so.0';
const systemLibraries = new Set([
  'libc.so',
  'libm.so',
  'libdl.so',
  'libpthread.so',
  'librt.so',
]);

function readElf(file) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`${file} must be a regular file`);
  }
  if (stat.size === 0) throw new Error(`${file} is empty`);
  if ((stat.mode & 0o111) !== 0) throw new Error(`${file} must not be executable`);

  const header = Buffer.alloc(20);
  const descriptor = openSync(file, 'r');
  try {
    if (readSync(descriptor, header, 0, header.length, 0) !== header.length) {
      throw new Error(`${file} is too small to be ELF`);
    }
  } finally {
    closeSync(descriptor);
  }
  if (header.subarray(0, 4).toString('hex') !== '7f454c46') throw new Error(`${file} is not ELF`);
  if (header[4] !== 2 || header[5] !== 1 || header.readUInt16LE(18) !== 183) {
    throw new Error(`${file} is not a 64-bit little-endian AArch64 ELF`);
  }

  const output = execFileSync('llvm-readelf', ['-d', file], { encoding: 'utf8' });
  const needed = [...output.matchAll(/\(NEEDED\).*\[(.+)\]/g)].map((match) => match[1]);
  const runpath = [...output.matchAll(/\((?:RPATH|RUNPATH)\).*\[(.+)\]/g)].map((match) => match[1]);
  const soname = output.match(/\(SONAME\).*\[(.+)\]/)?.[1] ?? '';
  return { needed, runpath, soname };
}

const addonElf = readElf(join(directory, addon));
const libraryElf = readElf(join(directory, library));

if (addonElf.runpath.length !== 1 || addonElf.runpath[0] !== '$ORIGIN') {
  throw new Error(`${addon} must have exactly the $ORIGIN runtime path, found: ${addonElf.runpath.join(', ') || 'none'}`);
}
if (libraryElf.runpath.length !== 1 || libraryElf.runpath[0] !== '$ORIGIN') {
  throw new Error(`${library} must have exactly the $ORIGIN runtime path, found: ${libraryElf.runpath.join(', ') || 'none'}`);
}
if (libraryElf.soname !== library) {
  throw new Error(`${library} has unexpected SONAME: ${libraryElf.soname || 'none'}`);
}
if (!addonElf.needed.includes(library)) {
  throw new Error(`${addon} does not link against ${library}: ${addonElf.needed.join(', ')}`);
}
for (const name of addonElf.needed) {
  if (name !== library && !systemLibraries.has(name)) {
    throw new Error(`${addon} depends on unbundled library: ${name}`);
  }
}
for (const name of libraryElf.needed) {
  if (!systemLibraries.has(name)) {
    throw new Error(`${library} depends on unbundled library: ${name}`);
  }
}

console.log(`Verified ${addon} and ${library} for OpenHarmony AArch64`);
