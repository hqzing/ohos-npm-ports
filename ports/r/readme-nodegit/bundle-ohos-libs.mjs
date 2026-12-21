import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const [addon, destination, libraryDirectory] = process.argv.slice(2);
if (!addon || !destination || !libraryDirectory) {
  throw new Error('usage: bundle-ohos-libs.mjs <addon> <destination> <library-directory>');
}
if (!existsSync(addon)) throw new Error(`Missing addon: ${addon}`);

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

const pending = neededLibraries(addon);
const copied = new Set();
while (pending.length > 0) {
  const name = pending.shift();
  if (systemLibraries.has(name) || copied.has(name)) continue;
  const linked = join(libraryDirectory, name);
  if (!existsSync(linked)) {
    throw new Error(`Unable to locate OpenHarmony runtime library: ${name}`);
  }
  const target = join(destination, name);
  copyFileSync(realpathSync(linked), target);
  copied.add(name);
  for (const needed of neededLibraries(target)) pending.push(needed);
}

console.log(`Bundled ${copied.size} OpenHarmony runtime libraries`);
