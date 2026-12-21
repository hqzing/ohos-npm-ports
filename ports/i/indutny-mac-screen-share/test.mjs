// @test-platforms: openharmony
// @test-platform-reason: Upstream 1.2.5's registry metadata declares an install script (node-gyp rebuild) even though the tarball ships only prebuilt binaries and no binding.gyp, so the unmodified upstream baseline cannot install on desktop; this port adds the OpenHarmony arm64 addon and desktop port installs are covered by the generic install matrix, while functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@indutny/mac-screen-share';
const portPackage = '@ohos-npm-ports/indutny-mac-screen-share';
const nativeBinary = '@indutny+mac-screen-share.node';

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon must be ELF');
  assert.equal(header[4], 2, 'addon must be a 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
  assert.equal(header.readUInt16LE(16), 3, 'addon must be a shared object');
}

function assertOptionValidation(Stream) {
  assert.throws(() => new Stream(), /Missing options object/);
  assert.throws(() => new Stream(null), /Missing options object/);
  const callbacks = { onStart() {}, onStop() {}, onFrame() {} };
  assert.throws(() => new Stream({ ...callbacks, width: 2, height: 2, frameRate: 1, onStart: 1 }),
    /options\.onStart is not a function/);
  assert.throws(() => new Stream({ ...callbacks, width: 2, height: 2, frameRate: 1, onStop: 1 }),
    /options\.onStop is not a function/);
  assert.throws(() => new Stream({ ...callbacks, width: 2, height: 2, frameRate: 1, onFrame: 1 }),
    /options\.onFrame is not a function/);
  assert.throws(() => new Stream({ ...callbacks, width: '2', height: 2, frameRate: 1 }),
    /options\.width is not a number/);
  assert.throws(() => new Stream({ ...callbacks, width: 2, height: null, frameRate: 1 }),
    /options\.height is not a number/);
  assert.throws(() => new Stream({ ...callbacks, width: 2, height: 2, frameRate: undefined }),
    /options\.frameRate is not a number/);
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds'));

  const packageDir = dirname(manifestPath);
  const api = requirePackage(upstream);
  assert.equal(typeof api.isSupported, 'boolean');
  assert.equal(typeof api.Stream, 'function');

  const summary = {
    name: pkg.name,
    version: pkg.version,
    isSupported: api.isSupported,
    nativeAddon: false,
    conversion: false,
    validation: false,
    unavailableStop: false,
  };

  if (mode === 'overrides') {
    for (const platform of ['darwin-arm64', 'darwin-x64']) {
      const file = join(packageDir, 'prebuilds', platform, nativeBinary);
      assert.ok(lstatSync(file).isFile(), `missing preserved upstream prebuild: ${file}`);
      assert.ok(lstatSync(file).size > 0, `empty upstream prebuild: ${file}`);
    }
    const openharmonyBinary = join(packageDir, 'prebuilds', 'openharmony-arm64', nativeBinary);
    assertAarch64Elf(openharmonyBinary);

    if (process.platform === 'openharmony') {
      const binding = requirePackage(openharmonyBinary);
      assert.equal(typeof binding.Stream, 'function');
      assert.equal(typeof binding.isSupported, 'boolean');
      assert.equal(typeof binding.__testConvertRgbaToNv12, 'function');
      assert.equal(api.isSupported, binding.isSupported);
      assertOptionValidation(binding.Stream);
      summary.nativeAddon = true;
      summary.validation = true;

      if (binding.isSupported) {
        assert.equal(api.Stream, binding.Stream);
      } else {
        assert.throws(() => new api.Stream(), /Not supported on this platform/);
      }

      const red = binding.__testConvertRgbaToNv12(Buffer.from([255, 0, 0, 255]), 1, 1, 4);
      assert.equal(red.length, 3, '1x1 NV12 frame must have 3 bytes');
      assert.deepEqual([...red], [82, 90, 240], 'red must convert to BT.601 NV12');

      const white = binding.__testConvertRgbaToNv12(Buffer.alloc(2 * 2 * 4, 255), 2, 2, 8);
      assert.equal(white.length, 2 * 2 + 2 * 1, '2x2 NV12 frame size mismatch');
      assert.deepEqual([...white], [235, 235, 235, 235, 128, 128],
        'white 2x2 frame must convert to video-range Y and neutral chroma');

      const padded = Buffer.alloc(2 * 16);
      padded.set([0, 255, 0, 255, 0, 255, 0, 255], 0);
      padded.set([0, 255, 0, 255, 0, 255, 0, 255], 16);
      const green = binding.__testConvertRgbaToNv12(padded, 2, 2, 16);
      assert.deepEqual([...green], [144, 144, 144, 144, 54, 34],
        'stride padding must be ignored and green must convert correctly');

      const odd = binding.__testConvertRgbaToNv12(Buffer.alloc(3 * 3 * 4, 0), 3, 3, 12);
      assert.equal(odd.length, 3 * 3 + 4 * 2, 'odd dimensions must pad chroma rows to even width');
      assert.equal(odd[0], 16, 'black luma must stay at video-range black');
      assert.equal(odd[9], 128, 'black Cb must remain neutral');
      assert.equal(odd[10], 128, 'black Cr must remain neutral');
      summary.conversion = true;

      if (!binding.isSupported) {
        let stopError;
        let stopCalls = 0;
        await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('onStop was not called for unavailable runtime')), 3000);
          const stream = new binding.Stream({
            width: 2,
            height: 2,
            frameRate: 1,
            onStart() {
              reject(new Error('onStart must not fire without the OpenHarmony screen capture runtime'));
            },
            onStop(error) {
              stopCalls += 1;
              stopError = error;
              clearTimeout(timer);
              resolve();
            },
            onFrame() {
              reject(new Error('onFrame must not fire without the OpenHarmony screen capture runtime'));
            },
          });
          stream.stop();
          stream.stop();
        });
        assert.equal(stopCalls, 1, 'onStop must fire once for unavailable runtime');
        assert.ok(stopError instanceof Error, 'onStop must receive an Error');
        assert.match(stopError.message, /AVScreenCapture runtime is unavailable/);
        summary.unavailableStop = true;
      }
    } else if (!api.isSupported) {
      assert.throws(() => new api.Stream(), /Not supported on this platform/);
    } else {
      assertOptionValidation(api.Stream);
      summary.validation = true;
    }
  } else if (!api.isSupported) {
    assert.throws(() => new api.Stream(), /Not supported on this platform/);
    assert.throws(() => api.Stream.prototype.stop.call({}), /Not supported on this platform/);
  } else {
    assertOptionValidation(api.Stream);
    summary.validation = true;
  }

  return { result: summary, assets: [] };
}
