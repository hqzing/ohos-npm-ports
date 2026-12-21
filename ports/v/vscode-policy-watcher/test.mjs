import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@vscode/policy-watcher';
const portPackage = '@ohos-npm-ports/vscode-policy-watcher';
const addonRel = 'build/Release/vscode-policy-watcher.node';

function withTimeout(promise, label, timeout = 6000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), timeout);
    }),
  ]).finally(() => clearTimeout(timer));
}

function validateArguments(api) {
  assert.throws(() => api.createWatcher(), /Expected 3 arguments/);
  assert.throws(() => api.createWatcher(123, {}, () => {}), /Expected first arg to be string/);
  assert.throws(() => api.createWatcher('com.visualstudio.code.oss', null, () => {}), /Expected second arg to be object/);
  assert.throws(() => api.createWatcher('com.visualstudio.code.oss', {}, 'not-a-fn'), /Expected third arg to be function/);
  assert.throws(
    () => api.createWatcher('com.visualstudio.code.oss', {}, () => {}, 'not-an-obj'),
    /Expected fourth arg to be object/,
  );
  assert.throws(
    () => api.createWatcher('com.visualstudio.code.oss', {}, () => {}, { registryPath: 123 }),
    /Expected options\.registryPath to be string/,
  );
  assert.throws(
    () => api.createWatcher('com.visualstudio.code.oss', { PolicyA: 'not-an-obj' }, () => {}),
    /Expected policy to be object/,
  );
  assert.throws(
    () => api.createWatcher('com.visualstudio.code.oss', { PolicyA: { type: [] } }, () => {}),
    /Expected policy type array to be non-empty/,
  );
  assert.throws(
    () => api.createWatcher('com.visualstudio.code.oss', { PolicyA: { type: [123] } }, () => {}),
    /Expected policy type array entries to be strings/,
  );
  assert.throws(
    () => api.createWatcher('com.visualstudio.code.oss', { PolicyA: { type: 123 } }, () => {}),
    /Expected policy type to be a string or non-empty string array/,
  );
  assert.throws(
    () => api.createWatcher('com.visualstudio.code.oss', { PolicyA: { type: 'invalid' } }, () => {}),
    /Unknown policy type 'invalid'/,
  );
}

function createUpdateQueue() {
  const updates = [];
  const waiters = [];
  return {
    push(update) {
      updates.push(update);
      for (let index = 0; index < waiters.length; index += 1) {
        const waiter = waiters[index];
        if (waiter.predicate(update)) {
          waiters.splice(index, 1);
          index -= 1;
          waiter.resolve(update);
        }
      }
    },
    waitFor(predicate, label, timeout = 6000) {
      const existing = updates.find(predicate);
      if (existing !== undefined) return Promise.resolve(existing);
      return withTimeout(
        new Promise((resolve) => waiters.push({ predicate, resolve })),
        label,
        timeout,
      );
    },
    get count() {
      return updates.length;
    },
  };
}

function writePolicyFile(file, content) {
  const temporary = `${file}.tmp`;
  writeFileSync(temporary, typeof content === 'string' ? content : `${JSON.stringify(content)}\n`);
  renameSync(temporary, file);
}

async function checkInitialCallback(api) {
  let resolveUpdate;
  const updatePromise = new Promise((resolve) => {
    resolveUpdate = resolve;
  });
  const watcher = api.createWatcher(
    'com.visualstudio.code.oss',
    {
      UpdateMode: { type: 'string' },
      SCMInputFontSize: { type: 'number' },
      DisableFeedback: { type: 'boolean' },
      UnionSetting: { type: ['string', 'number', 'boolean'] },
    },
    (update) => resolveUpdate(update),
  );
  try {
    const update = await withTimeout(updatePromise, 'initial callback');
    assert.equal(typeof update, 'object');
    assert.ok(update !== null);
  } finally {
    watcher.dispose();
    watcher.dispose();
  }
}

