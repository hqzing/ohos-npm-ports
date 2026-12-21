import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = "unsafe-pointer";
const portPackage = "@ohos-npm-ports/unsafe-pointer";

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const packageDir = dirname(resolvePackage(upstream));
  const manifestPath = join(packageDir, 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const api = requirePackage(upstream);
  const esm = await import(pathToFileURL(join(packageDir, 'index.mjs')).href);
  const names = ['unsafePointerOf', 'unsafeBigIntPointerOf', 'unsafeArrayBufferAt', 'unsafeCountNonNullBytes'];
  for (const name of names) {
    assert.equal(typeof api[name], 'function', `${name} must be exported from CommonJS`);
    assert.equal(typeof esm[name], 'function', `${name} must be exported from ESM`);
    assert.equal(esm[name], api[name], `${name} ESM export must reuse the CommonJS binding`);
    assert.match(
      Function.prototype.toString.call(api[name]),
      /\[native code\]/,
      `${name} must come from the native addon`,
    );
  }

  if (mode === 'overrides') {
    const prebuild = join(packageDir, 'prebuilds', 'openharmony-arm64', 'unsafe-pointer.node');
    assert.ok(existsSync(prebuild), 'missing OpenHarmony arm64 prebuild');
    if (process.platform === 'openharmony') {
      assert.equal(
        api,
        requirePackage(prebuild),
        'loader must select prebuilds/openharmony-arm64/unsafe-pointer.node',
      );
    }
  }

  const view = new Uint8Array([1, 2, 3, 4, 0, 6]);
  const pointer = api.unsafePointerOf(view);
  const bigPointer = api.unsafeBigIntPointerOf(view);
  assert.equal(typeof pointer, 'number');
  assert.ok(Number.isSafeInteger(pointer) && pointer > 0);
  assert.equal(typeof bigPointer, 'bigint');
  assert.equal(bigPointer, BigInt(pointer));

  const alias = new Uint8Array(api.unsafeArrayBufferAt(pointer, 1, 3));
  assert.deepEqual([...alias], [2, 3, 4]);
  alias[0] = 99;
  assert.equal(view[1], 99, 'ArrayBuffer alias must reference the original memory');
  const zeroOffset = new Uint8Array(api.unsafeArrayBufferAt(bigPointer, undefined, 2));
  assert.deepEqual([...zeroOffset], [1, 99], 'undefined offset must default to zero');

  const buffer = Buffer.from([10, 20, 30, 40, 0]);
  const bufferPointer = api.unsafePointerOf(buffer);
  assert.deepEqual([...new Uint8Array(api.unsafeArrayBufferAt(bufferPointer, 1, 2))], [20, 30]);

  const backing = new ArrayBuffer(8);
  new Uint8Array(backing).set([5, 6, 7, 8, 9, 10, 11, 12]);
  const dataviewPointer = api.unsafePointerOf(new DataView(backing, 2, 4));
  assert.deepEqual([...new Uint8Array(api.unsafeArrayBufferAt(dataviewPointer, 0, 4))], [7, 8, 9, 10]);
  const subarrayPointer = api.unsafePointerOf(new Uint8Array(backing, 3, 3));
  assert.deepEqual([...new Uint8Array(api.unsafeArrayBufferAt(subarrayPointer, 0, 3))], [8, 9, 10]);
  const rawPointer = api.unsafePointerOf(backing);
  assert.deepEqual([...new Uint8Array(api.unsafeArrayBufferAt(rawPointer, 4, 2))], [9, 10]);

  const text = 'Hello, OpenHarmony';
  const cstring = new TextEncoder().encode(`${text}\0trailing`);
  const cstringPointer = api.unsafePointerOf(cstring);
  const cstringLength = api.unsafeCountNonNullBytes(cstringPointer, -1);
  assert.equal(cstringLength, text.length);
  assert.equal(
    new TextDecoder().decode(new Uint8Array(api.unsafeArrayBufferAt(cstringPointer, 0, cstringLength))),
    text,
  );
  assert.equal(api.unsafeCountNonNullBytes(api.unsafeBigIntPointerOf(cstring), 64), text.length);
  assert.equal(api.unsafeCountNonNullBytes(cstringPointer, text.length), -1);
  assert.equal(api.unsafeCountNonNullBytes(cstringPointer, text.length + 1), text.length);
  assert.equal(api.unsafeCountNonNullBytes(cstringPointer, 0), -1);

  assert.throws(() => api.unsafePointerOf(), { code: 'ERR_MISSING_ARGS' });
  assert.throws(() => api.unsafePointerOf(123), { code: 'ERR_INVALID_ARG_TYPE' });
  assert.throws(() => api.unsafeArrayBufferAt(pointer, -1, 1), { code: 'ERR_OUT_OF_RANGE' });
  assert.throws(() => api.unsafeArrayBufferAt(-1, 0, 1), { code: 'ERR_OUT_OF_RANGE' });
  assert.throws(() => api.unsafeCountNonNullBytes(pointer, -2), { code: 'ERR_OUT_OF_RANGE' });
  assert.throws(() => api.unsafeCountNonNullBytes('not-a-pointer', 1), { code: 'ERR_INVALID_ARG_TYPE' });

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      native: true,
      exports: names,
      pointerAliasing: true,
      countNonNullBytes: true,
    },
    assets: [],
  };
}
