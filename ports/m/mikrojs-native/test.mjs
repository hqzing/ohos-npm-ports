// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream declares os darwin/linux and ships native prebuilds only for darwin-arm64, linux-arm64, and linux-x64; Windows has no upstream or port binding, so functional verification covers those desktop platforms and OpenHarmony.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const upstream = '@mikrojs/native';
const portPackage = '@ohos-npm-ports/mikrojs-native';

export default async function test({ importPackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  for (const platform of ['darwin', 'linux']) {
    assert.ok(pkg.os.includes(platform), `package os must preserve ${platform}`);
  }
  for (const prebuild of [
    'prebuilds/darwin-arm64/mikrojs.napi.node',
    'prebuilds/linux-arm64/mikrojs.napi.node',
    'prebuilds/linux-x64/mikrojs.napi.node',
  ]) {
    assert.ok(existsSync(join(packageDir, prebuild)), `upstream prebuild was not preserved: ${prebuild}`);
  }

  const packageRequire = createRequire(manifestPath);
  const expectedPrebuild = join(
    packageDir,
    'prebuilds',
    `${process.platform}-${process.arch}`,
    'mikrojs.napi.node',
  );
  const resolvedPrebuild = packageRequire('node-gyp-build').resolve(packageDir);
  assert.equal(resolve(resolvedPrebuild), resolve(expectedPrebuild));
  const addonStat = lstatSync(expectedPrebuild);
  assert.ok(addonStat.isFile() && !addonStat.isSymbolicLink(), 'selected prebuild must be a regular file');
  assert.ok(addonStat.size > 0, 'selected prebuild is empty');
  assert.equal(addonStat.mode & 0o111, 0, 'selected prebuild must not be executable');

  if (mode === 'overrides') {
    assert.ok(pkg.os.includes('openharmony'), 'port package must install on OpenHarmony');
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds'), 'prebuilds must be published');
    assert.ok(!pkg.files.includes('addon'), 'addon build sources must not be published');
    assert.equal(pkg.dependencies?.['cmake-js'], undefined, 'cmake-js build dependency must be removed');
    assert.equal(pkg.dependencies?.['node-addon-api'], undefined, 'node-addon-api build dependency must be removed');
    assert.ok(pkg.dependencies?.['node-gyp-build'], 'node-gyp-build runtime dependency is missing');
    assert.ok(pkg.dependencies?.['@mikrojs/quickjs'], '@mikrojs/quickjs dependency must be preserved');
    assert.equal(existsSync(join(packageDir, 'addon')), false, 'installed package must not contain addon build sources');
    assert.equal(existsSync(join(packageDir, 'build')), false, 'installed package must not contain a local build directory');
    assert.equal(existsSync(join(packageDir, 'node_modules')), false, 'installed package must not contain node_modules');

    const ohosPrebuild = join(packageDir, 'prebuilds', 'openharmony-arm64', 'mikrojs.napi.node');
    const ohosStat = lstatSync(ohosPrebuild);
    assert.ok(ohosStat.isFile() && !ohosStat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.ok(ohosStat.size > 0, 'OpenHarmony prebuild is empty');
    assert.equal(ohosStat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
    const binary = readFileSync(ohosPrebuild);
    const header = binary.subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony prebuild must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony prebuild must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony prebuild must target AArch64');
    assert.ok(binary.includes(Buffer.from('.note.ohos.ident')), 'OpenHarmony prebuild must be linked for OpenHarmony');
  }

  const native = packageRequire(resolvedPrebuild);
  assert.equal(typeof native.MikroRuntime, 'function');
  assert.match(Function.prototype.toString.call(native.MikroRuntime), /\[native code\]/);
  assert.equal(typeof native.compileBytecode, 'function');
  assert.equal(typeof native.jsonToBjson, 'function');
  assert.equal(typeof native.parseOffer, 'function');

  const sharedObjects = (process.report?.getReport?.().sharedObjects ?? [])
    .map((file) => file.replaceAll('\\', '/').toLowerCase());
  if (sharedObjects.length > 0) {
    const expectedSuffix = `/prebuilds/${process.platform}-${process.arch}/mikrojs.napi.node`;
    assert.ok(
      sharedObjects.some((file) => file.endsWith(expectedSuffix)),
      `native addon was not loaded from ${expectedSuffix}: ${sharedObjects.join(', ')}`,
    );
  }

  const mod = await importPackage(upstream);
  assert.equal(typeof mod.MikroRuntime, 'function');
  assert.equal(typeof mod.compileBytecode, 'function');
  assert.equal(typeof mod.compileBytecodeToHeader, 'function');
  assert.equal(typeof mod.jsonToBjson, 'function');
  assert.equal(typeof mod.parseOffer, 'function');

  const runtimeDir = mkdtempSync(join(tmpdir(), 'mikrojs-native-port-'));
  const runtime = new mod.MikroRuntime({ fsBasePath: runtimeDir });
  try {
    assert.equal(runtime.evalScript('1 + 2'), '3');
    assert.equal(runtime.evalForRepl('1 + 1'), '2');
    assert.equal(runtime.nextWakeUs(), -1);

    runtime.evalModuleContent('/runtime.js', `
      import * as fs from 'mikro/fs';
      import * as sys from 'mikro/sys';
      import {object, number, string, parse} from 'mikro/schema';
      import {of} from 'mikro/observable';
      import {map} from 'mikro/observable/operators';
      const mkdir = fs.mkdir('/data', {recursive: true});
      if (!mkdir.ok) throw new Error('mkdir failed');
      const write = fs.writeFile('/data/hello.txt', 'hello harmony');
      if (!write.ok) throw new Error('write failed');
      const read = fs.readFile('/data/hello.txt', 'utf-8');
      const stat = fs.stat('/data/hello.txt');
      const dir = fs.readDir('/data');
      const values = [];
      of(1, 2, 3).pipe(map((n) => n * 2)).subscribe({next: (v) => values.push(v)});
      globalThis.__probe = {
        file: read.ok ? read.value : 'error',
        exists: fs.exists('/data/hello.txt'),
        size: stat.ok ? stat.value.size : -1,
        entries: dir.ok ? dir.value.map((entry) => entry.name).join(',') : 'error',
        sysVersion: sys.version,
        schema: parse(object({name: string({minLength: 1}), count: number({min: 1})}), {name: 'ok', count: 2}).ok,
        schemaRejected: !parse(object({name: string({minLength: 1})}), {name: ''}).ok,
        observable: values.join(','),
      };
    `);
    assert.equal(runtime.loopOnce(), 0);
    assert.equal(runtime.evalScript('globalThis.__probe.file'), 'hello harmony');
    assert.equal(runtime.evalScript('globalThis.__probe.exists'), 'true');
    assert.equal(runtime.evalScript('globalThis.__probe.size'), '13');
    assert.equal(runtime.evalScript('globalThis.__probe.entries'), 'hello.txt');
    assert.equal(runtime.evalScript('globalThis.__probe.sysVersion'), version);
    assert.equal(runtime.evalScript('globalThis.__probe.schema'), 'true');
    assert.equal(runtime.evalScript('globalThis.__probe.schemaRejected'), 'true');
    assert.equal(runtime.evalScript('globalThis.__probe.observable'), '2,4,6');

    writeFileSync(join(runtimeDir, 'typed.ts'), "globalThis.__typed = 'TYPED';\n");
    runtime.setPreprocessor((filename, source) =>
      filename.endsWith('.ts') ? source.replace("'TYPED'", "'PROCESSED'") : undefined);
    runtime.evalModule('/typed.ts');
    assert.equal(runtime.evalScript('globalThis.__typed'), 'PROCESSED');

    const bytecode = mod.compileBytecode(
      "import {ok} from 'mikro/result'; globalThis.__bytecode = ok(21).map((n) => n * 2).value;",
      '/bytecode.js',
      ['mikro/result'],
    );
    assert.ok(Buffer.isBuffer(bytecode) && bytecode.length > 0);
    writeFileSync(join(runtimeDir, 'bytecode.bjs'), bytecode);
    runtime.evalModule('/bytecode.bjs');
    assert.equal(runtime.evalScript('globalThis.__bytecode'), '42');
    assert.match(
      mod.compileBytecodeToHeader('export const value = 1;', '/header.js', 'port_header'),
      /port_header/,
    );

    const bjson = mod.jsonToBjson('{"value":42}');
    assert.ok(Buffer.isBuffer(bjson) && bjson.length > 0);
    const offer = {url: 'https://example.com/fw.tgz', checksum: 'a'.repeat(64), size: 1234};
    assert.deepEqual(mod.parseOffer(offer), offer);
    assert.equal(mod.parseOffer(null), undefined);
    assert.equal(mod.parseOffer({...offer, url: 'http://example.com/fw.tgz'}), undefined);
    assert.deepEqual(mod.parseOffer({...offer, url: 'http://example.com/fw.tgz'}, {allowInsecure: true}), {
      ...offer,
      url: 'http://example.com/fw.tgz',
    });

    runtime.evalModuleContent('native:bridge_probe', `
      import {onMessage, send} from 'native:mikro/host';
      globalThis.__received = [];
      onMessage((type, data) => { globalThis.__received.push(type + ':' + data); send('pong', 'ok'); });
    `);
    runtime.postMessage('ping', '42');
    assert.equal(runtime.nextWakeUs(), 0);
    assert.equal(runtime.loopOnce(), 0);
    assert.equal(runtime.evalScript('globalThis.__received.join(",")'), 'ping:42');
    assert.deepEqual(runtime.drainMessages(), [{type: 'pong', data: 'ok'}]);
    assert.equal(runtime.nextWakeUs(), -1);
    assert.equal(typeof runtime.memoryUsage(), 'object');
    runtime.gc();
  } finally {
    runtime.dispose();
    rmSync(runtimeDir, {recursive: true, force: true});
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      prebuild: `${process.platform}-${process.arch}/mikrojs.napi.node`,
      runtime: {
        eval: true,
        modules: true,
        fs: true,
        schema: true,
        observable: true,
        preprocessor: true,
        bytecode: true,
        hostBridge: true,
        offerParser: true,
      },
    },
    assets: [],
  };
}
