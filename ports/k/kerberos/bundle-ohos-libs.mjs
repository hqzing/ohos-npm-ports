import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const [addon, destination, brewPrefix] = process.argv.slice(2);
if (!addon || !destination || !brewPrefix) {
  throw new Error('usage: bundle-ohos-libs.mjs <kerberos.node> <destination> <brew-prefix>');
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
const roots = ['libgssapi_krb5.so.2', 'libkrb5.so.3', 'libcom_err.so.3'];
const libraryDirectory = join(brewPrefix, 'lib');

function neededLibraries(file) {
  const output = execFileSync('llvm-readelf', ['-d', file], { encoding: 'utf8' });
  return [...output.matchAll(/\(NEEDED\).*\[(.+)\]/g)].map((match) => match[1]);
}

const pending = [...roots];
const copied = new Set();
while (pending.length > 0) {
  const name = pending.shift();
  if (systemLibraries.has(name) || copied.has(name)) continue;
  const linked = join(libraryDirectory, name);
  if (!existsSync(linked)) {
    throw new Error(`Unable to locate OpenHarmony Kerberos library: ${name}`);
  }
  const target = join(destination, name);
  copyFileSync(realpathSync(linked), target);
  copied.add(name);
  for (const needed of neededLibraries(target)) pending.push(needed);
}

if (!existsSync(addon)) throw new Error(`Missing addon: ${addon}`);
console.log(`Bundled ${copied.size} OpenHarmony Kerberos libraries`);
