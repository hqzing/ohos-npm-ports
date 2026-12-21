import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@e2e-dev/desktop';
const portPackage = '@ohos-npm-ports/e2e-dev-desktop';
const baseActions = [
  'tap',
  'secondaryTap',
  'fill',
  'clear',
  'check',
  'uncheck',
  'focus',
  'scrollIntoView',
  'selectOption',
  'swipe',
  'press',
];
const physicalActions = [...baseActions, 'doubleTap', 'hover'];
const pointerActions = ['tap', 'doubleTap', 'secondaryTap', 'hover'];
const capabilities = ['actions', 'artifacts', 'desktop', 'keyboard', 'location', 'observation'];

function expectInvalidConfig(action, pattern) {
  assert.throws(
    action,
    (error) => {
      assert.equal(error?.name, 'ConfigurationError');
      assert.equal(error?.code, 'INVALID_CONFIG');
      if (pattern !== undefined) {
        assert.match(error.message, pattern);
      }
      return true;
    },
  );
}

export default async function test({ importPackage, resolvePackage, projectDir, mode, version, revision }) {
  const packageRoot = dirname(dirname(resolvePackage(upstream)));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.exports?.['.']?.default, './dist/index.js');
  assert.equal(pkg.exports?.['./engine']?.default, './dist/engine-entry.js');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('dist'), 'published files must include dist');
  assert.ok(pkg.files.includes('NOTICE'), 'published files must include NOTICE');
  assert.equal(pkg.dependencies?.['@napi-rs/image'], '1.16.0');
  assert.equal(pkg.optionalDependencies?.['@e2e-dev/desktop-darwin-arm64'], version);
  assert.equal(pkg.optionalDependencies?.['@e2e-dev/desktop-darwin-x64'], version);

  if (mode === 'overrides') {
    assert.equal(pkg.scripts, undefined, 'development scripts must be cleared');
    assert.equal(pkg.publishConfig?.registry, undefined, 'upstream publish registry must be removed');
    const pngSource = readFileSync(join(packageRoot, 'dist', 'png.js'), 'utf8');
    assert.ok(
      !/^import\s+[^;]*@napi-rs\/image/m.test(pngSource),
      'dist/png.js must not eagerly import the desktop PNG codec',
    );
    assert.ok(pngSource.includes('createRequire(import.meta.url)'), 'dist/png.js must load the codec lazily');
    assert.ok(pngSource.includes("ownRequire('@napi-rs/image')"), 'dist/png.js must resolve the codec on demand');
    const png = await import(pathToFileURL(join(packageRoot, 'dist', 'png.js')).href);
    for (const name of ['windowImage', 'describeCapture', 'encodePng']) {
      assert.equal(typeof png[name], 'function', `missing png export ${name}`);
    }
  }

  const engineModule = await importPackage(`${upstream}/engine`);
  const mainModule = await importPackage(upstream);
  assert.equal(typeof engineModule.desktop, 'function', 'missing desktop export');
  assert.equal(engineModule.default, engineModule.desktop, 'engine default export must be desktop');
  assert.equal(mainModule.desktop, engineModule.desktop, 'main entry must re-export desktop');
  assert.equal(mainModule.default, engineModule.desktop, 'main default export must be desktop');
  for (const name of ['test', 'describe', 'beforeEach', 'afterEach', 'beforeAll', 'afterAll']) {
    assert.equal(typeof mainModule[name], 'function', `missing main export ${name}`);
  }

  const engine = engineModule.desktop();
  assert.equal(engine.name, 'desktop');
  assert.equal(engine.version, pkg.version);
  assert.equal(engine.platform, 'macos');
  assert.equal(engine.spiVersion, 1);
  assert.equal(engine.workers, 1);
  assert.equal(engine.launchArgumentValues, true);
  assert.deepEqual(engine.actions, baseActions);
  assert.deepEqual([...engine.capabilities].sort(), capabilities);
  assert.equal(engine.pointerActions, undefined);
  assert.equal(engine.performAt, undefined);
  for (const name of [
    'prepare',
    'doctor',
    'init',
    'startAttempt',
    'endAttempt',
    'dispose',
    'observe',
    'locate',
    'perform',
    'validateApp',
  ]) {
    assert.equal(typeof engine[name], 'function', `missing engine hook ${name}`);
  }
  assert.equal(typeof engine.keyboard.type, 'function');
  assert.equal(typeof engine.keyboard.press, 'function');
  assert.equal(typeof engine.artifacts.screenshot, 'function');
  assert.equal(typeof engine.session.restart, 'function');
  assert.equal(typeof engine.fixtures.desktop, 'function');

  const physical = engineModule.desktop({
    physicalInput: true,
    snapshot: 'interactive',
    settle: false,
    maxDepth: 50,
  });
  assert.deepEqual(physical.actions, physicalActions);
  assert.deepEqual(physical.pointerActions, pointerActions);
  assert.equal(typeof physical.performAt, 'function');
  assert.equal(physical.workers, 1);

  for (const options of [
    {},
    { snapshot: 'full' },
    { snapshot: 'interactive' },
    { physicalInput: false },
    { settle: 0 },
    { settle: 25 },
    { settle: false },
    { maxDepth: 1 },
    { maxDepth: 50 },
  ]) {
    assert.equal(engineModule.desktop(options).name, 'desktop');
  }

  const invalidOptions = [
    [null, /must be an object/],
    [{ snapshot: 'all' }, /snapshot/],
    [{ physicalInput: 'yes' }, /physicalInput/],
    [{ settle: 1.5 }, /settle/],
    [{ maxDepth: 0 }, /maxDepth/],
    [{ maxDepth: 51 }, /maxDepth/],
    [{ maxDepth: 2.5 }, /maxDepth/],
    [{ binary: '/usr/local/bin/agent-desktop' }, /unknown key/],
    [{ bogus: 1 }, /unknown key/],
  ];
  for (const [options, pattern] of invalidOptions) {
    expectInvalidConfig(() => engineModule.desktop(options), pattern);
  }

  const checkApp = (app) => engine.validateApp(app, { targetName: 'mac' });
  for (const app of [
    {},
    { url: 'http://localhost:3000' },
    { bundleId: 'com.example.app', permissions: { camera: 'grant' } },
    { appPath: 'build/App.zip' },
    { appPath: '/tmp/App.zip' },
  ]) {
    expectInvalidConfig(() => checkApp(app), /INVALID_CONFIG|app\.|target/);
  }
  for (const app of [
    { bundleId: 'com.example.app' },
    { appPath: 'build/App.app' },
    { bundleId: 'com.example.app', appPath: 'build/App.app' },
  ]) {
    assert.doesNotThrow(() => checkApp(app));
  }

  let platformBehavior = 'darwin';
  if (process.platform !== 'darwin') {
    platformBehavior = 'unsupported';
    const message = `desktop() is not supported on ${process.platform}: it drives macOS apps only`;
    await assert.rejects(
      async () => engine.prepare(),
      (error) => error?.name === 'ConfigurationError' && error?.code === 'UNSUPPORTED_CAPABILITY' && error?.message === message,
    );
    await assert.rejects(
      async () => engine.init({}),
      (error) => error?.name === 'ConfigurationError' && error?.code === 'UNSUPPORTED_CAPABILITY' && error?.message === message,
    );
    const checks = await engine.doctor({
      projectRoot: projectDir,
      app: { bundleId: 'com.example.app' },
      signal: new AbortController().signal,
    });
    assert.deepEqual(checks, [{ id: 'platform', status: 'fail', message }]);
  }

  return {
    result: {
      exports: ['.', './engine'],
      defaultExportIsDesktop: true,
      engine: {
        name: 'desktop',
        platform: 'macos',
        workers: 1,
        actions: baseActions,
        physicalActions,
        pointerActions,
        capabilities,
      },
      optionsChecked: invalidOptions.length + 9,
      appsChecked: 8,
      platformBehavior,
    },
    assets: [],
  };
}
