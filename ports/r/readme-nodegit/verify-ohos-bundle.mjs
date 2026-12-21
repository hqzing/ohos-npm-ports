import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const [packageDir, prebuildDirRel] = process.argv.slice(2);
if (!packageDir || !prebuildDirRel) {
  throw new Error('usage: verify-ohos-bundle.mjs <package-dir> <prebuild-dir>');
}

const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
assert.equal(pkg.main, 'lib/nodegit.js');
assert.equal(typeof pkg.dependencies?.['node-gyp-build'], 'string');
assert.deepEqual(pkg.os, ['linux', 'darwin', 'openharmony']);
if (pkg.files !== undefined) {
  assert.ok(Array.isArray(pkg.files), 'package files must be an array');
  assert.ok(
    pkg.files.some((entry) => entry === 'prebuilds' || entry === 'prebuilds/' || entry.startsWith('prebuilds/')),
    'published files must include prebuilds',
  );
}

const directory = join(packageDir, prebuildDirRel);
const files = readdirSync(directory).sort();
const addon = files.find((name) => /^@readme\+nodegit\.abi\d+\.node$/.test(name));
assert.ok(addon, 'missing ABI-tagged OpenHarmony addon');
const requiredLibraries = [
  'libcom_err.so.3',
  'libgssapi_krb5.so.2',
  'libk5crypto.so.3',
  'libkrb5.so.3',
  'libkrb5support.so.0',
];
const localLibraries = new Set(files);
for (const library of requiredLibraries) {
  assert.ok(localLibraries.has(library), `missing bundled OpenHarmony library: ${library}`);
}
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
for (const name of files) {
  const file = join(directory, name);
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `bundle entry must be a regular file: ${name}`);
  assert.ok(stat.size > 0, `bundle entry must not be empty: ${name}`);
  assert.equal(stat.mode & 0o111, 0, `bundle entry must not be executable: ${name}`);
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${name} must be ELF`);
  assert.equal(header[4], 2, `${name} must be ELF64`);
  assert.equal(header[5], 1, `${name} must be little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${name} must target AArch64`);
  const dynamic = execFileSync('llvm-readelf', ['-d', file], { encoding: 'utf8' });
  const rpaths = [...dynamic.matchAll(/\((?:RPATH|RUNPATH)\).*\[(.+)\]/g)].map((match) => match[1]);
  assert.deepEqual(rpaths, ['$ORIGIN'], `${name} must use only the $ORIGIN runtime path`);
  const needed = [...dynamic.matchAll(/\(NEEDED\).*\[(.+)\]/g)].map((match) => match[1]);
  for (const library of needed) {
    assert.ok(
      systemLibraries.has(library) || localLibraries.has(library),
      `${name} depends on unbundled library: ${library}`,
    );
  }
}

const packageRequire = createRequire(join(packageDir, 'package.json'));
const resolved = packageRequire('node-gyp-build').resolve(packageDir);
assert.equal(resolve(resolved), join(directory, addon), 'loader must select the OpenHarmony prebuild');

const NodeGit = packageRequire(packageDir);
assert.equal(NodeGit.version, pkg.version);
assert.equal(typeof NodeGit.Repository.open, 'function');
const loaded = process.report.getReport().sharedObjects.map((file) => resolve(file));
assert.ok(loaded.includes(join(directory, addon)), 'OpenHarmony addon was not loaded');
for (const library of requiredLibraries) {
  assert.ok(
    loaded.includes(join(directory, library)),
    `bundled library was not loaded from the package: ${library}`,
  );
}
