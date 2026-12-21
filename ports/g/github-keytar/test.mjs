// @test-platforms: win32,darwin,openharmony
// @test-platform-reason: The upstream Linux prebuild dynamically links libsecret-1.so.0 and findCredentials requires a D-Bus Secret Service daemon, neither of which is available in the generic consumer runner; desktop prebuilds are shipped unchanged and Linux installation remains covered by the generic install matrix, while the port adds the OpenHarmony arm64 backend.
import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';

const upstream = '@github/keytar';
const portPackage = '@ohos-npm-ports/github-keytar';

const nativeMethods = [
  'getPassword',
  'setPassword',
  'deletePassword',
  'findPassword',
  'findCredentials',
];

function sortCredentials(credentials) {
  return [...credentials].sort((left, right) => left.account.localeCompare(right.account));
}

export default async function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = realpathSync(dirname(manifestPath));
  const prebuild = join(packageDir, 'prebuilds', 'openharmony-arm64', 'keytar.node');
  let installedCopy = join(packageDir, 'build', 'Release', 'keytar.node');

  if (mode === 'overrides' && process.platform === 'openharmony') {
    assert.ok(Array.isArray(pkg.files), 'published files must be declared');
    for (const entry of ['lib', 'src', 'script', 'binding.gyp', 'keytar.d.ts', 'prebuilds']) {
      assert.ok(pkg.files.includes(entry), `published files must include ${entry}`);
    }
    const stat = lstatSync(prebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony prebuild must not be empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
    const header = readFileSync(prebuild).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
    assert.equal(header[4], 2, 'OpenHarmony prebuild must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony prebuild must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony prebuild must target AArch64');
    const bindingGyp = readFileSync(join(packageDir, 'binding.gyp'), 'utf8');
    assert.match(bindingGyp, /keytar_ohos%/, 'binding.gyp must detect OpenHarmony');
    assert.match(bindingGyp, /keytar_ohos==1/);
    assert.ok(!bindingGyp.includes("['OS not in [\"mac\", \"win\"]'"), 'OpenHarmony must not select libsecret');
    assert.match(bindingGyp, /src\/keytar_ohos\.cc/);
    const ohosSource = readFileSync(join(packageDir, 'src', 'keytar_ohos.cc'), 'utf8');
    assert.match(ohosSource, /OH_Asset_Add/);
    assert.match(ohosSource, /OH_Asset_Query/);
    assert.match(ohosSource, /OH_Asset_Remove/);
    if (existsSync(installedCopy)) {
      installedCopy = realpathSync(installedCopy);
      assert.deepEqual(
        readFileSync(installedCopy),
        readFileSync(prebuild),
        'install script must copy the packaged OpenHarmony addon'
      );
    }
  }

  const savedEnvironment = {
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
  };
  const dataDirectory = mkdtempSync(join(tmpdir(), 'keytar-port-'));
  process.env.XDG_DATA_HOME = dataDirectory;

  const created = [];
  let keytar;
  try {
    keytar = requirePackage(upstream);
    for (const name of nativeMethods) {
      assert.equal(typeof keytar[name], 'function');
    }

    const packageRequire = createRequire(manifestPath);
    const loadedAddons = Object.keys(packageRequire.cache)
      .map((file) => realpathSync(file))
      .filter((file) => {
        const packageRelative = relative(packageDir, file).split(sep).join('/');
        return !isAbsolute(packageRelative) &&
          !packageRelative.startsWith('../') &&
          packageRelative.endsWith('/keytar.node');
      });
    assert.ok(loadedAddons.length > 0, `loader did not load a packaged keytar addon: ${loadedAddons}`);
    for (const loaded of loadedAddons) {
      if (mode === 'overrides' && process.platform === 'openharmony') {
        assert.ok(
          loaded === realpathSync(prebuild) || loaded === installedCopy,
          `unexpected OpenHarmony addon path: ${loaded}`
        );
        assert.ok(
          readFileSync(loaded).includes(Buffer.from('OH_Asset_Add')),
          'loaded OpenHarmony addon does not contain the Asset Store backend'
        );
      }
    }
    const native = requirePackage(loadedAddons[0]);
    for (const name of nativeMethods) {
      assert.equal(typeof native[name], 'function');
      assert.match(Function.prototype.toString.call(native[name]), /\[native code\]/);
    }

    assert.throws(() => keytar.getPassword('', 'account'), /Service is required\./);
    assert.throws(() => keytar.getPassword('service', ''), /Account is required\./);
    assert.throws(() => keytar.setPassword('service', '', 'password'), /Account is required\./);
    assert.throws(() => keytar.setPassword('service', 'account', ''), /Password is required\./);
    assert.throws(() => keytar.deletePassword('', 'account'), /Service is required\./);
    assert.throws(() => keytar.findPassword(''), /Service is required\./);
    assert.throws(() => keytar.findCredentials(''), /Service is required\./);
    await assert.rejects(
      async () => keytar.getPassword(42, 'account'),
      /Parameter 'service' must be a string/
    );
    await assert.rejects(
      async () => keytar.setPassword('service', 42, 'password'),
      /Parameter 'username' must be a string/
    );
    await assert.rejects(
      async () => keytar.setPassword('service', 'account', 42),
      /Parameter 'password' must be a string/
    );
    await assert.rejects(
      async () => keytar.deletePassword('service', 42),
      /Parameter 'username' must be a string/
    );
    await assert.rejects(
      async () => keytar.findPassword({ toString() { throw new Error('must not be called'); } }),
      /Parameter 'service' must be a string/
    );
    await assert.rejects(
      async () => keytar.findCredentials(42),
      /Parameter 'service' must be a string/
    );

    const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    const service = `keytar-port-${suffix}`;
    const otherService = `keytar-port-other-${suffix}`;
    created.push([service, 'alice'], [service, 'bob'], [otherService, 'alice']);

    assert.equal(await keytar.getPassword(service, 'alice'), null);
    assert.equal(await keytar.deletePassword(service, 'alice'), false);
    assert.equal(await keytar.findPassword(service), null);
    assert.deepEqual(await keytar.findCredentials(service), []);

    await keytar.setPassword(service, 'alice', 'first-secret');
    assert.equal(await keytar.getPassword(service, 'alice'), 'first-secret');
    await keytar.setPassword(service, 'alice', 'second-secret');
    assert.equal(await keytar.getPassword(service, 'alice'), 'second-secret');
    await keytar.setPassword(service, 'bob', 'bob-secret');
    await keytar.setPassword(otherService, 'alice', 'other-secret');

    assert.deepEqual(sortCredentials(await keytar.findCredentials(service)), [
      { account: 'alice', password: 'second-secret' },
      { account: 'bob', password: 'bob-secret' },
    ]);
    assert.deepEqual(await keytar.findCredentials(otherService), [
      { account: 'alice', password: 'other-secret' },
    ]);
    assert.ok(['second-secret', 'bob-secret'].includes(await keytar.findPassword(service)));
    assert.equal(await keytar.findPassword(otherService), 'other-secret');

    if (process.platform === 'openharmony' && mode === 'overrides') {
      const storeDirectory = join(dataDirectory, 'keytar');
      const storeFile = join(storeDirectory, 'credentials.dat');
      if (existsSync(storeFile)) {
        assert.equal(statSync(storeFile).mode & 0o777, 0o600, 'fallback store must be private');
        assert.equal(statSync(storeDirectory).mode & 0o777, 0o700, 'fallback directory must be private');
      }
    }

    assert.equal(await keytar.deletePassword(service, 'alice'), true);
    assert.equal(await keytar.deletePassword(service, 'alice'), false);
    assert.equal(await keytar.getPassword(service, 'alice'), null);
    assert.deepEqual(await keytar.findCredentials(service), [
      { account: 'bob', password: 'bob-secret' },
    ]);

    const unicodeService = `sërvice-${suffix}-®`;
    const unicodeAccount = `accøunt-${suffix}-™`;
    const unicodePassword = `pässwør∂-${suffix}-☃`;
    created.push([unicodeService, unicodeAccount]);
    await keytar.setPassword(unicodeService, unicodeAccount, unicodePassword);
    assert.equal(await keytar.getPassword(unicodeService, unicodeAccount), unicodePassword);
    assert.deepEqual(await keytar.findCredentials(unicodeService), [
      { account: unicodeAccount, password: unicodePassword },
    ]);
    assert.equal(await keytar.deletePassword(unicodeService, unicodeAccount), true);

    const persistAccount = 'cross-process';
    created.push([service, persistAccount]);
    await keytar.setPassword(service, persistAccount, 'cross-process-secret');
    const childScript = `
      const assert = require('node:assert/strict');
      const keytar = require(process.env.KEYTAR_PACKAGE_DIR);
      (async () => {
        assert.equal(
          await keytar.getPassword(process.env.KEYTAR_SERVICE, 'cross-process'),
          'cross-process-secret'
        );
        assert.equal(await keytar.deletePassword(process.env.KEYTAR_SERVICE, 'cross-process'), true);
        assert.equal(await keytar.getPassword(process.env.KEYTAR_SERVICE, 'cross-process'), null);
      })().catch((error) => {
        console.error(error);
        process.exit(1);
      });
    `;
    run(process.execPath, ['-e', childScript], {
      cwd: projectDir,
      capture: true,
      env: {
        KEYTAR_PACKAGE_DIR: packageDir,
        KEYTAR_SERVICE: service,
      },
    });
    assert.equal(await keytar.getPassword(service, persistAccount), null);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        crud: true,
        update: true,
        deleteSemantics: true,
        findPassword: true,
        findCredentials: true,
        unicode: true,
        persistence: true,
        validation: true,
        nativeLoaded: true,
      },
      assets: [],
    };
  } finally {
    if (keytar) {
      for (const [service, account] of created) {
        try {
          await keytar.deletePassword(service, account);
        } catch {
          // Best-effort cleanup of desktop system keychains.
        }
      }
    }
    for (const [name, value] of Object.entries(savedEnvironment)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
    rmSync(dataDirectory, { recursive: true, force: true });
  }
}
