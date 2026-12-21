import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const [addon, destination, brewPrefix] = process.argv.slice(2);
if (!addon || !destination || !brewPrefix) {
  throw new Error('usage: bundle-ohos-libs.mjs <win-sso.node> <destination> <brew-prefix>');
}
if (!existsSync(addon)) {
  throw new Error(`Missing OpenHarmony addon: ${addon}`);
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
const roots = ['libgssapi_krb5.so.2'];
const libraryDirectory = join(brewPrefix, 'lib');

function neededLibraries(file) {
  const output = execFileSync('llvm-readelf', ['-d', file], { encoding: 'utf8' });
  return [...output.matchAll(/\(NEEDED\).*\[(.+)\]/g)].map((match) => match[1]);
}

mkdirSync(destination, { recursive: true });
const pending = [...roots];
const copied = new Set();
while (pending.length > 0) {
  const name = pending.shift();
  if (systemLibraries.has(name) || copied.has(name)) continue;
  const source = join(libraryDirectory, name);
  if (!existsSync(source)) {
    throw new Error(`Unable to locate OpenHarmony Kerberos library: ${name}`);
  }
  const target = join(destination, name);
  copyFileSync(realpathSync(source), target);
  chmodSync(target, 0o644);
  copied.add(name);
  for (const needed of neededLibraries(target)) pending.push(needed);
}
console.log(`Bundled ${copied.size} OpenHarmony Kerberos libraries`);
