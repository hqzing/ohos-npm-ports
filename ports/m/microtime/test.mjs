import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const upstream = 'microtime';
const portPackage = '@ohos-npm-ports/microtime';

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const microtime = requirePackage(upstream);
  for (const name of ['now', 'nowDouble', 'nowStruct']) {
    assert.equal(typeof microtime[name], 'function', `missing ${name}`);
    assert.match(
      Function.prototype.toString.call(microtime[name]),
      /\[native code\]/,
      `${name} must come from the native addon`,
    );
  }

  const beforeMs = Date.now();
  const now = microtime.now();
  const nowDouble = microtime.nowDouble();
  const nowStruct = microtime.nowStruct();
  const afterMs = Date.now();

  // now() returns integer microseconds since the Unix epoch.
  assert.ok(Number.isInteger(now), 'now() must return an integer');
  assert.ok(now > 0, 'now() must be positive');
  assert.ok(now >= (beforeMs - 2000) * 1000, 'now() is unexpectedly older than Date.now()');
  assert.ok(now <= (afterMs + 2000) * 1000, 'now() is unexpectedly newer than Date.now()');

  // nowDouble() returns seconds with microsecond accuracy.
  assert.equal(typeof nowDouble, 'number');
  assert.ok(Number.isFinite(nowDouble) && nowDouble > 0);
  assert.ok(Math.abs(nowDouble - now / 1e6) < 2, 'nowDouble() and now() disagree');

  // nowStruct() returns [seconds, microseconds] like gettimeofday(2).
  assert.ok(Array.isArray(nowStruct), 'nowStruct() must return an array');
  assert.equal(nowStruct.length, 2, 'nowStruct() must return two values');
  assert.ok(Number.isInteger(nowStruct[0]), 'seconds must be an integer');
  assert.ok(Number.isInteger(nowStruct[1]), 'microseconds must be an integer');
  assert.ok(nowStruct[0] >= Math.floor(beforeMs / 1000) - 2);
  assert.ok(nowStruct[0] <= Math.floor(afterMs / 1000) + 2);
  assert.ok(nowStruct[1] >= 0 && nowStruct[1] < 1000000, 'microseconds out of range');
  const structMicros = nowStruct[0] * 1e6 + nowStruct[1];
  assert.ok(Math.abs(structMicros - now) < 2e6, 'nowStruct() and now() disagree');

  // Repeated calls must advance the clock and remain valid integers.
  let previous = microtime.now();
  let advanced = false;
  for (let index = 0; index < 100000 && !advanced; index += 1) {
    const current = microtime.now();
    assert.ok(Number.isInteger(current) && current > 0);
    if (current > previous) advanced = true;
    previous = current;
  }
  assert.equal(advanced, true, 'now() did not advance over repeated calls');

  const packageDir = dirname(manifestPath);
  if (mode === 'overrides') {
    const prebuild = join(packageDir, 'prebuilds', 'openharmony-arm64', 'microtime.node');
    assert.ok(existsSync(prebuild), 'OpenHarmony arm64 prebuild is missing from the port package');
    const stat = lstatSync(prebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony prebuild is empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
    const header = readFileSync(prebuild).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony prebuild must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony prebuild must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony prebuild must target AArch64');
    assert.ok(existsSync(join(packageDir, 'test.js')), 'upstream smoke test must remain published');

    if (process.platform === 'openharmony') {
      const packageRequire = createRequire(manifestPath);
      const resolved = packageRequire('node-gyp-build').resolve(packageDir);
      assert.equal(resolve(resolved), prebuild, 'loader must select the OpenHarmony prebuild');
      assert.equal(microtime, requirePackage(prebuild), 'entry point did not load the OpenHarmony prebuild');
      const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
      assert.ok(
        loaded.includes(prebuild.replaceAll('\\', '/')),
        `OpenHarmony prebuild was not loaded: ${loaded.join(', ')}`,
      );
    }
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      native: true,
      microsecondInteger: true,
      microsecondDouble: true,
      timevalStruct: true,
      clockAdvances: true,
    },
    assets: [],
  };
}
