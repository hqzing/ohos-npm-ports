import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@sapphire/type';
const portPackage = '@ohos-npm-ports/sapphire-type';
const openHarmonyBinding = 'prebuild/openharmony-arm64/type.node';

function locatePackage(specifier, resolver) {
  for (const base of resolver.resolve.paths(specifier) ?? []) {
    const directory = join(base, ...specifier.split('/'));
    if (existsSync(join(directory, 'package.json'))) return directory;
  }
  throw new Error(`Cannot locate installed package: ${specifier}`);
}

export default async function test({ projectDir, mode, version, revision }) {
  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const packageRoot = locatePackage(upstream, projectRequire);
  const manifestPath = join(packageRoot, 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/index.mjs');
  assert.equal(pkg.exports.import, './dist/index.mjs');

  if (mode === 'overrides') {
    assert.equal(pkg.binary.module_name, 'type');
    assert.equal(pkg.binary.module_path, './prebuild/{platform}-{arch}/');
    assert.equal(pkg.binary.remote_path, `v${version}`);
    assert.equal(pkg.binary.package_name, `{module_name}-v${version}-{node_abi}-{platform}-{arch}-{libc}-{libc_version}.tar.gz`);
    assert.equal(pkg.scripts?.install, 'node-pre-gyp install --fallback-to-build');
    for (const dependency of ['@discordjs/node-pre-gyp', 'nan', 'tslib']) {
      assert.ok(pkg.dependencies?.[dependency], `missing runtime dependency: ${dependency}`);
    }
    assert.equal(pkg.packageManager, undefined, 'packageManager must not remain in the port manifest');
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(openHarmonyBinding), 'published files must include the OpenHarmony prebuild');
    const bindingPath = join(packageRoot, ...openHarmonyBinding.split('/'));
    assert.ok(existsSync(bindingPath), `missing installed OpenHarmony binding: ${bindingPath}`);
    const bindingStat = lstatSync(bindingPath);
    assert.ok(bindingStat.isFile() && !bindingStat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(bindingStat.size > 0, 'OpenHarmony binding is empty');
    assert.equal(bindingStat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = readFileSync(bindingPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'OpenHarmony binding must be an ELF file');
    assert.equal(header[4], 2, 'OpenHarmony binding must be 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian ELF');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
    if (process.platform === 'openharmony') {
      assert.equal(existsSync(join(packageRoot, 'build')), false, 'installation must not compile a local addon on OpenHarmony');
    }
  }

  const entry = pkg.exports?.import ?? pkg.main;
  const api = await import(pathToFileURL(join(packageRoot, entry)).href);
  const { Type, getPromiseDetails, getProxyDetails } = api;
  assert.equal(api.default, Type);
  assert.equal(typeof Type, 'function');
  assert.equal(typeof getPromiseDetails, 'function');
  assert.equal(typeof getProxyDetails, 'function');
  assert.match(Function.prototype.toString.call(getPromiseDetails), /\[native code\]/);
  assert.match(Function.prototype.toString.call(getProxyDetails), /\[native code\]/);

  const loadedBindings = Object.keys(projectRequire.cache)
    .filter((file) => file.endsWith('.node'))
    .map((file) => realpathSync(file).replaceAll('\\', '/'));
  if (mode === 'overrides') {
    const platformDirectory = process.platform === 'openharmony'
      ? 'openharmony-arm64'
      : `${process.platform}-${process.arch}`;
    const expectedBinding = realpathSync(join(packageRoot, 'prebuild', platformDirectory, 'type.node')).replaceAll('\\', '/');
    assert.ok(
      loadedBindings.includes(expectedBinding),
      `loader did not select the expected native binding ${expectedBinding}: ${loadedBindings.join(', ')}`,
    );
  } else {
    assert.ok(
      loadedBindings.some((file) => file.endsWith('/type.node')),
      `upstream native binding was not loaded: ${loadedBindings.join(', ')}`,
    );
  }

  const primitives = [
    [2, 'number'],
    ['this is a string', 'string'],
    [true, 'boolean'],
    [false, 'boolean'],
    [Symbol('s'), 'symbol'],
    [undefined, 'void'],
    [null, 'null'],
  ];
  for (const [value, expected] of primitives) {
    assert.equal(new Type(value).toString(), expected);
  }

  assert.equal(new Type([]).toString(), 'Array');
  assert.equal(new Type([1, 2, 3]).toString(), 'Array<number>');
  assert.equal(new Type([true, 'Test', 7]).toString(), 'Array<boolean | number | string>');
  const circularArray = [[]];
  circularArray[0].push(circularArray);
  assert.equal(new Type(circularArray).toString(), 'Array<Array<[Circular:Array]>>');

  assert.equal(new Type(new Map()).toString(), 'Map');
  assert.equal(new Type(new Map([['one', 1], ['two', 2]])).toString(), 'Map<string, number>');
  assert.equal(
    new Type(new Map([['text', 'abc'], ['digit', 1], ['object', {}]])).toString(),
    'Map<string, Record | number | string>',
  );

  assert.equal(new Type(new Set()).toString(), 'Set');
  assert.equal(new Type(new Set([1, 2, 3])).toString(), 'Set<number>');
  assert.equal(new Type(new Set(['abc', 1])).toString(), 'Set<number | string>');

  assert.equal(new Type({}).toString(), 'Record');
  assert.equal(new Type(Object.create(null)).toString(), 'Record');
  assert.equal(new Type(new (class Foo {})()).toString(), 'Foo');
  assert.equal(new Type({ foo: 'bar', baz: 2, hello: true }).toString(), 'Record<string, boolean | number | string>');
  assert.equal(
    new Type({ foo: 'bar', hello: { baz: 'world' } }).toString(),
    'Record<string, Record<string, string> | string>',
  );

  assert.equal(new Type(() => {}).toString(), 'Function(0-arity)');
  assert.equal(new Type((a, b) => a + b).toString(), 'Function(2-arity)');
  assert.equal(new Type(async (value) => value).toString(), 'AsyncFunction(1-arity)');

  assert.equal(new Type(Promise.resolve(null)).toString(), 'Promise<null>');
  assert.equal(new Type(Promise.resolve(true)).toString(), 'Promise<boolean>');
  assert.equal(new Type(new Promise(() => {})).toString(), 'Promise');

  assert.equal(new Type(new Proxy({}, {})).toString(), 'Proxy<Record>');
  assert.equal(new Type(new Proxy(() => {}, {})).toString(), 'Proxy<Function(0-arity)>');

  assert.deepEqual(getPromiseDetails(Promise.resolve(true)), [1, true]);
  assert.deepEqual(getPromiseDetails(Promise.resolve('promise')), [1, 'promise']);
  assert.deepEqual(getPromiseDetails(new Promise(() => {})), [0]);
  const rejectionError = new Error('kaboom');
  const rejected = Promise.reject(rejectionError);
  rejected.catch(() => {});
  const [state, reason] = getPromiseDetails(rejected);
  assert.equal(state, 2);
  assert.equal(reason, rejectionError);
  assert.equal(getPromiseDetails(42), undefined);
  assert.equal(getPromiseDetails({}), undefined);

  const target = { message1: 'hello', message2: 'everyone' };
  const handler = { get: () => 'world' };
  const proxy = new Proxy(target, handler);
  const details = getProxyDetails(proxy);
  assert.equal(details.length, 2);
  assert.equal(details[0], target);
  assert.equal(details[1], handler);
  assert.deepEqual(getProxyDetails(proxy, true), [target, handler]);
  assert.equal(getProxyDetails(proxy, false), target);
  assert.equal(getProxyDetails({}), undefined);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      primitives: primitives.length,
      arrays: true,
      maps: true,
      sets: true,
      objects: true,
      functions: true,
      promises: true,
      proxies: true,
      internals: true,
      circular: true,
      nativeBinding: true,
    },
    assets: [],
  };
}
