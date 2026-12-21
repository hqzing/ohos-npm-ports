import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@clerk/electron-passkeys';
const portPackage = '@ohos-npm-ports/clerk-electron-passkeys';
const slotPackage = '@ohos-npm-ports/clerk-electron-passkeys-openharmony-arm64';
const nativeBinary = 'electron-passkeys.openharmony-arm64.node';
const creationOptions = JSON.stringify({
  rp: { id: 'example.com' },
  user: { id: 'dXNlcg' },
  challenge: 'Y2hhbGxlbmdl',
});
const requestOptions = JSON.stringify({
  challenge: 'Y2hhbGxlbmdl',
  rpId: 'example.com',
});

function parseEnvelope(text) {
  assert.equal(typeof text, 'string');
  const envelope = JSON.parse(text);
  assert.equal(typeof envelope, 'object');
  return envelope;
}

function assertElfAarch64(file) {
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon must be ELF');
  assert.equal(header[4], 2, 'addon must be 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');
  assert.ok(pkg.files.includes('index.js'));
  assert.ok(pkg.files.includes('index.d.ts'));

  if (mode === 'overrides') {
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(optional[slotPackage], expectedVersion);
    for (const [name, range] of Object.entries(optional)) {
      if (name.startsWith('@clerk/electron-passkeys-') && range !== version) {
        throw new Error(`${name}@${range} must track upstream version ${version}`);
      }
    }
    const loaderSource = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loaderSource.includes(`'openharmony-arm64': '${slotPackage}'`));
  }

  const loader = requirePackage(upstream);
  for (const name of ['isAvailable', 'capabilities', 'createCredential', 'getCredential']) {
    assert.equal(typeof loader[name], 'function', `missing loader export ${name}`);
  }
  const available = loader.isAvailable();
  assert.equal(typeof available, 'boolean');
  const capabilities = loader.capabilities();
  assert.equal(typeof capabilities.platformAuthenticator, 'boolean');
  assert.equal(typeof capabilities.securityKeys, 'boolean');
  if (!available) {
    assert.deepEqual(capabilities, { platformAuthenticator: false, securityKeys: false });
  }

  // An invalid window handle avoids an OS ceremony dialog when a desktop
  // native backend is available, while still exercising the wrapper path.
  const invalidCreation = parseEnvelope(await loader.createCredential(Buffer.alloc(0), creationOptions));
  assert.equal(invalidCreation.ok, false);
  const invalidRequest = parseEnvelope(await loader.getCredential(Buffer.alloc(0), requestOptions));
  assert.equal(invalidRequest.ok, false);
  if (available) {
    assert.equal(invalidCreation.error.code, 'unknown');
    assert.equal(invalidCreation.error.message, 'Invalid window handle buffer');
    assert.equal(invalidRequest.error.code, 'unknown');
    assert.equal(invalidRequest.error.message, 'Invalid window handle buffer');
  } else {
    assert.equal(invalidCreation.error.code, 'not_supported');
    assert.equal(invalidRequest.error.code, 'not_supported');
  }

  let openHarmonySlot = false;
  if (process.platform === 'openharmony' && mode === 'overrides') {
    const slotManifestPath = resolvePackage(`${slotPackage}/package.json`);
    const slotRoot = dirname(slotManifestPath);
    const slotPkg = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
    assert.equal(slotPkg.name, slotPackage);
    assert.equal(slotPkg.version, expectedVersion);
    assert.equal(slotPkg.license, 'MIT');
    assert.deepEqual(slotPkg.os, ['openharmony']);
    assert.deepEqual(slotPkg.cpu, ['arm64']);
    assert.equal(slotPkg.main, nativeBinary);
    assert.deepEqual(slotPkg.files, [nativeBinary]);
    assert.equal(pkg.optionalDependencies[slotPackage], expectedVersion);

    const binaryPath = join(slotRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'OpenHarmony slot package must ship the native addon');
    const binaryStat = lstatSync(binaryPath);
    assert.ok(binaryStat.isFile() && !binaryStat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
    assert.ok(statSync(binaryPath).size > 0, 'OpenHarmony addon is empty');
    assert.equal(binaryStat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
    assertElfAarch64(binaryPath);

    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith(`/${slotPackage}/${nativeBinary}`)),
      `OpenHarmony loader did not load the slot addon: ${sharedObjects.join(', ')}`,
    );

    const native = requirePackage(binaryPath);
    assert.deepEqual(
      Reflect.ownKeys(native).filter((key) => typeof key === 'string').sort(),
      ['capabilities', 'createCredential', 'getCredential', 'isAvailable'].sort(),
    );
    assert.equal(native.isAvailable(), false);
    assert.equal(available, false);
    assert.deepEqual(capabilities, { platformAuthenticator: false, securityKeys: false });
    assert.deepEqual(native.capabilities(), { platformAuthenticator: false, securityKeys: false });

    const fallbackMessage = 'Native passkeys are not supported on this platform.';
    assert.deepEqual(parseEnvelope(await loader.createCredential(Buffer.alloc(8), creationOptions)), {
      ok: false,
      error: { code: 'not_supported', message: fallbackMessage },
    });
    assert.deepEqual(parseEnvelope(await loader.getCredential(Buffer.alloc(8), requestOptions)), {
      ok: false,
      error: { code: 'not_supported', message: fallbackMessage },
    });

    const creationParse = parseEnvelope(await native.createCredential(Buffer.alloc(8), '{}'));
    assert.equal(creationParse.ok, false);
    assert.equal(creationParse.error.code, 'unknown');
    assert.match(creationParse.error.message, /Failed to parse creation options/);
    const requestParse = parseEnvelope(await native.getCredential(Buffer.alloc(8), '{}'));
    assert.equal(requestParse.ok, false);
    assert.equal(requestParse.error.code, 'unknown');
    assert.match(requestParse.error.message, /Failed to parse request options/);
    const invalidHandle = parseEnvelope(await native.createCredential(Buffer.alloc(0), '{}'));
    assert.equal(invalidHandle.ok, false);
    assert.equal(invalidHandle.error.code, 'unknown');
    assert.equal(invalidHandle.error.message, 'Invalid window handle buffer');

    const creationUnsupported = parseEnvelope(await native.createCredential(Buffer.alloc(8), creationOptions));
    assert.equal(creationUnsupported.ok, false);
    assert.equal(creationUnsupported.error.code, 'not_supported');
    assert.match(creationUnsupported.error.message, /not supported/i);
    const requestUnsupported = parseEnvelope(await native.getCredential(Buffer.alloc(8), requestOptions));
    assert.equal(requestUnsupported.ok, false);
    assert.equal(requestUnsupported.error.code, 'not_supported');
    assert.match(requestUnsupported.error.message, /not supported/i);
    openHarmonySlot = true;
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      api: true,
      available,
      capabilities,
      invalidHandle: {
        create: invalidCreation.error.code,
        get: invalidRequest.error.code,
      },
      openHarmonySlot,
      nativeFallback: openHarmonySlot ? 'not_supported' : 'not_applicable',
    },
    assets: [],
  };
}
