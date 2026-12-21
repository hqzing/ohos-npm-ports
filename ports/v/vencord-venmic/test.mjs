// @test-platforms: openharmony
// @test-platform-reason: Upstream builds only a Linux PipeWire/PulseAudio addon; this port replaces it with a source-built OpenHarmony arm64 OHAudio-backed addon, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';

const upstream = '@vencord/venmic';
const portPackage = '@ohos-npm-ports/vencord-venmic';
const addonRelativePath = 'prebuilds/venmic-addon-openharmony-arm64/node-napi-v7.node';

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} is not ELF`);
  assert.equal(header[4], 2, `${file} must be 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

function assertNodeProperties(node) {
  assert.equal(typeof node, 'object');
  assert.ok(node !== null && !Array.isArray(node), 'audio node must be a plain object');
  for (const [key, value] of Object.entries(node)) {
    assert.equal(typeof key, 'string');
    assert.equal(typeof value, 'string', `node property ${key} must be a string`);
  }
  for (const key of [
    'application.name',
    'device.api',
    'device.bus',
    'device.id',
    'device.name',
    'device.description',
    'media.class',
    'node.id',
    'node.name',
    'node.description',
    'object.id',
    'object.serial',
    'ohos.device.preferred',
    'ohos.device.role',
    'ohos.device.type',
  ]) {
    assert.ok(Object.hasOwn(node, key), `audio node is missing ${key}`);
  }
  assert.equal(node['device.api'], 'ohaudio');
  assert.equal(node['device.bus'], 'openharmony');
  assert.match(node['device.id'], /^ohos:\d+$/);
  assert.match(node['node.id'], /^\d+$/);
  assert.ok(node['node.name'].length > 0);
  assert.ok(node['application.name'].length > 0);
  assert.ok(['input', 'output', 'unknown'].includes(node['ohos.device.role']));
  assert.ok(['true', 'false'].includes(node['ohos.device.preferred']));
  assert.ok(['Audio/Source', 'Audio/Sink'].includes(node['media.class']));
  if (node['device.sample.rates']) {
    for (const rate of node['device.sample.rates'].split(',')) {
      assert.match(rate, /^\d+$/);
    }
  }
  if (node['device.sample.channels']) {
    for (const channels of node['device.sample.channels'].split(',')) {
      assert.match(channels, /^\d+$/);
    }
  }
}

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const overridden = mode === 'overrides';

  assert.equal(pkg.name, overridden ? portPackage : upstream);
  assert.equal(pkg.version, overridden ? `${version}-${revision}` : version);
  assert.equal(pkg.main, './lib/index.js');
  assert.equal(pkg.types, './lib/module.d.ts');

  const packageRequire = createRequire(manifestPath);
  let loaderResolved = '';
  if (overridden) {
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.scripts, undefined, 'install and development scripts must be removed');
    assert.equal(pkg.publishConfig, undefined, 'upstream publishConfig must be removed');
    assert.equal(pkg.dependencies?.['cmake-js'], undefined, 'cmake-js build dependency must be removed');
    assert.equal(pkg.dependencies?.['node-addon-api'], undefined, 'node-addon-api build dependency must be removed');
    assert.ok(pkg.dependencies?.['pkg-prebuilds'], 'pkg-prebuilds runtime dependency is missing');
    assert.deepEqual(pkg.devDependencies ?? {}, {}, 'development dependencies must be removed');
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const file of ['lib/index.js', 'lib/options.js', 'lib/module.d.ts', addonRelativePath]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    assert.ok(!pkg.files.some((file) => file.includes('venmic-addon-linux-')), 'desktop prebuilds must not be published');
    assert.ok(!existsSync(join(packageDir, 'build')), 'port package must not contain a build directory');

    const prebuildsDir = join(packageDir, 'prebuilds');
    assert.deepEqual(readdirSync(prebuildsDir), ['venmic-addon-openharmony-arm64']);
    const addonPath = join(packageDir, addonRelativePath);
    assert.ok(existsSync(addonPath), 'OpenHarmony addon is missing from the installed package');
    assertAarch64Elf(addonPath);
    const binary = readFileSync(addonPath);
    for (const marker of [
      'napi_register_module_v1',
      'libohaudio.so',
      'OH_GetAudioManager',
      'OH_AudioManager_GetAudioRoutingManager',
      'OH_AudioRoutingManager_GetDevices',
      'OH_AudioRoutingManager_ReleaseDevices',
      'OH_AudioDeviceDescriptor_GetDeviceDisplayName',
      'OH_AudioDeviceDescriptor_GetDeviceSampleRates',
    ]) {
      assert.ok(binary.includes(Buffer.from(marker)), `OpenHarmony addon is missing ${marker}`);
    }
    for (const forbidden of [
      'libpipewire',
      'libpulse',
      'pw_context_new',
      'pa_context_new',
      'libc++_shared.so',
    ]) {
      assert.ok(!binary.includes(Buffer.from(forbidden)), `OpenHarmony addon must not reference ${forbidden}`);
    }

    const options = packageRequire('./lib/options.js');
    assert.equal(options.name, 'venmic-addon');
    assert.deepEqual(options.napi_versions, [7]);
    const loadBinding = packageRequire('pkg-prebuilds');
    const resolved = loadBinding.resolve(packageDir, options);
    loaderResolved = relative(packageDir, resolved).split(sep).join('/');
    assert.equal(loaderResolved, addonRelativePath, 'pkg-prebuilds must resolve the packaged OpenHarmony addon');
  }

  const binding = requirePackage(upstream);
  assert.equal(typeof binding.PatchBay, 'function');
  assert.equal(typeof binding.PatchBay.hasPipeWire, 'function');
  assert.equal(binding.PatchBay.hasPipeWire(), false, 'OpenHarmony does not run PipeWire');
  assert.throws(
    () => binding.PatchBay(),
    /cannot be invoked without 'new'/,
    'PatchBay must be constructed with new',
  );

  if (overridden) {
    const addonPath = join(packageDir, addonRelativePath);
    const native = packageRequire(addonPath);
    assert.equal(native.PatchBay, binding.PatchBay, 'main entry must load the packaged OpenHarmony addon');
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith(`/${addonRelativePath}`)),
      `native addon was not loaded from ${addonRelativePath}`,
    );
  }

  const bay = new binding.PatchBay();
  for (const method of ['list', 'link', 'unlink', 'unmute']) {
    assert.equal(typeof bay[method], 'function', `PatchBay.${method} must be a function`);
  }

  const all = bay.list();
  assert.ok(Array.isArray(all), 'list() must return an array');
  assert.deepEqual(bay.list([]), all, 'list([]) must behave like list()');
  assert.deepEqual(bay.list(undefined), all, 'list(undefined) must behave like list()');
  const filtered = bay.list(['node.name', 'application.name']);
  assert.equal(filtered.length, all.length, 'every mapped device has node.name and application.name');
  assert.deepEqual(bay.list(['venmic.nonexistent.property']), [], 'missing property filters out all nodes');
  for (const node of all) {
    assertNodeProperties(node);
    assert.ok(node['node.name'].length > 0);
    assert.ok(node['application.name'].length > 0);
  }
  for (const node of filtered) {
    assertNodeProperties(node);
  }

  assert.throws(() => bay.list('node.name'), /expected list of strings/);
  assert.throws(() => bay.list([42]), /expected list of strings/);
  assert.throws(() => bay.list([null]), /expected list of strings/);
  assert.throws(() => bay.list([undefined]), /expected list of strings/);

  for (const invalid of [undefined, null, 1, 'link', true]) {
    assert.throws(() => bay.link(invalid), /expected link object/);
  }
  assert.throws(() => bay.link(), /expected link object/);
  assert.throws(() => bay.link({}), /expected at least one of keys 'include' or 'exclude'/);
  assert.throws(() => bay.link([]), /expected at least one of keys 'include' or 'exclude'/);
  assert.throws(() => bay.link({ include: 'node.name' }), /arrays of key-value pairs/);
  assert.throws(() => bay.link({ exclude: {} }), /arrays of key-value pairs/);
  assert.throws(() => bay.link({ include: [42] }), /arrays of key-value pairs/);
  assert.throws(() => bay.link({ include: [{ 'node.name': 42 }] }), /arrays of key-value pairs/);

  assert.equal(bay.link({ include: [] }), true);
  assert.equal(bay.link({ exclude: [] }), true);
  assert.equal(
    bay.link({
      include: [{ 'node.name': 'vencord-test', 'application.name': 'OpenHarmony Audio' }],
      exclude: [{ 'node.name': 'ignored' }],
      workaround: [{ 'node.name': 'redirected' }],
      mute: true,
      ignore_devices: false,
      only_speakers: false,
      only_default_speakers: false,
    }),
    true,
  );
  assert.equal(
    bay.link({
      include: [],
      mute: 'ignored',
      ignore_devices: 1,
      only_speakers: null,
      only_default_speakers: 'no',
      workaround: 'ignored',
    }),
    true,
  );
  assert.equal(bay.unlink(), undefined);
  assert.equal(bay.unmute(), undefined);
  assert.equal(bay.unmute(), undefined);

  const second = new binding.PatchBay();
  assert.equal(binding.PatchBay.hasPipeWire(), false);
  assert.equal(second.link({ exclude: [{ 'node.name': 'excluded' }] }), true);
  assert.equal(bay.unlink(), undefined, 'PatchBay instances share the backend session state');
  assert.ok(Array.isArray(second.list(['node.name'])));

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      addonLoaded: true,
      loaderResolved: loaderResolved || addonRelativePath,
      hasPipeWire: false,
      deviceCount: all.length,
      apiValidation: true,
      sessionState: true,
      ohaudioBackend: 'dynamic-libohaudio',
    },
    assets: [],
  };
}
