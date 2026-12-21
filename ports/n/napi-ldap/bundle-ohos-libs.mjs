import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const [addon, destination, ...searchDirectories] = process.argv.slice(2);
if (!addon || !destination || searchDirectories.length === 0) {
  throw new Error('usage: bundle-ohos-libs.mjs <addon> <destination> <search-directory>...');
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

function neededLibraries(file) {
  const output = execFileSync('llvm-readelf', ['-d', file], { encoding: 'utf8' });
  return [...output.matchAll(/\(NEEDED\).*\[(.+)\]/g)].map((match) => match[1]);
}

function findLibrary(name) {
  for (const directory of searchDirectories) {
    const candidate = join(directory, name);
    if (existsSync(candidate)) return realpathSync(candidate);
  }
  return null;
}

if (!existsSync(addon)) throw new Error(`Missing addon: ${addon}`);

const pending = neededLibraries(addon);
const copied = new Set();
while (pending.length > 0) {
  const name = pending.shift();
  if (systemLibraries.has(name) || copied.has(name)) continue;
  const linked = findLibrary(name);
  if (!linked) {
    throw new Error(`Unable to locate OpenHarmony LDAP runtime library: ${name}`);
  }
  const target = join(destination, name);
  copyFileSync(linked, target);
  copied.add(name);
  for (const needed of neededLibraries(target)) pending.push(needed);
}

const files = [addon, ...[...copied].map((name) => join(destination, name))];
for (const file of files) {
  execFileSync('patchelf', ['--set-rpath', '$ORIGIN', file], { stdio: 'inherit' });
  chmodSync(file, 0o644);
}

console.log(`Bundled ${copied.size} OpenHarmony LDAP runtime libraries`);
