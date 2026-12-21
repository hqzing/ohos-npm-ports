import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = 'unique-pid';
const portPackage = '@ohos-npm-ports/unique-pid';
const tokenPrefix = 'upid1.';

const encodeToken = (identity) =>
  tokenPrefix + Buffer.from(JSON.stringify(identity)).toString('base64url');

export default async function test({ projectDir, run, mode, version, revision }) {
  const packageDir = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.os) && pkg.os.includes('openharmony'),
      'the published package must declare openharmony in os');
    assert.equal(pkg.scripts, undefined, 'development scripts must not remain in the published package');
  }

  const api = await import(pathToFileURL(join(packageDir, 'index.mjs')).href);
  assert.equal(typeof api.capture, 'function');
  assert.equal(typeof api.check, 'function');
  assert.equal(typeof api.decode, 'function');

  // Invalid PID arguments are returned as structured errors, never thrown.
  const invalidPids = [0, -1, 1.5, 2147483648, '1', null, undefined, Number.NaN];
  for (const pid of invalidPids) {
    const result = api.capture(pid);
    assert.equal(result.ok, false, `capture(${String(pid)}) must fail`);
    assert.equal(result.error.code, 'INVALID_ARGUMENT');
    assert.equal(typeof result.error.message, 'string');
  }

  // Capture, decode, and re-check the current process through the OS identity.
  const captured = api.capture(process.pid);
  assert.equal(captured.ok, true);
  assert.equal(typeof captured.value, 'string');
  assert.ok(captured.value.startsWith(tokenPrefix));

  const decoded = api.decode(captured.value);
  assert.equal(decoded.ok, true);
  assert.equal(decoded.value.version, 1);
  assert.equal(decoded.value.platform, process.platform);
  assert.equal(decoded.value.pid, process.pid);
  assert.equal(typeof decoded.value.startTime, 'string');
  if (process.platform === 'linux' || process.platform === 'openharmony') {
    assert.match(decoded.value.bootId, /^[a-f0-9-]{36}:[0-9]+:[0-9]+$/);
    assert.match(decoded.value.startTime, /^[0-9]+$/);
  }
  assert.deepEqual(api.check(captured.value), { ok: true, value: 'same' });

  // A valid token for another platform reports a different process identity.
  const otherPlatform = process.platform === 'win32'
    ? {
      version: 1,
      platform: 'linux',
      pid: process.pid,
      bootId: '00000000-0000-4000-8000-000000000000:1:1',
      startTime: '12345',
    }
    : {
      version: 1,
      platform: 'win32',
      pid: process.pid,
      bootId: null,
      startTime: '12345',
    };
  const otherToken = encodeToken(otherPlatform);
  assert.equal(api.decode(otherToken).ok, true);
  assert.deepEqual(api.check(otherToken), { ok: true, value: 'different' });

  // Malformed or invalid identity tokens map to INVALID_TOKEN.
  const invalidTokens = [
    '',
    'upid1.',
    'upid2.AAAA',
    'upid1.!!!!',
    'x'.repeat(1025),
    encodeToken({ ...decoded.value, version: 2 }),
    encodeToken({ ...decoded.value, pid: 0 }),
    encodeToken({ ...decoded.value, extra: true }),
  ];
  for (const token of invalidTokens) {
    const result = api.decode(token);
    assert.equal(result.ok, false);
    assert.equal(result.error.code, 'INVALID_TOKEN');
    assert.equal(api.check(token).error.code, 'INVALID_TOKEN');
  }

  // The port must validate and inspect OpenHarmony procfs identities. On a
  // desktop host the platform check short-circuits to "different"; on
  // OpenHarmony the changed start time proves the identity changed.
  if (mode === 'overrides') {
    const openharmonyIdentity = {
      version: 1,
      platform: 'openharmony',
      pid: process.pid,
      bootId: process.platform === 'openharmony'
        ? decoded.value.bootId
        : '00000000-0000-4000-8000-000000000000:1:1',
      startTime: process.platform === 'openharmony'
        ? (BigInt(decoded.value.startTime) + 1n).toString()
        : '12345',
    };
    const openharmonyToken = encodeToken(openharmonyIdentity);
    const openharmonyDecoded = api.decode(openharmonyToken);
    assert.equal(openharmonyDecoded.ok, true);
    assert.equal(openharmonyDecoded.value.platform, 'openharmony');
    assert.deepEqual(api.check(openharmonyToken), { ok: true, value: 'different' });
  }

  // Another process importing the installed package by its bare name sees the
  // same identity for this process.
  const childScript = [
    "import { capture, check, decode } from 'unique-pid';",
    'const parent = check(process.env.PORT_PARENT_TOKEN);',
    'const own = capture(process.pid);',
    'const ownDecoded = own.ok ? decode(own.value) : null;',
    'console.log(JSON.stringify({',
    '  parent,',
    '  captureOk: own.ok,',
    '  tokenPrefix: typeof own.value === "string" && own.value.startsWith("upid1."),',
    '  platform: ownDecoded?.ok ? ownDecoded.value.platform : null,',
    '}));',
  ].join('\n');
  const child = run(process.execPath, ['--input-type=module', '-e', childScript], {
    cwd: projectDir,
    capture: true,
    env: { PORT_PARENT_TOKEN: captured.value },
  });
  const childResult = JSON.parse(child.stdout.trim());
  assert.deepEqual(childResult.parent, { ok: true, value: 'same' });
  assert.equal(childResult.captureOk, true);
  assert.equal(childResult.tokenPrefix, true);
  assert.equal(childResult.platform, process.platform);

  return {
    result: {
      capture: true,
      decode: true,
      sameIdentity: true,
      differentPlatform: true,
      invalidArguments: invalidPids.length,
      invalidTokens: invalidTokens.length,
      crossProcess: true,
    },
    assets: [],
  };
}
