import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const [destination, brewPrefix] = process.argv.slice(2);
if (!destination || !brewPrefix) {
  throw new Error('usage: bundle-ohos-libs.mjs <prebuild-directory> <brew-prefix>');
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
const libraryDirectory = join(brewPrefix, 'lib');
const optDirectory = join(brewPrefix, 'opt');
const resolved = new Map();

function neededLibraries(file) {
  const output = execFileSync('llvm-readelf', ['-d', file], { encoding: 'utf8' });
  return [...output.matchAll(/\(NEEDED\).*\[(.+)\]/g)].map((match) => match[1]);
}

function findLibrary(name) {
  if (resolved.has(name)) return resolved.get(name);
  let source = null;
  const linked = join(libraryDirectory, name);
  if (existsSync(linked)) {
    source = realpathSync(linked);
  } else {
    for (const formula of readdirSync(optDirectory)) {
      const candidate = join(optDirectory, formula, 'lib', name);
      if (existsSync(candidate)) {
        source = realpathSync(candidate);
        break;
      }
    }
  }
  if (source) resolved.set(name, source);
  return source;
}

const queued = new Set();
const queue = [];
for (const entry of readdirSync(destination)) {
  if (!entry.endsWith('.node') && !entry.includes('.so')) continue;
  queued.add(entry);
  queue.push(join(destination, entry));
}

const copied = new Set();
while (queue.length > 0) {
  const file = queue.shift();
  for (const name of neededLibraries(file)) {
    if (systemLibraries.has(name)) continue;
    const target = join(destination, name);
    if (!existsSync(target)) {
      const source = findLibrary(name);
      if (!source) throw new Error(`Unable to locate OpenHarmony shared library: ${name}`);
      copyFileSync(source, target);
      copied.add(name);
    }
    if (!queued.has(name)) {
      queued.add(name);
      queue.push(target);
    }
  }
}

console.log(`Bundled ${copied.size} OpenHarmony shared libraries`);