function checkThreadpoolNonBlocking(projectDir, run, manifestPath) {
  const script = `
    const fs = require('node:fs/promises');
    const { createWatcher } = require('@vscode/policy-watcher');
    const w1 = createWatcher('com.visualstudio.code.oss', { UpdateMode: { type: 'string' } }, () => {});
    const w2 = createWatcher('com.visualstudio.code.oss', { DisableFeedback: { type: 'boolean' } }, async () => {
      const pkg = JSON.parse(await fs.readFile(${JSON.stringify(manifestPath)}, 'utf8'));
      if (typeof pkg.version !== 'string' || pkg.main !== 'index.js') process.exit(2);
      w1.dispose();
      w2.dispose();
      console.log('ok');
    });
  `;
  const result = run(process.execPath, ['-e', script], {
    cwd: projectDir,
    capture: true,
    env: { ...process.env, UV_THREADPOOL_SIZE: '1' },
    timeout: 10000,
  });
  assert.equal(result.stdout.trim(), 'ok');
}

function checkExitCleanup(projectDir, run) {
  const script = `
    const { createWatcher } = require('@vscode/policy-watcher');
    createWatcher('com.visualstudio.code.oss', { UpdateMode: { type: 'string' } }, () => {
      process.exit(0);
    });
  `;
  const result = run(process.execPath, ['-e', script], {
    cwd: projectDir,
    capture: true,
    timeout: 10000,
  });
  assert.equal(result.code, 0);
  assert.equal(result.stderr.trim(), '');
}

async function checkOpenHarmonyPolicyFile(api, resolvePackage, mode) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes(addonRel), 'published files must include the OpenHarmony addon');
  assert.ok(pkg.files.includes('binding.gyp'), 'desktop source build metadata must be published');
  assert.ok(pkg.files.includes('install.js'), 'conditional install script must be published');
  assert.notEqual(pkg.gypfile, false, 'desktop consumers must keep the node-gyp build path');
  assert.equal(pkg.scripts?.install, 'node install.js');

  const addonPath = join(packageDir, addonRel);
  assert.ok(existsSync(addonPath), 'missing packaged OpenHarmony addon');
  const stat = lstatSync(addonPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony addon must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
  const header = readFileSync(addonPath).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, 'OpenHarmony addon must be 64-bit');
  assert.equal(header[5], 1, 'OpenHarmony addon must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony addon must target AArch64');
  const shared = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
  assert.ok(
    shared.some((file) => file.endsWith(`/${addonRel}`)),
    `bindings loader did not load the packaged OpenHarmony addon: ${shared.join(', ')}`,
  );

  assert.throws(
    () => api.createWatcher('product', {}, () => {}, { policyFile: 123 }),
    /Expected options\.policyFile to be string/,
  );

  const directory = mkdtempSync(join(tmpdir(), 'vscode-policy-watcher-port-'));
  const policyFile = join(directory, 'policy.json');
  const queue = createUpdateQueue();
  const policies = {
    UpdateMode: { type: 'string' },
    SCMInputFontSize: { type: 'number' },
    DisableFeedback: { type: 'boolean' },
    UnionSetting: { type: ['string', 'number', 'boolean'] },
    UnionLimited: { type: ['string', 'number'] },
    Escaped: { type: 'string' },
    WrongType: { type: 'string' },
    MissingPolicy: { type: 'number' },
    NullValue: { type: 'string' },
    Nested: { type: 'boolean' },
  };
  let watcher;
  try {
    writePolicyFile(policyFile, {
      UpdateMode: 'manual',
      SCMInputFontSize: 14,
      DisableFeedback: true,
      UnionSetting: 42,
      UnionLimited: true,
      Escaped: 'line\nquote"\u00e9',
      WrongType: 123,
      NullValue: null,
      Nested: { enabled: true },
      IgnoredArray: [1, 'two', false],
    });
    watcher = api.createWatcher('com.visualstudio.code.oss', policies, (update) => queue.push(update), {
      policyFile,
    });

    const initial = await queue.waitFor((update) => update.UpdateMode === 'manual', 'initial file policies');
    assert.equal(initial.SCMInputFontSize, 14);
    assert.equal(initial.DisableFeedback, true);
    assert.equal(initial.UnionSetting, 42);
    assert.equal(initial.Escaped, 'line\nquote"\u00e9');
    for (const absent of ['UnionLimited', 'WrongType', 'MissingPolicy', 'NullValue', 'Nested']) {
      assert.equal(updateHasOwn(initial, absent), false, `${absent} must not be reported when unset or mistyped`);
    }

    writePolicyFile(policyFile, {
      UpdateMode: 'auto',
      SCMInputFontSize: 20.5,
      DisableFeedback: false,
      UnionSetting: true,
      UnionLimited: 7,
      Escaped: 'updated',
    });
    const changed = await queue.waitFor(
      (update) =>
        update.UpdateMode === 'auto' &&
        update.SCMInputFontSize === 20.5 &&
        update.DisableFeedback === false &&
        update.UnionSetting === true &&
        update.UnionLimited === 7 &&
        update.Escaped === 'updated',
      'updated file policies',
    );
    assert.equal(changed.UnionSetting, true);

    writePolicyFile(policyFile, {
      UpdateMode: 'auto',
      SCMInputFontSize: 20.5,
      DisableFeedback: false,
      UnionSetting: 'legacy',
      UnionLimited: 'seven',
    });
    const removed = await queue.waitFor(
      (update) => update.UnionSetting === 'legacy' && update.UnionLimited === 'seven',
      'removed policy update',
    );
    assert.equal(updateHasOwn(removed, 'Escaped'), true, 'removed policy must be reported with undefined');
    assert.equal(removed.Escaped, undefined);

    rmSync(policyFile);
    const cleared = await queue.waitFor(
      (update) => updateHasOwn(update, 'UpdateMode') && update.UpdateMode === undefined,
      'cleared policy file update',
    );
    assert.equal(updateHasOwn(cleared, 'UnionSetting'), true);
    assert.equal(cleared.UnionSetting, undefined);

    writePolicyFile(policyFile, {
      UpdateMode: 'recovered',
      SCMInputFontSize: 3,
      DisableFeedback: true,
      UnionSetting: 'again',
      UnionLimited: 1,
    });
    const recovered = await queue.waitFor(
      (update) => update.UpdateMode === 'recovered' && update.UnionSetting === 'again',
      'recreated policy file update',
    );
    assert.equal(recovered.SCMInputFontSize, 3);
    assert.equal(recovered.DisableFeedback, true);

    writePolicyFile(policyFile, '{ invalid json');
    const invalid = await queue.waitFor(
      (update) => updateHasOwn(update, 'UpdateMode') && update.UpdateMode === undefined,
      'invalid JSON fallback update',
    );
    assert.equal(updateHasOwn(invalid, 'SCMInputFontSize'), true);
    assert.equal(invalid.SCMInputFontSize, undefined);

    watcher.dispose();
    watcher.dispose();
    const countAfterDispose = queue.count;
    writePolicyFile(policyFile, {
      UpdateMode: 'after-dispose',
      SCMInputFontSize: 99,
      DisableFeedback: false,
    });
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(queue.count, countAfterDispose, 'disposed watcher must not report further updates');
    watcher = undefined;
  } finally {
    watcher?.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
}

