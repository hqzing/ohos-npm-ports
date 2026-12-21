import { execFileSync } from 'node:child_process';
import { closeSync, copyFileSync, existsSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const [addon, destination, brewPrefix] = process.argv.slice(2);
if (!addon || !destination || !brewPrefix) {
  throw new Error('usage: bundle-ohos-python.mjs <nodecallspython.node> <destination> <brew-prefix>');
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

function neededLibraries(file) {
  const output = execFileSync('llvm-readelf', ['-d', file], { encoding: 'utf8' });
  return [...output.matchAll(/\(NEEDED\).*\[(.+)\]/g)].map((match) => match[1]);
}

function findLibrary(name) {
  const direct = join(brewPrefix, 'lib', name);
  if (existsSync(direct)) return realpathSync(direct);
  const optDirectory = join(brewPrefix, 'opt');
  for (const formula of readdirSync(optDirectory)) {
    const candidate = join(optDirectory, formula, 'lib', name);
    if (existsSync(candidate)) return realpathSync(candidate);
  }
  return null;
}

function verifyElf(file, bundled) {
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`OpenHarmony runtime file must be a regular file: ${file}`);
  }
  const header = Buffer.alloc(20);
  const descriptor = openSync(file, 'r');
  try {
    readSync(descriptor, header, 0, header.length, 0);
  } finally {
    closeSync(descriptor);
  }
  if (header.subarray(0, 4).toString('hex') !== '7f454c46' || header[4] !== 2 || header[5] !== 1 || header.readUInt16LE(18) !== 183) {
    throw new Error(`OpenHarmony runtime file is not a 64-bit little-endian AArch64 ELF: ${file}`);
  }
  const output = execFileSync('llvm-readelf', ['-d', file], { encoding: 'utf8' });
  const entries = [...output.matchAll(/\((?:RPATH|RUNPATH)\).*\[(.+)\]/g)].map((match) => match[1]);
  if (entries.length !== 1 || entries[0] !== '$ORIGIN') {
    throw new Error(`${file} must use exactly the $ORIGIN runtime path: ${entries.join(', ') || 'none'}`);
  }
  for (const name of neededLibraries(file)) {
    if (!systemLibraries.has(name) && !bundled.has(name)) {
      throw new Error(`${file} depends on an unbundled library: ${name}`);
    }
  }
}

const pending = [addon];
const copied = new Set();
while (pending.length > 0) {
  const file = pending.shift();
  for (const name of neededLibraries(file)) {
    if (systemLibraries.has(name) || copied.has(name)) continue;
    const source = findLibrary(name);
    if (!source) throw new Error(`Unable to locate OpenHarmony shared library: ${name}`);
    copyFileSync(source, join(destination, name));
    copied.add(name);
    pending.push(join(destination, name));
  }
}

for (const file of [addon, ...[...copied].map((name) => join(destination, name))]) {
  execFileSync('patchelf', ['--set-rpath', '$ORIGIN', file]);
  verifyElf(file, copied);
}

console.log(`Bundled ${copied.size} OpenHarmony Python runtime libraries`);
