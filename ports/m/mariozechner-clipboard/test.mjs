import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@mariozechner/clipboard';
const portPackage = '@ohos-npm-ports/mariozechner-clipboard';
const slotUpstream = '@mariozechner/clipboard-openharmony-arm64';
const slotPackage = '@ohos-npm-ports/mariozechner-clipboard-openharmony-arm64';
const nativeBinary = 'clipboard.openharmony-arm64.node';
const desktopPlatforms = [
  '@mariozechner/clipboard-darwin-arm64',
  '@mariozechner/clipboard-darwin-universal',
  '@mariozechner/clipboard-darwin-x64',
  '@mariozechner/clipboard-linux-arm64-gnu',
  '@mariozechner/clipboard-linux-arm64-musl',
  '@mariozechner/clipboard-linux-riscv64-gnu',
  '@mariozechner/clipboard-linux-x64-gnu',
  '@mariozechner/clipboard-linux-x64-musl',
  '@mariozechner/clipboard-win32-arm64-msvc',
  '@mariozechner/clipboard-win32-x64-msvc',
];
const apiNames = [
  'availableFormats', 'callThreadsafeFunction', 'clear', 'getHtml', 'getImageBase64',
  'getImageBinary', 'getRtf', 'getText', 'hasHtml', 'hasImage', 'hasRtf', 'hasText',
  'setHtml', 'setImageBase64', 'setImageBinary', 'setRtf', 'setText', 'watch',
];

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');

  if (mode === 'overrides') {
    assert.equal(pkg.optionalDependencies[slotUpstream], `npm:${slotPackage}@${version}-${revision}`);
    for (const name of desktopPlatforms) assert.equal(pkg.optionalDependencies[name], version, `${name} must retain the upstream version`);
  }

  const enforceVersionCheck = mode === 'overrides' && process.platform === 'openharmony';
  const previousEnforcement = process.env.NAPI_RS_ENFORCE_VERSION_CHECK;
  if (enforceVersionCheck) process.env.NAPI_RS_ENFORCE_VERSION_CHECK = '1';
  try {
    let binaryPath = null;
    if (enforceVersionCheck) {
      const slotManifestPath = resolvePackage(`${slotUpstream}/package.json`);
      const slotManifest = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
      assert.equal(slotManifest.name, slotPackage);
      assert.equal(slotManifest.version, `${version}-${revision}`);
      assert.equal(slotManifest.main, nativeBinary);
      assert.deepEqual(slotManifest.os, ['openharmony']);
      assert.deepEqual(slotManifest.cpu, ['arm64']);
      binaryPath = join(dirname(slotManifestPath), nativeBinary);
      const stat = lstatSync(binaryPath);
      assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0);
      assert.equal(stat.mode & 0o111, 0);
      const bytes = readFileSync(binaryPath);
      assert.deepEqual([...bytes.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
      assert.equal(bytes[4], 2);
      assert.equal(bytes[5], 1);
      assert.equal(bytes.readUInt16LE(18), 183);
      for (const symbol of ['OH_Pasteboard_SetData', 'OH_UdmfData_Create', 'OH_Pasteboard_Subscribe']) {
        assert.ok(bytes.includes(Buffer.from(symbol)), `missing ${symbol}`);
      }
    }

    const api = requirePackage(upstream);
    for (const name of apiNames) assert.equal(typeof api[name], 'function', `missing export ${name}`);

    if (binaryPath) {
      const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
      assert.ok(loaded.some((file) => file === binaryPath || file.endsWith(`/${nativeBinary}`)), `OpenHarmony binding was not loaded: ${loaded.join(', ')}`);
    }

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        nativeApi: apiNames,
        nativeBinding: binaryPath,
      },
      assets: [],
    };
  } finally {
    if (previousEnforcement === undefined) delete process.env.NAPI_RS_ENFORCE_VERSION_CHECK;
    else process.env.NAPI_RS_ENFORCE_VERSION_CHECK = previousEnforcement;
  }
}