function updateHasOwn(update, key) {
  return Object.prototype.hasOwnProperty.call(update, key);
}

export default async function test({ projectDir, mode, version, revision, requirePackage, resolvePackage, run }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');

  const api = requirePackage(upstream);
  assert.equal(typeof api.createWatcher, 'function');

  const result = {
    name: pkg.name,
    version: pkg.version,
    platform: process.platform,
    supported: process.platform !== 'linux',
    argumentValidation: false,
    initialCallback: false,
    disposeIdempotent: false,
    threadpoolNonBlocking: false,
    exitCleanup: false,
  };

  if (process.platform === 'linux') {
    assert.throws(
      () => api.createWatcher('com.visualstudio.code.oss', {}, () => {}),
      /Unsupported platform/,
    );
    result.unsupportedPlatform = true;
  } else {
    validateArguments(api);
    result.argumentValidation = true;

    await checkInitialCallback(api);
    result.initialCallback = true;
    result.disposeIdempotent = true;

    checkThreadpoolNonBlocking(projectDir, run, manifestPath);
    result.threadpoolNonBlocking = true;

    checkExitCleanup(projectDir, run);
    result.exitCleanup = true;

    if (process.platform === 'openharmony') {
      await checkOpenHarmonyPolicyFile(api, resolvePackage, mode);
      Object.assign(result, {
        manifest: true,
        loaderWiring: true,
        filePolicies: true,
        fileUpdates: true,
        fileRemoval: true,
        fileClearAndRecreate: true,
        invalidJsonFallback: true,
        unionTypes: true,
        postDisposeQuiet: true,
      });
    }
  }

  return { result, assets: [] };
}
