import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const [addon, destination, brewPrefix] = process.argv.slice(2);
if (!addon || !destination || !brewPrefix) {
  throw new Error('usage: bundle-ohos-libs.mjs <canvas.node> <destination> <brew-prefix>');
}

const systemLibraries = new Set(['libc.so', 'libm.so', 'libdl.so', 'libpthread.so', 'librt.so']);
const libraryDirectory = join(brewPrefix, 'lib');
const resolved = new Map();

function neededLibraries(file) {
  const output = execFileSync('llvm-readelf', ['-d', file], { encoding: 'utf8' });
  return [...output.matchAll(/\(NEEDED\).*\[(.+)\]/g)].map((match) => match[1]);
}

function findLibrary(name) {
  if (resolved.has(name)) return resolved.get(name);
  const linked = join(libraryDirectory, name);
  if (existsSync(linked)) {
    const real = realpathSync(linked);
    resolved.set(name, real);
    return real;
  }
  const optDirectory = join(brewPrefix, 'opt');
  for (const formula of readdirSync(optDirectory)) {
    const directory = join(optDirectory, formula, 'lib');
    if (!existsSync(directory)) continue;
    for (const entry of readdirSync(directory)) {
      const candidate = join(directory, entry);
      if (!entry.includes('.so') || !existsSync(candidate)) continue;
      const real = realpathSync(candidate);
      let output;
      try {
        output = execFileSync('llvm-readelf', ['-d', real], { encoding: 'utf8' });
      } catch {
        continue;
      }
      const match = output.match(/\(SONAME\).*\[(.+)\]/);
      if (match && !resolved.has(match[1])) resolved.set(match[1], real);
    }
    if (resolved.has(name)) return resolved.get(name);
  }
  return null;
}

const pending = [addon];
const copied = new Set();
while (pending.length > 0) {
  const file = pending.shift();
  for (const name of neededLibraries(file)) {
    if (systemLibraries.has(name) || copied.has(name)) continue;
    const source = findLibrary(name);
    if (!source) throw new Error(`Unable to locate OpenHarmony shared library: ${name}`);
    const target = join(destination, name);
    copyFileSync(source, target);
    copied.add(name);
    pending.push(target);
  }
}

console.log(`Bundled ${copied.size} OpenHarmony shared libraries`);
