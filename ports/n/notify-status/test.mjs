import assert from 'node:assert/strict';
import { closeSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = 'notify-status';
const portPackage = '@ohos-npm-ports/notify-status';
const nativeBinary = 'notify-status.openharmony-arm64.node';
const allowedKeys = new Set(['authorization', 'doNotDisturb', 'platform', 'reason']);
const allowedAuthorizations = ['granted', 'denied', 'notDetermined', 'unsupported'];
const allowedReasons = ['noBundleId', 'noAumid', 'unsupportedPlatform', 'internalError'];

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = Buffer.alloc(20);
  const descriptor = openSync(file, 'r');
  try {
    assert.equal(readSync(descriptor, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(descriptor);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian ELF');
  assert.equal(header.readUInt16LE(16), 3, 'binding must be a shared object');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
}

function validateStatus(status) {
  assert.ok(status && typeof status === 'object', 'status must be an object');
  for (const key of Object.keys(status)) {
    assert.ok(allowedKeys.has(key), `unexpected status key: ${key}`);
  }
  assert.ok(allowedAuthorizations.includes(status.authorization), `invalid authorization: ${status.authorization}`);
  assert.equal(typeof status.doNotDisturb, 'boolean', 'doNotDisturb must be boolean');
  assert.equal(typeof status.platform, 'string', 'platform must be a string');
  assert.ok(status.platform.length > 0, 'platform must not be empty');
  if (status.authorization === 'unsupported') {
    assert.ok(allowedReasons.includes(status.reason), `invalid unsupported reason: ${status.reason}`);
  } else {
    assert.equal(status.reason, undefined, 'reason must only be present when unsupported');
  }
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  run,
  mode,
  version,
  revision,
}) {
  const manifestPath = join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json');
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, './dist/index.cjs');
  assert.equal(pkg.module, './dist/index.mjs');

  if (mode === 'overrides') {
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(pkg.devEngines, undefined, 'unsupported package manager preference must be removed');
    assert.ok(Array.isArray(pkg.files), 'published files must be declared');
    for (const entry of ['dist/', 'binding.cjs', 'binding.d.cts', 'README.md', 'LICENSE', nativeBinary]) {
      assert.ok(pkg.files.includes(entry), `published files must include ${entry}`);
    }
    const optional = pkg.optionalDependencies ?? {};
    assert.deepEqual(Object.keys(optional).sort(), [
      'notify-status-darwin-arm64',
      'notify-status-darwin-x64',
      'notify-status-win32-arm64-msvc',
      'notify-status-win32-x64-msvc',
    ]);
    for (const [name, range] of Object.entries(optional)) {
      assert.equal(range, version, `optionalDependencies["${name}"] must stay at upstream ${version}`);
    }
    for (const file of ['dist/index.mjs', 'dist/index.cjs']) {
      const loader = readFileSync(join(packageDir, file), 'utf8');
      assert.ok(
        loader.includes('process.platform === "openharmony"'),
        `${file} must route OpenHarmony to the native binding`,
      );
    }
    const binding = readFileSync(join(packageDir, 'binding.cjs'), 'utf8');
    assert.ok(binding.includes("process.platform === 'openharmony'"));
    assert.ok(binding.includes(`./${nativeBinary}`));
    const binaryPath = join(packageDir, nativeBinary);
    assertAarch64Elf(binaryPath);
    const bytes = readFileSync(binaryPath);
    for (const marker of ['OH_Notification_IsNotificationEnabled', 'libohnotification.so']) {
      assert.ok(bytes.includes(Buffer.from(marker)), `binding must contain ${marker}`);
    }
  }

  const api = requirePackage(upstream);
  const esm = await importPackage(upstream);
  assert.deepEqual(Object.keys(api).sort(), ['getNotificationStatus', 'isEffectivelyEnabled']);
  assert.deepEqual(
    Object.keys(esm).filter((key) => key !== 'default' && key !== 'module.exports').sort(),
    ['getNotificationStatus', 'isEffectivelyEnabled'],
  );
  assert.equal(typeof api.getNotificationStatus, 'function');
  assert.equal(typeof api.isEffectivelyEnabled, 'function');
  assert.equal(typeof esm.getNotificationStatus, 'function');
  assert.equal(typeof esm.isEffectivelyEnabled, 'function');

  const helperCases = [
    [{ authorization: 'granted', doNotDisturb: false, platform: 'darwin' }, true],
    [{ authorization: 'granted', doNotDisturb: true, platform: 'darwin' }, false],
    [{ authorization: 'denied', doNotDisturb: false, platform: 'win32' }, false],
    [{ authorization: 'notDetermined', doNotDisturb: false, platform: 'darwin' }, false],
    [{ authorization: 'notDetermined', doNotDisturb: true, platform: 'darwin' }, false],
    [{ authorization: 'unsupported', doNotDisturb: false, platform: 'linux', reason: 'unsupportedPlatform' }, false],
    [{ authorization: 'unsupported', doNotDisturb: false, platform: 'linux', reason: 'internalError' }, false],
    [{ authorization: 'granted', doNotDisturb: 0, platform: 'darwin' }, false],
    [{ authorization: 'GRANTED', doNotDisturb: false, platform: 'darwin' }, false],
    [null, false],
    [undefined, false],
  ];
  for (const [value, expected] of helperCases) {
    assert.equal(api.isEffectivelyEnabled(value), expected, `isEffectivelyEnabled failed for ${JSON.stringify(value)}`);
  }

  const statuses = await Promise.all(Array.from({ length: 10 }, () => api.getNotificationStatus()));
  for (const status of statuses) {
    validateStatus(status);
    assert.equal(status.platform, process.platform, 'platform must match process.platform');
    assert.deepEqual(status, statuses[0], 'concurrent calls must return identical status payloads');
    assert.equal(
      api.isEffectivelyEnabled(status),
      status.authorization === 'granted' && status.doNotDisturb === false,
      'isEffectivelyEnabled must agree with the reported status',
    );
  }
  const esmStatus = await esm.getNotificationStatus();
  validateStatus(esmStatus);
  assert.deepEqual(esmStatus, statuses[0], 'ESM and CJS entry points must report the same status');

  let nativeAddon = false;
  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const resolvedNative = projectRequire.resolve(join(packageDir, nativeBinary));
    assert.ok(projectRequire.cache[resolvedNative], 'OpenHarmony loader did not load the packaged native addon');
    const sharedObjects = (process.report?.getReport?.().sharedObjects ?? []).map((file) =>
      file.replaceAll('\\', '/'),
    );
    assert.ok(
      sharedObjects.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony addon was not loaded: ${sharedObjects.join(', ')}`,
    );
    assert.equal(statuses[0].platform, 'openharmony');
    assert.equal(statuses[0].doNotDisturb, false);
    if (statuses[0].authorization === 'unsupported') {
      assert.equal(
        statuses[0].reason,
        'unsupportedPlatform',
        'a loaded OpenHarmony binding must only fall back to unsupportedPlatform when the NDK library is absent',
      );
    }
    nativeAddon = true;

    const childScript = [
      "'use strict';",
      "const path = require('node:path');",
      "const { createRequire } = require('node:module');",
      "const projectDir = process.argv[1];",
      "const api = createRequire(path.join(projectDir, 'package.json'))('notify-status');",
      '(async () => {',
      '  const status = await api.getNotificationStatus();',
      "  const sharedObjects = (process.report?.getReport?.().sharedObjects ?? []).map((file) => file.replaceAll('\\\\', '/'));",
      `  process.stdout.write(JSON.stringify({ status, enabled: api.isEffectivelyEnabled(status), exports: Object.keys(api).sort(), loaded: sharedObjects.some((file) => file.endsWith('/${nativeBinary}')) }));`,
      '})().catch((error) => { console.error(error); process.exit(1); });',
    ].join('\n');
    const child = run(process.execPath, ['-e', childScript, projectDir], {
      cwd: projectDir,
      capture: true,
      timeout: 30000,
    });
    const childResult = JSON.parse(child.stdout.trim());
    validateStatus(childResult.status);
    assert.equal(childResult.status.platform, 'openharmony');
    assert.equal(childResult.enabled, childResult.status.authorization === 'granted');
    assert.deepEqual(childResult.exports, ['getNotificationStatus', 'isEffectivelyEnabled']);
    assert.equal(childResult.loaded, true, 'a fresh consumer process must load the OpenHarmony addon');
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      platform: process.platform,
      status: {
        authorization: statuses[0].authorization,
        doNotDisturb: statuses[0].doNotDisturb,
        platform: statuses[0].platform,
        reason: statuses[0].reason ?? null,
      },
      concurrentCalls: statuses.length,
      esmAndCjsAligned: true,
      helperCases: helperCases.length,
      nativeAddon,
    },
    assets: [],
  };
}
