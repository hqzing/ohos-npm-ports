import { execFileSync } from 'node:child_process';
import { closeSync, lstatSync, openSync, readdirSync, readSync } from 'node:fs';
import { join } from 'node:path';

const [directory] = process.argv.slice(2);
if (!directory) throw new Error('usage: verify-ohos-bundle.mjs <prebuild-directory>');

const required = [
  'kerberos.node',
  'libgssapi_krb5.so.2',
  'libkrb5.so.3',
  'libk5crypto.so.3',
  'libkrb5support.so.0',
  'libcom_err.so.3',
];
const systemLibraries = new Set([
  'libc.so',
  'libm.so',
  'libdl.so',
  'libpthread.so',
  'librt.so',
  'libc++_shared.so',
  'libc++abi.so',
]);

for (const name of required) {
  const stat = lstatSync(join(directory, name));
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new Error(`OpenHarmony bundle entry must be a regular file: ${name}`);
  }
}

const files = readdirSync(directory)
  .filter((name) => name === 'kerberos.node' || name.includes('.so'))
  .map((name) => join(directory, name));

for (const file of files) {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  if (header[0] !== 0x7f || header[1] !== 0x45 || header[2] !== 0x4c || header[3] !== 0x46) {
    throw new Error(`${file} is not ELF`);
  }
  if (header[4] !== 2 || header[5] !== 1 || header.readUInt16LE(18) !== 183) {
    throw new Error(`${file} is not a 64-bit little-endian AArch64 ELF`);
  }

  const output = execFileSync('llvm-readelf', ['-d', file], { encoding: 'utf8' });
  const entries = [...output.matchAll(/\((?:RPATH|RUNPATH)\).*\[(.+)\]/g)].map((match) => match[1]);
  if (entries.length !== 1 || entries[0] !== '$ORIGIN') {
    throw new Error(`${file} must have exactly the $ORIGIN runtime path, found: ${entries.join(', ') || 'none'}`);
  }
  const needed = [...output.matchAll(/\(NEEDED\).*\[(.+)\]/g)].map((match) => match[1]);
  for (const library of needed) {
    if (!systemLibraries.has(library) && !required.includes(library)) {
      throw new Error(`${file} depends on unbundled library: ${library}`);
    }
  }
}
