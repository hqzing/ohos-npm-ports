import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';

const [nativeDir] = process.argv.slice(2);
if (!nativeDir) {
  throw new Error('usage: verify-ohos-bundle.mjs <native-directory>');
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
const required = [
  'win-sso.node',
  'libgssapi_krb5.so.2',
  'libkrb5.so.3',
  'libk5crypto.so.3',
  'libcom_err.so.3',
  'libkrb5support.so.0',
];

for (const name of required) {
  const file = join(nativeDir, name);
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${name} must be a regular file`);
  assert.ok(stat.size > 0, `${name} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${name} must not be executable`);
  const header = Buffer.alloc(20);
  const descriptor = openSync(file, 'r');
  try {
    assert.equal(readSync(descriptor, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(descriptor);
  }
  assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', `${name} must be ELF`);
  assert.equal(header[4], 2, `${name} must be 64-bit ELF`);
  assert.equal(header[5], 1, `${name} must be little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${name} must target AArch64`);
  const dynamic = execFileSync('llvm-readelf', ['-d', file], { encoding: 'utf8' });
  const runpaths = [...dynamic.matchAll(/\((?:RPATH|RUNPATH)\).*\[(.+)\]/g)].map((match) => match[1]);
  assert.ok(runpaths.includes('$ORIGIN'), `${name} must use the $ORIGIN runtime path`);
  const needed = [...dynamic.matchAll(/\(NEEDED\).*\[(.+)\]/g)].map((match) => match[1]);
  for (const library of needed) {
    assert.ok(
      systemLibraries.has(library) || required.includes(library),
      `${name} depends on unbundled library ${library}`,
    );
  }
}

const bytes = readFileSync(join(nativeDir, 'win-sso.node'));
for (const symbol of [
  'OH_OsAccount_GetName',
  'libos_account_ndk',
  'NTLMSSP',
  'gss_init_sec_context',
]) {
  assert.ok(bytes.includes(Buffer.from(symbol)), `addon must reference ${symbol}`);
}
console.log('OpenHarmony addon and bundled Kerberos libraries verified');
