import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const upstream = '@bugsnag/plugin-electron-client-state-persistence';
const portPackage = '@ohos-npm-ports/bugsnag-plugin-electron-client-state-persistence';
const prebuildRelative = 'prebuilds/openharmony-arm64/bugsnag_pecsp_bindings.node';
const nativeExports = [
  'install',
  'updateMetadata',
  'updateFeatureFlags',
  'leaveBreadcrumb',
  'updateContext',
  'updateGroupingDiscriminator',
  'updateUser',
  'persistState',
  'setApp',
  'setDevice',
  'setSession',
  'setLastRunInfo',
  'persistLastRunInfo',
  'uninstall',
];
const pluginEvents = [
  'UserUpdate',
  'ContextUpdate',
  'GroupingDiscriminatorUpdate',
  'MetadataUpdate',
  'MetadataReplace',
  'FeatureFlagUpdate',
];

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const loaderSource = readFileSync(join(packageDir, 'client-state-persistence.js'), 'utf8');
  if (mode === 'overrides') {
    assert.equal(pkg.scripts?.install, 'node install.js');
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('install.js'));
    assert.ok(pkg.files.includes(prebuildRelative), 'OpenHarmony prebuild must be published');
    assert.ok(existsSync(join(packageDir, 'install.js')), 'install helper is missing');
    assert.match(loaderSource, /process\.platform === 'openharmony'/);
    assert.ok(loaderSource.includes(`./${prebuildRelative}`), 'loader must reference the packaged prebuild');
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api.plugin, 'function');
  assert.equal(typeof api.NativeClient, 'object');
  assert.notEqual(api.NativeClient, null);
  for (const name of nativeExports) {
    assert.equal(typeof api.NativeClient[name], 'function', `missing NativeClient.${name}`);
  }

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const prebuiltPath = join(packageDir, prebuildRelative);
    assert.ok(existsSync(prebuiltPath), 'packaged OpenHarmony prebuild is missing');
    const stat = lstatSync(prebuiltPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony prebuild is empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
    const header = readFileSync(prebuiltPath).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
    assert.equal(header[4], 2, 'OpenHarmony prebuild must be ELF64');
    assert.equal(header[5], 1, 'OpenHarmony prebuild must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony prebuild must target AArch64');
    assert.equal(existsSync(join(packageDir, 'build')), false,
      'OpenHarmony package must not carry local build outputs');
    const loaded = process.report.getReport().sharedObjects.map((file) => resolve(file));
    assert.ok(
      loaded.includes(resolve(prebuiltPath)),
      `loader did not load the packaged OpenHarmony prebuild: ${loaded.join(', ')}`,
    );
  } else if (mode === 'overrides') {
    assert.ok(
      existsSync(join(packageDir, 'build', 'Release', 'bugsnag_pecsp_bindings.node')),
      'desktop install must build build/Release/bugsnag_pecsp_bindings.node',
    );
  }

  const native = api.NativeClient;
  assert.throws(
    () => native.updateContext('before-install'),
    (error) => error instanceof Error && error.code === 'BugsnagSyncError',
  );
  assert.throws(() => native.install('only-one-argument'), TypeError);

  const workDir = mkdtempSync(join(tmpdir(), 'bugsnag-pecsp-'));
  const statePath = join(workDir, 'state.json');
  const lastRunPath = join(workDir, 'last-run-info.json');
  const pluginStatePath = join(workDir, 'plugin-state.json');
  const pluginLastRunPath = join(workDir, 'plugin-last-run-info.json');

  try {
    native.install(statePath, lastRunPath, 3, {
      context: 'initial-context',
      breadcrumbs: [{ message: 'initial' }],
      metadata: { seed: { value: 1 } },
      app: { releaseStage: 'staging' },
      device: { id: 'initial-device' },
      user: { id: 'initial-user' },
    });

    native.updateContext('OpenHarmony');
    native.updateGroupingDiscriminator('openharmony-arm64');
    native.updateUser('user-42', 'user@example.com', 'Harmony User');
    native.updateMetadata('custom', { enabled: true, nested: { count: 2 } });
    native.updateMetadata('other', { label: 'temporary-tab' });
    native.updateMetadata('other', null);
    native.updateMetadata({ seed: { kept: true }, final: { answer: 42 } });
    native.updateFeatureFlags([
      { featureFlag: 'new-ui', variant: 'on' },
      { featureFlag: 'beta' },
    ]);
    for (let index = 1; index <= 4; index += 1) {
      native.leaveBreadcrumb({ message: `crumb-${index}` });
    }
    native.setApp({ releaseStage: 'production', version: '1.2.3' });
    native.setDevice({ id: 'device-ohos', model: 'OpenHarmony' });
    native.setSession({ id: 'session-1', startedAt: '2024-01-01T00:00:00.000Z' });
    native.setLastRunInfo(JSON.stringify({ crashed: true, consecutiveCrashes: 2 }));
    native.persistState();
    native.persistLastRunInfo();

    assert.deepEqual(JSON.parse(readFileSync(statePath, 'utf8')), {
      context: 'OpenHarmony',
      breadcrumbs: [
        { message: 'crumb-2' },
        { message: 'crumb-3' },
        { message: 'crumb-4' },
      ],
      user: {
        id: 'user-42',
        email: 'user@example.com',
        name: 'Harmony User',
      },
      metadata: {
        seed: { kept: true },
        final: { answer: 42 },
      },
      featureFlags: [
        { featureFlag: 'new-ui', variant: 'on' },
        { featureFlag: 'beta' },
      ],
      groupingDiscriminator: 'openharmony-arm64',
      app: { releaseStage: 'production', version: '1.2.3' },
      device: { id: 'device-ohos', model: 'OpenHarmony' },
      session: { id: 'session-1', startedAt: '2024-01-01T00:00:00.000Z' },
    });
    assert.deepEqual(
      JSON.parse(readFileSync(lastRunPath, 'utf8')),
      { crashed: true, consecutiveCrashes: 2 },
    );

    assert.throws(
      () => native.leaveBreadcrumb('[1,2,3]'),
      (error) => error instanceof Error && error.code === 'BugsnagSyncError' && /object/.test(error.message),
    );
    assert.throws(() => native.updateMetadata(42), TypeError);
    assert.throws(() => native.updateFeatureFlags({}), TypeError);
    assert.throws(() => native.setApp('not-an-object'), TypeError);
    assert.throws(() => native.updateContext(123), TypeError);

    native.uninstall();
    assert.throws(
      () => native.updateContext('after-uninstall'),
      (error) => error instanceof Error && error.code === 'BugsnagSyncError',
    );

    const loggerErrors = [];
    const breadcrumbHandlers = [];
    const listeners = new Map();
    const pluginLookups = [];
    const client = {
      _config: {
        autoDetectErrors: true,
        enabledErrorTypes: { nativeCrashes: true },
      },
      _logger: { error: (error) => loggerErrors.push(error) },
      addOnBreadcrumb: (handler, system) => {
        breadcrumbHandlers.push({ handler, system });
      },
      getPlugin: (name) => {
        pluginLookups.push(name);
        return {
          emitter: {
            on: (event, handler) => {
              listeners.set(event, handler);
            },
          },
        };
      },
    };

    const plugin = api.plugin(api.NativeClient);
    assert.equal(typeof plugin.load, 'function');
    plugin.load(client);
    assert.equal(breadcrumbHandlers.length, 1);
    assert.equal(breadcrumbHandlers[0].system, true);
    assert.deepEqual(pluginLookups, ['clientStateManager']);
    assert.deepEqual([...listeners.keys()].sort(), [...pluginEvents].sort());

    native.install(pluginStatePath, pluginLastRunPath, 5, {
      context: 'plugin-initial',
      breadcrumbs: [],
    });
    listeners.get('ContextUpdate')('plugin-context');
    listeners.get('UserUpdate')({
      id: 'plugin-user',
      email: 'plugin@example.com',
      name: 'Plugin User',
    });
    listeners.get('GroupingDiscriminatorUpdate')('plugin-group');
    listeners.get('MetadataUpdate')({ section: 'section-a', values: { key: 'value' } });
    listeners.get('MetadataUpdate')({ section: 'section-b', values: { nested: { ok: true } } });
    listeners.get('MetadataReplace')({ fresh: { value: 1 } });
    listeners.get('FeatureFlagUpdate')([
      { name: 'new-ui', variant: 'on' },
      { name: 'beta', variant: null },
      null,
    ]);
    breadcrumbHandlers[0].handler({ message: 'plugin-crumb' });
    breadcrumbHandlers[0].handler('[1,2]');
    native.persistState();

    assert.deepEqual(JSON.parse(readFileSync(pluginStatePath, 'utf8')), {
      context: 'plugin-context',
      breadcrumbs: [{ message: 'plugin-crumb' }],
      user: {
        id: 'plugin-user',
        email: 'plugin@example.com',
        name: 'Plugin User',
      },
      metadata: { fresh: { value: 1 } },
      featureFlags: [
        { featureFlag: 'new-ui', variant: 'on' },
        { featureFlag: 'beta' },
      ],
      groupingDiscriminator: 'plugin-group',
    });
    assert.equal(loggerErrors.length, 1);
    assert.ok(loggerErrors[0] instanceof Error);
    assert.equal(loggerErrors[0].code, 'BugsnagSyncError');

    const disabledProfiles = [
      { autoDetectErrors: false, enabledErrorTypes: { nativeCrashes: true } },
      { autoDetectErrors: true, enabledErrorTypes: { nativeCrashes: false } },
    ];
    for (const config of disabledProfiles) {
      const calls = { breadcrumbs: 0, plugins: 0 };
      plugin.load({
        _config: config,
        _logger: { error: () => {} },
        addOnBreadcrumb: () => {
          calls.breadcrumbs += 1;
        },
        getPlugin: () => {
          calls.plugins += 1;
          return { emitter: { on: () => {} } };
        },
      });
      assert.deepEqual(calls, { breadcrumbs: 0, plugins: 0 });
    }

    native.uninstall();

    return {
      result: {
        nativeExports: nativeExports.length,
        statePersistence: true,
        breadcrumbLimit: 3,
        lastRunInfo: true,
        nativeErrorsValidated: 6,
        pluginEvents: pluginEvents.length,
        pluginFeatureFlags: 2,
        pluginErrorsLogged: true,
        disabledProfilesIgnored: disabledProfiles.length,
      },
      assets: [],
    };
  } finally {
    try {
      native.uninstall();
    } catch {
      // The native layer may already be uninstalled or failed to initialize.
    }
    rmSync(workDir, { recursive: true, force: true });
  }
}
