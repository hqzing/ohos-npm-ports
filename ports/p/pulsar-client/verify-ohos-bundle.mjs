import { execFileSync } from 'node:child_process';
import { closeSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';

const [directory] = process.argv.slice(2);
if (!directory) throw new Error('usage: verify-ohos-bundle.mjs <prebuild-directory>');

const systemLibraries = new Set([
  'libc.so',
  'libm.so',
  'libdl.so',
  'libpthread.so',
  'librt.so',
  'libc++_shared.so',
  'libc++abi.so',
]);
const entries = readdirSync(directory);
const libraries = new Set(entries);
if (!libraries.has('pulsar.node') || !libraries.has('libpulsar.so')) {
  throw new Error('missing pulsar.node or libpulsar.so');
}

for (const entry of entries) {
  const path = join(directory, entry);
  const stats = lstatSync(path);
  if (!stats.isFile() || stats.isSymbolicLink()) {
    throw new Error(`OpenHarmony bundle entry must be a regular file: ${entry}`);
  }
  if (!entry.endsWith('.node') && !entry.includes('.so')) continue;
  const dynamic = execFileSync('llvm-readelf', ['-d', path], { encoding: 'utf8' });
  const runpaths = [...dynamic.matchAll(/\((?:RPATH|RUNPATH)\).*\[(.+)\]/g)].map((match) => match[1]);
  if (runpaths.length !== 1 || runpaths[0] !== '$ORIGIN') {
    throw new Error(`${entry} must have exactly the $ORIGIN runtime path, found: ${runpaths.join(', ') || 'none'}`);
  }
  for (const match of dynamic.matchAll(/\(NEEDED\).*\[(.+)\]/g)) {
    if (!systemLibraries.has(match[1]) && !libraries.has(match[1])) {
      throw new Error(`${entry} requires missing library ${match[1]}`);
    }
  }
}

for (const name of ['pulsar.node', 'libpulsar.so']) {
  const header = Buffer.alloc(20);
  const fd = openSync(join(directory, name), 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  if (!header.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) {
    throw new Error(`${name} is not an ELF file`);
  }
  if (header[4] !== 2 || header[5] !== 1 || header.readUInt16LE(18) !== 183) {
    throw new Error(`${name} is not a 64-bit little-endian AArch64 ELF file`);
  }
}

console.log(`Verified ${libraries.size} OpenHarmony bundle files`);
