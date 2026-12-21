import assert from 'node:assert/strict';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@node-rs/bcrypt';
const portPackage = '@ohos-npm-ports/node-rs-bcrypt';
const nativeBinary = 'bcrypt.openharmony-arm64.node';
const rawSalt = Buffer.from('0123456789abcdef');
const fixturePassword = 'synthetic-password';
const fixtureHash = '$2b$04$KBCwKxOzLha2MUDgW0PjXeXFrSeJ6fhvcoWu3XdffwQs4TbDlPt/S';
const historicalHash = '$2y$04$pevbhWH91mTdVRUnH6qFn.Xv5wqqy9vNBg19iCegwsiCCGdVGynwC';
const isInvalidType = (error) => error instanceof TypeError && error.code === 'ERR_INVALID_ARG_TYPE';
const isOutOfRange = (error) => error instanceof RangeError && error.code === 'ERR_OUT_OF_RANGE';
const view = (bytes) => Uint8Array.from([99, ...bytes, 100]).subarray(1, bytes.length + 1);

export default async function test({ projectDir, requirePackage, importPackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.equal(pkg.scripts?.prepublishOnly, undefined, 'prepublishOnly script must be removed');
    const binaryPath = join(packageDir, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assert.ok(
      readFileSync(binaryPath).subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])),
      'OpenHarmony binding is not an ELF file',
    );
  }

  const api = requirePackage(upstream);
  assert.equal(api.DEFAULT_COST, 12);
  for (const name of ['genSalt', 'genSaltSync', 'hash', 'hashSync', 'verify', 'verifySync', 'compare', 'compareSync', 'parseOptions']) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }
  assert.equal(api.compare, api.verify, 'compare must be an exact alias of verify');
  assert.equal(api.compareSync, api.verifySync, 'compareSync must be an exact alias of verifySync');

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const expected = realpathSync(join(packageDir, nativeBinary));
    const loaded = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => {
        try {
          return realpathSync(file);
        } catch {
          return file;
        }
      });
    assert.ok(loaded.includes(expected), `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`);
  }

  assert.match(api.genSaltSync(), /^\$2b\$12\$[./A-Za-z0-9]{22}$/);
  for (const versionName of ['2a', '2b', '2y']) {
    const salt = api.genSaltSync({ cost: 4, version: versionName });
    assert.equal(salt.length, 29);
    assert.ok(salt.startsWith(`$${versionName}$04$`), `unexpected salt prefix for ${versionName}`);
    const asyncSalt = await api.genSalt({ cost: 4, version: versionName });
    assert.equal(asyncSalt.length, 29);
    assert.ok(asyncSalt.startsWith(`$${versionName}$04$`), `unexpected async salt prefix for ${versionName}`);
    const encodedSalt = `$${versionName}$04$KBCwKxOzLha2MUDgW0PjXe`;
    const hashed = api.hashSync('password', { salt: encodedSalt });
    assert.equal(hashed, await api.hash('password', { salt: encodedSalt }));
    assert.equal(api.verifySync('password', hashed), true);
    assert.equal(api.verifySync('wrong-password', hashed), false);
  }

  assert.equal(api.hashSync(fixturePassword, { cost: 4, salt: rawSalt }), fixtureHash);
  assert.equal(await api.hash(fixturePassword, { cost: 4, salt: rawSalt }), fixtureHash);
  assert.equal(api.hashSync(fixturePassword, { salt: '$2b$04$KBCwKxOzLha2MUDgW0PjXe' }), fixtureHash);
  assert.equal(api.verifySync(fixturePassword, fixtureHash), true);
  assert.equal(await api.verify(fixturePassword, fixtureHash), true);
  assert.equal(api.verifySync('wrong-password', fixtureHash), false);
  assert.equal(await api.verify('wrong-password', fixtureHash), false);
  assert.equal(api.compareSync(fixturePassword, fixtureHash), true);
  assert.equal(await api.compare(fixturePassword, fixtureHash), true);
  assert.deepEqual(api.parseOptions(fixtureHash), { version: '2b', cost: 4 });

  assert.equal(api.verifySync(fixturePassword, historicalHash), true);
  assert.equal(await api.verify(fixturePassword, historicalHash), true);
  assert.deepEqual(api.parseOptions(historicalHash), { version: '2y', cost: 4 });

  const passwordBytes = view(new TextEncoder().encode(fixturePassword));
  assert.equal(api.hashSync(passwordBytes, { cost: 4, salt: view(rawSalt) }), fixtureHash);
  assert.equal(await api.hash(passwordBytes, { cost: 4, salt: view(rawSalt) }), fixtureHash);
  assert.equal(api.verifySync(passwordBytes, view(Buffer.from(fixtureHash))), true);
  assert.equal(await api.verify(passwordBytes, view(Buffer.from(fixtureHash))), true);
  assert.equal(api.verifySync(new Uint8Array(Buffer.from(fixturePassword)), new Uint8Array(Buffer.from(fixtureHash))), true);

  const exactly72 = 'a'.repeat(72);
  assert.equal(
    api.hashSync(exactly72, { cost: 4, salt: rawSalt, rejectLongPasswords: true }),
    api.hashSync(exactly72, { cost: 4, salt: rawSalt }),
  );
  const truncated = api.hashSync(exactly72, { cost: 4, salt: rawSalt });
  assert.equal(api.verifySync(`${exactly72}-ignored-suffix`, truncated), true);
  for (const longPassword of ['a'.repeat(73), 'é'.repeat(37)]) {
    assert.throws(() => api.hashSync(longPassword, { cost: 4, rejectLongPasswords: true }), isOutOfRange);
    await assert.rejects(api.hash(longPassword, { cost: 4, rejectLongPasswords: true }), isOutOfRange);
  }

  for (const options of [{ cost: '10' }, { cost: null }, { version: 2 }, { version: null }]) {
    assert.throws(() => api.genSaltSync(options), isInvalidType);
    assert.throws(() => api.hashSync('password', options), isInvalidType);
    await assert.rejects(api.genSalt(options), isInvalidType);
    await assert.rejects(api.hash('password', options), isInvalidType);
  }
  for (const cost of [3, 32, 4.9, 4294967300, NaN, Infinity, -Infinity]) {
    assert.throws(() => api.genSaltSync({ cost }), isOutOfRange);
    assert.throws(() => api.hashSync('password', { cost }), isOutOfRange);
  }
  for (const length of [0, 15, 17]) {
    assert.throws(() => api.hashSync('password', { cost: 4, salt: new Uint8Array(length) }), isOutOfRange);
  }
  assert.throws(() => api.hashSync('password', { cost: 4, salt: '$2b$04$KBCwKxOzLha2MUDgW0PjXe==' }), isOutOfRange);
  assert.throws(() => api.hashSync('password', { cost: 4, salt: '$2x$04$KBCwKxOzLha2MUDgW0PjXe' }), isOutOfRange);
  assert.throws(() => api.hashSync('password', 4, rawSalt), isInvalidType);
  await assert.rejects(api.hash('password', 4, rawSalt), isInvalidType);
  await assert.rejects(api.genSalt(4), isInvalidType);
  await assert.rejects(api.hash(null), isInvalidType);
  await assert.rejects(api.hash('password', { rounds: 4 }), isInvalidType);
  await assert.rejects(api.verify(fixturePassword, fixtureHash, new AbortController().signal), isInvalidType);
  assert.throws(() => api.parseOptions('not-a-hash'), isOutOfRange);
  assert.throws(() => api.parseOptions(42), isInvalidType);
  assert.equal(api.verifySync(fixturePassword, 'not-a-hash'), false);
  assert.equal(api.verifySync(fixturePassword, Buffer.from([255])), false);

  const mutablePassword = view(new TextEncoder().encode(fixturePassword));
  const pendingHash = api.hash(mutablePassword, { cost: 4, salt: rawSalt });
  mutablePassword.fill(0);
  assert.equal(await pendingHash, fixtureHash);
  const mutableHash = view(Buffer.from(fixtureHash));
  const pendingVerify = api.verify(fixturePassword, mutableHash);
  mutableHash.fill(0);
  assert.equal(await pendingVerify, true);

  const aborted = new AbortController();
  const reason = new Error('cancelled by consumer');
  aborted.abort(reason);
  await assert.rejects(
    api.hash(fixturePassword, { cost: 4, signal: aborted.signal }),
    (error) => error.name === 'AbortError' && error.code === 'ABORT_ERR' && error.cause === reason,
  );

  const esm = await importPackage(upstream);
  assert.equal(typeof esm.hash, 'function');
  assert.equal(esm.hashSync(fixturePassword, { cost: 4, salt: rawSalt }), fixtureHash);

  return {
    result: {
      defaultCost: api.DEFAULT_COST,
      fixtureHash,
      historicalHash,
      parseOptions: { version: '2b', cost: 4 },
      saltLength: 29,
      rejectLongPasswords: true,
      truncation: true,
      abort: 'ABORT_ERR',
      nativeBinding: true,
      esm: true,
    },
    assets: [],
  };
}
