import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const [brewPrefix, destination, ...roots] = process.argv.slice(2);
if (!brewPrefix || !destination || roots.length === 0) {
  throw new Error('usage: bundle-ohos-libs.mjs <brew-prefix> <library-destination> <elf>...');
}

const systemLibraries = new Set([
  'libc.so',
  'libm.so',
  'libdl.so',
  'libpthread.so',
  'librt.so',
  'libc++_shared.so',
  'libc++abi.so',
]);

function readDynamic(file) {
  return execFileSync('llvm-readelf', ['-d', file], { encoding: 'utf8' });
}

function neededLibraries(file) {
  return [...readDynamic(file).matchAll(/\(NEEDED\).*\[(.+)\]/g)].map((match) => match[1]);
}

function soname(file) {
  const match = readDynamic(file).match(/\(SONAME\).*\[(.+)\]/);
  return match ? match[1] : null;
}

const indexed = new Map();
let indexedOpt = false;

function indexOptLibraries() {
  if (indexedOpt) return;
  indexedOpt = true;
  const optDirectory = join(brewPrefix, 'opt');
  if (!existsSync(optDirectory)) return;
  for (const formula of readdirSync(optDirectory)) {
    const libraryDirectory = join(optDirectory, formula, 'lib');
    if (!existsSync(libraryDirectory)) continue;
    let entries;
    try {
      entries = readdirSync(libraryDirectory);
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.includes('.so')) continue;
      let candidate;
      try {
        candidate = realpathSync(join(libraryDirectory, entry));
      } catch {
        continue;
      }
      if (indexed.has(candidate)) continue;
      let name;
      try {
        name = soname(candidate);
      } catch {
        continue;
      }
      if (name && !indexed.has(name)) indexed.set(name, candidate);
    }
  }
}

function findLibrary(name) {
  const linked = join(brewPrefix, 'lib', name);
  if (existsSync(linked)) return realpathSync(linked);
  indexOptLibraries();
  return indexed.get(name) ?? null;
}

const pending = [];
const seenRoots = new Set();
for (const root of roots) {
  if (!existsSync(root)) throw new Error(`Missing ELF root: ${root}`);
  const real = realpathSync(root);
  if (seenRoots.has(real)) continue;
  seenRoots.add(real);
  pending.push(...neededLibraries(root));
}

const copied = new Set();
while (pending.length > 0) {
  const name = pending.shift();
  if (systemLibraries.has(name) || copied.has(name)) continue;
  const target = join(destination, name);
  if (existsSync(target)) {
    copied.add(name);
    pending.push(...neededLibraries(target));
    continue;
  }
  const source = findLibrary(name);
  if (!source) throw new Error(`Unable to locate OpenHarmony shared library: ${name}`);
  copyFileSync(source, target);
  copied.add(name);
  pending.push(...neededLibraries(target));
}

console.log(`Bundled ${copied.size} OpenHarmony runtime libraries`);
