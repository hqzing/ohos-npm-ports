// @test-platforms: openharmony
// @test-platform-reason: Upstream only implements Windows and macOS policy backends; this port adds a source-built OpenHarmony arm64 addon and verifies its policy backend on OpenHarmony while desktop consumers keep upstream.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@vscodium/policy-watcher';
const portPackage = '@ohos-npm-ports/vscodium-policy-watcher';
const nativeBinary = 'build/Release/vscodium-policy-watcher.node';

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function waitFor(predicate, label, timeoutMilliseconds = 8000) {
  const deadline = Date.now() + timeoutMilliseconds;
  return new Promise((resolve, reject) => {
    const check = () => {
      let value;
      try {
        value = predicate();
      } catch (error) {
        reject(error);
        return;
      }
      if (value) {
        resolve(value);
      } else if (Date.now() >= deadline) {
        reject(new Error(`Timed out waiting for ${label}`));
      } else {
        setTimeout(check, 25);
      }
    };
    check();
  });
}

function writePolicy(policyPath, value) {
  const temporary = `${policyPath}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, policyPath);
}

function assertPolicyEvent(event, expected) {
  for (const name of Object.keys(event)) {
    assert.ok(Object.hasOwn(expected, name), `unexpected policy key ${name}`);
  }
  for (const [name, value] of Object.entries(expected)) {
    assert.equal(event[name], value, `unexpected value for policy ${name}`);
  }
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');

  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.equal(pkg.scripts, undefined, 'development scripts must not be published');
    assert.ok(pkg.files.includes('index.js'));
    assert.ok(pkg.files.includes('index.d.ts'));
    assert.ok(pkg.files.includes(nativeBinary));
    assert.equal(typeof pkg.dependencies?.bindings, 'string');
    assert.equal(typeof pkg.dependencies?.['node-addon-api'], 'string');
    assert.equal(existsSync(join(packageDir, 'binding.gyp')), false, 'binding.gyp must not be published');
    assert.equal(existsSync(join(packageDir, 'src')), false, 'source files must not be published');
    assert.equal(existsSync(join(packageDir, 'node_modules')), false, 'node_modules must not be published');

    const binaryPath = join(packageDir, nativeBinary);
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'addon must be a non-empty regular file');
    assert.equal(stat.mode & 0o111, 0, 'addon must not be executable');
    const header = Buffer.alloc(20);
    const fd = openSync(binaryPath, 'r');
    try {
      assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
    } finally {
      closeSync(fd);
    }
    assert.ok(header.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])), 'addon must be an ELF file');
    assert.equal(header[4], 2, 'addon must be 64-bit');
    assert.equal(header[5], 1, 'addon must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api.createWatcher, 'function');
  assert.match(Function.prototype.toString.call(api.createWatcher), /\[native code\]/);
  const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
  assert.ok(
    sharedObjects.some((file) => file.endsWith(`/${nativeBinary}`)),
    `OpenHarmony addon was not loaded: ${sharedObjects.join(', ')}`,
  );

  assert.throws(() => api.createWatcher(), /Expected 3 arguments/);
  assert.throws(() => api.createWatcher(1, 'Product', {}, () => {}), /Expected first arg to be string/);
  assert.throws(() => api.createWatcher('Vendor', 1, {}, () => {}), /Expected second arg to be string/);
  assert.throws(() => api.createWatcher('Vendor', 'Product', null, () => {}), /Expected third arg to be object/);
  assert.throws(() => api.createWatcher('Vendor', 'Product', {}, 'callback'), /Expected fourth arg to be function/);
  assert.throws(
    () => api.createWatcher('Vendor', 'Product', {}, () => {}, 'options'),
    /Expected fifth arg to be object/,
  );
  assert.throws(
    () => api.createWatcher('Vendor', 'Product', {}, () => {}, { registryPath: 1 }),
    /Expected options\.registryPath to be string/,
  );
  assert.throws(
    () => api.createWatcher('Vendor', 'Product', {}, () => {}, { policyPath: 1 }),
    /Expected options\.policyPath to be string/,
  );
  assert.throws(
    () => api.createWatcher('Vendor', 'Product', { Setting: null }, () => {}),
    /Expected policy to be object/,
  );
  assert.throws(
    () => api.createWatcher('Vendor', 'Product', { Setting: { type: [] } }, () => {}),
    /Expected policy type array to be non-empty/,
  );
  assert.throws(
    () => api.createWatcher('Vendor', 'Product', { Setting: { type: ['string', 1] } }, () => {}),
    /Expected policy type array entries to be strings/,
  );
  assert.throws(
    () => api.createWatcher('Vendor', 'Product', { Setting: { type: 'invalid' } }, () => {}),
    /Unknown policy type/,
  );

  const directory = mkdtempSync(join(tmpdir(), 'vscodium-policy-watcher-port-'));
  const policyPath = join(directory, 'policies.json');
  const watchers = [];
  try {
    const policies = {
      UpdateMode: { type: 'string' },
      SCMInputFontSize: { type: 'number' },
      Telemetry: { type: 'boolean' },
      UnionSetting: { type: ['string', 'number', 'boolean'] },
      MissingSetting: { type: 'string' },
    };

    writeFileSync(policyPath, '{"UpdateMode":');
    const events = [];
    const watcher = api.createWatcher(
      'VSCodium',
      'VSCodium',
      policies,
      (update) => events.push({ ...update }),
      { policyPath },
    );
    watchers.push(watcher);
    assert.equal(typeof watcher.dispose, 'function');

    await waitFor(() => events.length >= 1, 'initial callback for malformed policy file');
    assertPolicyEvent(events[0], {
      UpdateMode: undefined,
      SCMInputFontSize: undefined,
      Telemetry: undefined,
      UnionSetting: undefined,
      MissingSetting: undefined,
    });

    writePolicy(policyPath, {
      UpdateMode: 'manual',
      SCMInputFontSize: 14,
      Telemetry: false,
      UnionSetting: true,
    });
    await waitFor(() => events.length >= 2 && events.at(-1).UpdateMode === 'manual', 'initial policy values');
    assertPolicyEvent(events.at(-1), {
      UpdateMode: 'manual',
      SCMInputFontSize: 14,
      Telemetry: false,
      UnionSetting: true,
      MissingSetting: undefined,
    });

    const updatedCount = events.length;
    writePolicy(policyPath, {
      UpdateMode: 'default',
      SCMInputFontSize: 24,
      Telemetry: true,
      UnionSetting: 'relaxed',
    });
    await waitFor(
      () => events.length > updatedCount && events.at(-1).UpdateMode === 'default',
      'updated policy values',
    );
    assertPolicyEvent(events.at(-1), {
      UpdateMode: 'default',
      SCMInputFontSize: 24,
      Telemetry: true,
      UnionSetting: 'relaxed',
      MissingSetting: undefined,
    });

    const removedCount = events.length;
    writePolicy(policyPath, {
      UpdateMode: 'default',
      SCMInputFontSize: 24,
      UnionSetting: 'relaxed',
    });
    await waitFor(
      () => events.length > removedCount && events.at(-1).Telemetry === undefined,
      'removed policy value',
    );
    assertPolicyEvent(events.at(-1), {
      UpdateMode: 'default',
      SCMInputFontSize: 24,
      Telemetry: undefined,
      UnionSetting: 'relaxed',
      MissingSetting: undefined,
    });

    const mismatchCount = events.length;
    writePolicy(policyPath, {
      UpdateMode: 42,
      SCMInputFontSize: '14',
      Telemetry: 'yes',
      UnionSetting: 7,
      MissingSetting: null,
    });
    await waitFor(
      () =>
        events.length > mismatchCount &&
        events.at(-1).UpdateMode === undefined &&
        events.at(-1).SCMInputFontSize === undefined &&
        events.at(-1).Telemetry === undefined &&
        events.at(-1).UnionSetting === 7 &&
        events.at(-1).MissingSetting === undefined,
      'policy type filtering and union value',
    );
    assertPolicyEvent(events.at(-1), {
      UpdateMode: undefined,
      SCMInputFontSize: undefined,
      Telemetry: undefined,
      UnionSetting: 7,
      MissingSetting: undefined,
    });

    const unionCount = events.length;
    writePolicy(policyPath, {
      UpdateMode: 'manual',
      SCMInputFontSize: 12,
      Telemetry: false,
      UnionSetting: ['string'],
    });
    await waitFor(
      () => events.length > unionCount && events.at(-1).UnionSetting === undefined && events.at(-1).UpdateMode === 'manual',
      'union type rejection for composite value',
    );
    assertPolicyEvent(events.at(-1), {
      UpdateMode: 'manual',
      SCMInputFontSize: 12,
      Telemetry: false,
      UnionSetting: undefined,
      MissingSetting: undefined,
    });

    const emptyEvents = [];
    const emptyWatcher = api.createWatcher('VSCodium', 'EmptyPolicies', {}, (update) => emptyEvents.push({ ...update }), {
      policyPath,
    });
    watchers.push(emptyWatcher);
    await waitFor(() => emptyEvents.length >= 1, 'initial callback for empty policy map');
    assert.deepEqual(emptyEvents[0], {});
    emptyWatcher.dispose();

    const defaultEvents = [];
    const defaultWatcher = api.createWatcher(
      'PortTestVendor',
      `PortTestProduct${process.pid}`,
      { Setting: { type: 'string' } },
      (update) => defaultEvents.push({ ...update }),
    );
    watchers.push(defaultWatcher);
    await waitFor(() => defaultEvents.length >= 1, 'initial callback for default policy path');
    assertPolicyEvent(defaultEvents[0], { Setting: undefined });
    defaultWatcher.dispose();

    await delay(250);
    const disposedCount = events.length;
    watcher.dispose();
    writePolicy(policyPath, {
      UpdateMode: 'after-dispose',
      SCMInputFontSize: 16,
      Telemetry: true,
      UnionSetting: 'ignored',
    });
    await delay(400);
    assert.equal(events.length, disposedCount, 'disposed watcher must not emit more callbacks');

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        nativeBinding: true,
        exports: ['createWatcher'],
        argumentValidation: true,
        invalidPolicyFileRecovery: true,
        initialCallback: true,
        updates: true,
        removals: true,
        typeFiltering: true,
        unionTypes: true,
        compositeRejection: true,
        emptyPolicies: true,
        defaultPolicyPath: true,
        dispose: true,
      },
      assets: [],
    };
  } finally {
    for (const watcher of watchers) {
      try {
        watcher.dispose();
      } catch {
        // Watchers are already disposed in the happy path.
      }
    }
    await delay(100);
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
