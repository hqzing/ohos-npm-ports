import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const [root, version] = process.argv.slice(2);
if (!root || !version) throw new Error('usage: verify-package.mjs <package-dir> <upstream-version>');

const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
assert.equal(pkg.name, 'napi-ldap');
assert.equal(pkg.version, version);
assert.equal(pkg.main, 'main.js');
assert.equal(pkg.gypfile, false);
assert.equal(pkg.scripts, undefined);
assert.equal(Object.keys(pkg.devDependencies ?? {}).length, 0);
assert.ok(pkg.dependencies?.bindings, 'the bindings runtime dependency must remain');
assert.deepEqual(pkg.files, ['main.js', 'LDAPError.js', 'build/Release', 'LICENSE', 'README.md']);
for (const excluded of ['binding.gyp', 'deps', 'cnx.c', 'test']) {
  assert.ok(!pkg.files.includes(excluded), `${excluded} must not be published`);
}
assert.equal(existsSync(join(root, 'binding.gyp')), false, 'binding.gyp must not remain in the package');

const mainSource = readFileSync(join(root, 'main.js'), 'utf8');
assert.ok(mainSource.includes('require("bindings")("napi_ldap")'));
assert.ok(mainSource.includes('require("./LDAPError")'));
const errorSource = readFileSync(join(root, 'LDAPError.js'), 'utf8');
assert.ok(errorSource.includes('module.exports = function LDAPError'));

const releaseDir = join(root, 'build', 'Release');
const expected = [
  'libcrypto.so.4',
  'libldap.so.2',
  'liblber.so.2',
  'libsasl2.so.3',
  'libssl.so.4',
  'napi_ldap.node',
];
assert.deepEqual(readdirSync(releaseDir).sort(), [...expected].sort());
for (const name of expected) {
  const stat = lstatSync(join(releaseDir, name));
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, `${name} must be a regular non-empty file`);
  assert.equal(stat.mode & 0o111, 0, `${name} must not be executable`);
}
