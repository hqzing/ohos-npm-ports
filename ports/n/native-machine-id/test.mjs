import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = 'native-machine-id';
const portPackage = '@ohos-npm-ports/native-machine-id';
const addonFile = 'native_machine_id.node';
const systemIdPaths = [
  '/var/lib/dbus/machine-id',
  '/etc/machine-id',
  '/sys/class/dmi/id/product_uuid',
  '/proc/device-tree/serial-number',
  '/sys/firmware/devicetree/base/serial-number',
];

const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function readSystemId() {
  for (const file of systemIdPaths) {
    try {
      const value = readFileSync(file, 'utf8').split(/\r?\n/, 1)[0].trim();
      if (value) return value;
    } catch {
      // Try the next OpenHarmony identity source.
    }
  }
  return undefined;
}

function resolveFromProject(projectDir) {
  return `const { createRequire } = require('node:module');
const req = createRequire(${JSON.stringify(join(projectDir, 'package.json'))});
const api = req(${JSON.stringify(upstream)});
`;
}

export default async function test({
  requirePackage,
  resolvePackage,
  run,
  mode,
  version,
  revision,
  projectDir,
}) {
  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const packageDir = join(projectDir, 'node_modules', ...upstream.split('/'));
  const manifestPath = join(packageDir, 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const api = requirePackage(upstream);
  assert.deepEqual(Object.keys(api).sort(), ['getMachineId', 'getMachineIdSync']);
  assert.equal(typeof api.getMachineId, 'function');
  assert.equal(typeof api.getMachineIdSync, 'function');

  const esm = await import(pathToFileURL(join(packageDir, 'dist', '.esm-wrapper.mjs')).href);
  assert.equal(esm.getMachineId, api.getMachineId);
  assert.equal(esm.getMachineIdSync, api.getMachineIdSync);
  assert.equal(esm.default.getMachineId, api.getMachineId);
  assert.equal(esm.default.getMachineIdSync, api.getMachineIdSync);

  const addonPath = join(packageDir, 'build', 'Release', addonFile);
  assert.ok(existsSync(addonPath), `missing installed native addon: ${addonPath}`);
  const resolvedAddon = resolvePackage(addonPath);
  const addonStat = lstatSync(addonPath);
  assert.ok(addonStat.isFile() && !addonStat.isSymbolicLink(), 'native addon must be a regular file');
  assert.ok(projectRequire.cache[resolvedAddon], 'upstream loader did not load build/Release/native_machine_id.node');
  if (mode === 'overrides') {
    assert.equal(pkg.scripts?.install, 'node scripts/install.js');
    assert.ok(Array.isArray(pkg.files));
    for (const entry of [
      'binding.cc',
      'binding.gyp',
      'dist',
      'LICENSE',
      'build/Release/native_machine_id.node',
      'scripts/install.js',
    ]) {
      assert.ok(pkg.files.includes(entry), `missing published file entry: ${entry}`);
    }
    assert.ok(existsSync(join(packageDir, 'scripts', 'install.js')), 'conditional install script is missing');
    assert.match(readFileSync(join(packageDir, 'README.md'), 'utf8'), /OpenHarmony/);
  }

  const binding = requirePackage(addonPath);
  assert.equal(typeof binding.getMachineIdSync, 'function');
  assert.equal(typeof binding.getMachineIdAsync, 'function');
  assert.match(Function.prototype.toString.call(binding.getMachineIdSync), /\[native code\]/);
  assert.throws(() => binding.getMachineIdAsync(), /Callback function expected/);

  const binPath = join(packageDir, 'dist', 'bin', 'machine-id.js');
  assert.ok(existsSync(binPath), 'missing native-machine-id CLI');

  let fallbackRoot;
  let malformedDir;
  const savedDir = process.env.OHOS_MACHINE_ID_DIR;
  let systemId;
  const openHarmony = process.platform === 'openharmony';

  try {
    if (openHarmony) {
      const header = readFileSync(addonPath).subarray(0, 20);
      assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
      assert.equal(header[4], 2, 'OpenHarmony addon must be 64-bit');
      assert.equal(header[5], 1, 'OpenHarmony addon must be little-endian');
      assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony addon must target AArch64');
      assert.equal(addonStat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
      assert.match(readFileSync(join(packageDir, 'binding.cc'), 'utf8'), /#elif defined\(__OHOS__\)/);
      const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
      assert.ok(
        sharedObjects.includes(resolvedAddon.replaceAll('\\', '/')),
        'native addon was not loaded from the installed package',
      );

      const expectedSystemId = readSystemId();
      if (expectedSystemId !== undefined) {
        systemId = api.getMachineIdSync({ raw: true });
        assert.equal(systemId, expectedSystemId, 'OpenHarmony system identity source was not used');
      }

      fallbackRoot = mkdtempSync(join(projectDir, '.port-tests-machine-id-'));
      process.env.OHOS_MACHINE_ID_DIR = fallbackRoot;
    } else {
      delete process.env.OHOS_MACHINE_ID_DIR;
    }

    const raw = api.getMachineIdSync({ raw: true });
    const hashed = api.getMachineIdSync();
    assert.equal(api.getMachineIdSync(), hashed, 'synchronous hashed ID must be stable');

    if (raw === undefined) {
      assert.equal(hashed, undefined);
      assert.equal(await api.getMachineId({ raw: true }), undefined);
      assert.equal(await api.getMachineId(), undefined);
    } else {
      assert.equal(typeof raw, 'string');
      assert.ok(raw.length > 0, 'raw machine ID must be non-empty');
      assert.equal(hashed, sha256(raw));
      assert.equal(await api.getMachineId({ raw: true }), raw);
      assert.equal(await api.getMachineId(), hashed);

      const callbackRaw = await new Promise((resolve, reject) => {
        binding.getMachineIdAsync((error, value) => {
          if (error) reject(error);
          else resolve(value);
        });
      });
      assert.equal(callbackRaw, raw, 'native async callback returned a different machine ID');
    }

    const cliRaw = run(process.execPath, [binPath, '--raw'], { cwd: projectDir, capture: true });
    const cliHashed = run(process.execPath, [binPath], { cwd: projectDir, capture: true });
    assert.equal(cliRaw.stdout.trim(), raw ?? '');
    assert.equal(cliHashed.stdout.trim(), hashed ?? '');

    let persistentFallback = false;
    if (openHarmony) {
      assert.match(raw, /^[0-9a-f]{32}$/, 'OpenHarmony fallback ID must be 128-bit hexadecimal');
      assert.equal(hashed, sha256(raw));
      const persisted = join(fallbackRoot, '.native-machine-id');
      assert.equal(readFileSync(persisted, 'utf8'), `${raw}\n`);
      assert.equal(statSync(persisted).mode & 0o777, 0o600);
      assert.equal(api.getMachineIdSync({ raw: true }), raw, 'persisted OpenHarmony ID must be reused');

      const childRaw = run(
        process.execPath,
        ['-e', `${resolveFromProject(projectDir)}process.stdout.write(api.getMachineIdSync({ raw: true }) ?? '');`],
        { cwd: projectDir, capture: true, env: { OHOS_MACHINE_ID_DIR: fallbackRoot } },
      );
      assert.equal(childRaw.stdout, raw, 'another process did not reuse the persisted OpenHarmony ID');

      const childAsync = run(
        process.execPath,
        [
          '-e',
          `${resolveFromProject(projectDir)}(async () => {
  const raw = await api.getMachineId({ raw: true });
  const hashed = await api.getMachineId();
  process.stdout.write(JSON.stringify({ raw, hashed }));
})().catch((error) => { console.error(error); process.exit(1); });`,
        ],
        { cwd: projectDir, capture: true, env: { OHOS_MACHINE_ID_DIR: fallbackRoot } },
      );
      assert.deepEqual(JSON.parse(childAsync.stdout), { raw, hashed });

      malformedDir = join(fallbackRoot, 'malformed');
      mkdirSync(malformedDir);
      const malformedFile = join(malformedDir, '.native-machine-id');
      writeFileSync(malformedFile, 'not-a-machine-id\n', { mode: 0o600 });
      const malformed = run(
        process.execPath,
        [
          '-e',
          `${resolveFromProject(projectDir)}process.stdout.write(String(api.getMachineIdSync({ raw: true })));`,
        ],
        { cwd: projectDir, capture: true, env: { OHOS_MACHINE_ID_DIR: malformedDir } },
      );
      assert.equal(malformed.stdout, 'undefined');
      assert.equal(readFileSync(malformedFile, 'utf8'), 'not-a-machine-id\n', 'malformed ID file must not be overwritten');
      persistentFallback = true;
    }

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        nativeBinding: true,
        syncApi: raw !== undefined,
        asyncApi: true,
        hashMatches: raw !== undefined ? hashed === sha256(raw) : hashed === undefined,
        esmExports: true,
        callbackBinding: raw !== undefined,
        cliMatches: true,
        systemIdentitySource: systemId !== undefined,
        openHarmonyPersistentFallback: persistentFallback,
      },
      assets: [],
    };
  } finally {
    if (savedDir === undefined) delete process.env.OHOS_MACHINE_ID_DIR;
    else process.env.OHOS_MACHINE_ID_DIR = savedDir;
    if (fallbackRoot) rmSync(fallbackRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
