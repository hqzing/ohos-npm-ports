import { execFileSync } from 'node:child_process';
import { closeSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';

const [directory, ...required] = process.argv.slice(2);
if (!directory || required.length === 0) {
  throw new Error('usage: verify-ohos-bundle.mjs <directory> <required-file>...');
}

const systemLibraries = new Set([
  'libc.so',
  'libm.so',
  'libdl.so',
  'libpthread.so',
  'librt.so',
  'libc++_shared.so',
  'libc++abi.so',
  'libunwind.so',
]);

const entries = readdirSync(directory, { withFileTypes: true });
for (const entry of entries) {
  if (!entry.isFile() || entry.isSymbolicLink()) {
    throw new Error(`OpenHarmony bundle entry must be a regular file: ${entry.name}`);
  }
  if (entry.name !== 'zim_binding.node' && !entry.name.includes('.so')) {
    throw new Error(`Unexpected OpenHarmony bundle entry: ${entry.name}`);
  }
}

const available = new Set(entries.map((entry) => entry.name));
for (const name of required) {
  if (!available.has(name)) throw new Error(`Missing required OpenHarmony artifact: ${name}`);
}

for (const name of available) {
  const file = join(directory, name);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`OpenHarmony bundle entry must be a regular file: ${name}`);
  }
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  if (header[0] !== 0x7f || header[1] !== 0x45 || header[2] !== 0x4c || header[3] !== 0x46) {
    throw new Error(`${name} is not ELF`);
  }
  if (header[4] !== 2 || header[5] !== 1 || header.readUInt16LE(18) !== 183) {
    throw new Error(`${name} is not a 64-bit little-endian AArch64 ELF`);
  }
  const output = execFileSync('llvm-readelf', ['-d', file], { encoding: 'utf8' });
  const runpaths = [...output.matchAll(/\((?:RPATH|RUNPATH)\).*\[(.+)\]/g)].map((match) => match[1]);
  if (runpaths.length !== 1 || runpaths[0] !== '$ORIGIN') {
    throw new Error(`${name} must have exactly the $ORIGIN runtime path, found: ${runpaths.join(', ') || 'none'}`);
  }
  const needed = [...output.matchAll(/\(NEEDED\).*\[(.+)\]/g)].map((match) => match[1]);
  for (const library of needed) {
    if (!systemLibraries.has(library) && !available.has(library)) {
      throw new Error(`${name} depends on unbundled library: ${library}`);
    }
  }
}
