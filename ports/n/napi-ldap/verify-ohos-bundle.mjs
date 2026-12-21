import { execFileSync } from 'node:child_process';
import { closeSync, lstatSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const [directory] = process.argv.slice(2);
if (!directory) throw new Error('usage: verify-ohos-bundle.mjs <release-directory>');

const required = [
  'napi_ldap.node',
  'libldap.so.2',
  'liblber.so.2',
  'libsasl2.so.3',
  'libssl.so.4',
  'libcrypto.so.4',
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

const entries = readdirSync(directory).sort();
if (entries.join('\n') !== [...required].sort().join('\n')) {
  throw new Error(`Unexpected OpenHarmony release layout: ${entries.join(', ')}`);
}

for (const name of entries) {
  const file = join(directory, name);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0) {
    throw new Error(`OpenHarmony release entry must be a non-empty regular file: ${name}`);
  }
  if ((stat.mode & 0o111) !== 0) {
    throw new Error(`OpenHarmony release entry must not be executable: ${name}`);
  }

  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    if (readSync(fd, header, 0, header.length, 0) !== header.length) {
      throw new Error(`${file} is too short to be an ELF binary`);
    }
  } finally {
    closeSync(fd);
  }
  if (header[0] !== 0x7f || header[1] !== 0x45 || header[2] !== 0x4c || header[3] !== 0x46) {
    throw new Error(`${file} is not ELF`);
  }
  if (header[4] !== 2 || header[5] !== 1 || header.readUInt16LE(18) !== 183) {
    throw new Error(`${file} is not a 64-bit little-endian AArch64 ELF`);
  }
  if (!readFileSync(file).includes(Buffer.from('.note.ohos.ident'))) {
    throw new Error(`${file} is not linked for OpenHarmony`);
  }

  const output = execFileSync('llvm-readelf', ['-d', file], { encoding: 'utf8' });
  const runpaths = [...output.matchAll(/\((?:RPATH|RUNPATH)\).*\[(.+)\]/g)].map((match) => match[1]);
  if (runpaths.length !== 1 || runpaths[0] !== '$ORIGIN') {
    throw new Error(`${file} must have exactly the $ORIGIN runtime path, found: ${runpaths.join(', ') || 'none'}`);
  }
  const needed = [...output.matchAll(/\(NEEDED\).*\[(.+)\]/g)].map((match) => match[1]);
  for (const library of needed) {
    if (!systemLibraries.has(library) && !required.includes(library)) {
      throw new Error(`${file} depends on unbundled library: ${library}`);
    }
  }
}
