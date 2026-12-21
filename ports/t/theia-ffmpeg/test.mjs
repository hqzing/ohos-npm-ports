import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const upstream = '@theia/ffmpeg';
const portPackage = '@ohos-npm-ports/theia-ffmpeg';
const prebuildRelative = 'prebuilds/openharmony-arm64/ffmpeg.node';

const fixtureSource = `
#include <stddef.h>

#if defined(_WIN32)
#define FIXTURE_EXPORT __declspec(dllexport)
#else
#define FIXTURE_EXPORT __attribute__((visibility("default")))
#endif

struct AVCodecDescriptor {
    int id;
    int type;
    const char *name;
    const char *long_name;
};

struct AVCodec {
    const char *name;
    const char *long_name;
    int type;
    int id;
};

#if defined(FIXTURE_NO_SYMBOLS)
FIXTURE_EXPORT int unrelated_symbol(void) {
    return 1;
}
#elif defined(FIXTURE_FREE_ONLY)
static struct AVCodecDescriptor descriptors[] = {
    { 167, 0, "vp9", "Google VP9" },
    { 86076, 1, "opus", "Opus (Opus Interactive Audio Codec)" },
    { 999, 0, "missing_decoder", "Missing decoder fixture" },
};
static struct AVCodec decoders[] = {
    { "vp9", "Google VP9", 0, 167 },
    { "opus", "Opus (Opus Interactive Audio Codec)", 1, 86076 },
};
FIXTURE_EXPORT struct AVCodecDescriptor *avcodec_descriptor_next(const struct AVCodecDescriptor *previous) {
    size_t count = sizeof(descriptors) / sizeof(descriptors[0]);
    size_t index;
    if (previous == NULL) return &descriptors[0];
    for (index = 0; index < count; index += 1) {
        if (previous == &descriptors[index]) {
            return index + 1 < count ? &descriptors[index + 1] : NULL;
        }
    }
    return NULL;
}
FIXTURE_EXPORT struct AVCodec *avcodec_find_decoder(int id) {
    size_t count = sizeof(decoders) / sizeof(decoders[0]);
    size_t index;
    for (index = 0; index < count; index += 1) {
        if (decoders[index].id == id) return &decoders[index];
    }
    return NULL;
}
#else
static struct AVCodecDescriptor descriptors[] = {
    { 27, 0, "h264", "H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10" },
    { 86018, 1, "aac", "AAC (Advanced Audio Coding)" },
    { 167, 0, "vp9", "Google VP9" },
    { 86076, 1, "opus", "Opus (Opus Interactive Audio Codec)" },
    { 999, 0, "missing_decoder", "Missing decoder fixture" },
};
static struct AVCodec decoders[] = {
    { "h264", "H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10", 0, 27 },
    { "aac", "AAC (Advanced Audio Coding)", 1, 86018 },
    { "vp9", "Google VP9", 0, 167 },
    { "opus", "Opus (Opus Interactive Audio Codec)", 1, 86076 },
};
FIXTURE_EXPORT struct AVCodecDescriptor *avcodec_descriptor_next(const struct AVCodecDescriptor *previous) {
    size_t count = sizeof(descriptors) / sizeof(descriptors[0]);
    size_t index;
    if (previous == NULL) return &descriptors[0];
    for (index = 0; index < count; index += 1) {
        if (previous == &descriptors[index]) {
            return index + 1 < count ? &descriptors[index + 1] : NULL;
        }
    }
    return NULL;
}
FIXTURE_EXPORT struct AVCodec *avcodec_find_decoder(int id) {
    size_t count = sizeof(decoders) / sizeof(decoders[0]);
    size_t index;
    for (index = 0; index < count; index += 1) {
        if (decoders[index].id == id) return &decoders[index];
    }
    return NULL;
}
#endif
`;

const expectedProprietaryCodecs = [
  { id: 27, name: 'h264', longName: 'H.264 / AVC / MPEG-4 AVC / MPEG-4 part 10' },
  { id: 86018, name: 'aac', longName: 'AAC (Advanced Audio Coding)' },
  { id: 167, name: 'vp9', longName: 'Google VP9' },
  { id: 86076, name: 'opus', longName: 'Opus (Opus Interactive Audio Codec)' },
];

const expectedFreeCodecs = [
  { id: 167, name: 'vp9', longName: 'Google VP9' },
  { id: 86076, name: 'opus', longName: 'Opus (Opus Interactive Audio Codec)' },
];

function loadedSharedObjects() {
  return process.report.getReport().sharedObjects.map((file) => {
    try {
      return realpathSync(file).replaceAll('\\', '/');
    } catch {
      return resolve(file).replaceAll('\\', '/');
    }
  });
}

export default async function test({ projectDir, requirePackage, resolvePackage, run, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'lib/index.js');

  const ffmpeg = requirePackage(upstream);
  for (const name of [
    'hashFile',
    'ffmpegNameAndLocation',
    'ffmpegRelativePath',
    'ffmpegAbsolutePath',
    'getFfmpegCodecs',
    'checkFfmpeg',
    'KNOWN_PROPRIETARY_CODECS',
    'replaceFfmpeg',
    'readElectronVersion',
  ]) {
    assert.ok(name in ffmpeg, `missing public export ${name}`);
  }
  assert.equal(ffmpeg.KNOWN_PROPRIETARY_CODECS.has('h264'), true);
  assert.equal(ffmpeg.KNOWN_PROPRIETARY_CODECS.has('aac'), true);
  assert.equal(ffmpeg.KNOWN_PROPRIETARY_CODECS.has('vp9'), false);

  assert.deepEqual(ffmpeg.ffmpegNameAndLocation({ platform: 'linux' }), { name: 'libffmpeg.so', location: '' });
  assert.deepEqual(ffmpeg.ffmpegNameAndLocation({ platform: 'win32' }), { name: 'ffmpeg.dll', location: '' });
  assert.deepEqual(ffmpeg.ffmpegNameAndLocation({ platform: 'darwin' }), {
    name: 'libffmpeg.dylib',
    location: 'Electron.app/Contents/Frameworks/Electron Framework.framework/Libraries/',
  });
  assert.equal(ffmpeg.ffmpegRelativePath({ platform: 'linux' }), 'libffmpeg.so');
  assert.equal(
    ffmpeg.ffmpegAbsolutePath({ platform: 'linux', electronDist: '/opt/electron' }),
    join('/opt/electron', 'libffmpeg.so'),
  );
  assert.throws(() => ffmpeg.ffmpegNameAndLocation({ platform: 'plan9' }), /plan9 is not supported/);

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(prebuildRelative),
      'OpenHarmony prebuild must be included in the published files');
    assert.ok(pkg.files.includes('install.js'), 'install.js must be included in the published files');
    assert.equal(pkg.scripts?.install, 'node install.js');
    const prebuild = join(packageDir, ...prebuildRelative.split('/'));
    assert.ok(existsSync(prebuild), `missing packaged OpenHarmony prebuild: ${prebuild}`);
    const stat = lstatSync(prebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony prebuild must not be empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
    const header = readFileSync(prebuild).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
    assert.equal(header[4], 2, 'OpenHarmony prebuild must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony prebuild must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony prebuild must target AArch64');
  }

  const workDir = mkdtempSync(join(tmpdir(), 'theia-ffmpeg-port-'));
  try {
    const hashInput = join(workDir, 'hash-input.txt');
    const hashContent = Buffer.from('OpenHarmony @theia/ffmpeg port\n');
    writeFileSync(hashInput, hashContent);
    const digest = await ffmpeg.hashFile(hashInput);
    assert.ok(Buffer.isBuffer(digest), 'hashFile must resolve a Buffer');
    assert.equal(digest.toString('hex'), createHash('sha256').update(hashContent).digest('hex'));
    await assert.rejects(ffmpeg.hashFile(join(workDir, 'missing-hash-input.txt')),
      (error) => error instanceof Error && error.code === 'ENOENT');

    const electronDist = join(workDir, 'electron-dist');
    const platformInfo = ffmpeg.ffmpegNameAndLocation({ platform: process.platform });
    const libraryDir = join(electronDist, platformInfo.location);
    mkdirSync(libraryDir, { recursive: true });
    writeFileSync(join(electronDist, 'version'), '99.99.99\n');
    assert.equal(await ffmpeg.readElectronVersion(electronDist), '99.99.99');
    const targetLibrary = join(libraryDir, platformInfo.name);
    writeFileSync(targetLibrary, 'stale-ffmpeg-library');
    const electronVersion = `port-test-${process.pid}-${Date.now()}`;
    const cacheDir = join(tmpdir(), 'theia-cli', 'cache', `electron-v${electronVersion}`);
    const cachedLibrary = join(cacheDir, platformInfo.name);
    mkdirSync(cacheDir, { recursive: true });
    const replacement = Buffer.from('replacement-openharmony-ffmpeg-library');
    writeFileSync(cachedLibrary, replacement);
    try {
      await ffmpeg.replaceFfmpeg({ electronDist, electronVersion, platform: process.platform });
      assert.deepEqual(readFileSync(targetLibrary), replacement);
      await ffmpeg.replaceFfmpeg({ electronDist, electronVersion, platform: process.platform });
      assert.deepEqual(readFileSync(targetLibrary), replacement);
    } finally {
      rmSync(cacheDir, { recursive: true, force: true });
    }

    const result = {
      exportsVerified: true,
      platformMapping: ['darwin', 'linux', 'win32'],
      invalidPlatformRejected: true,
      hashFile: true,
      replaceFfmpeg: true,
      electronVersionRead: true,
    };

    if (process.platform === 'openharmony' && mode === 'overrides') {
      assert.deepEqual(ffmpeg.ffmpegNameAndLocation(), { name: 'libffmpeg.so', location: '' });
      assert.deepEqual(ffmpeg.ffmpegNameAndLocation({ platform: 'openharmony' }), {
        name: 'libffmpeg.so',
        location: '',
      });

      const prebuild = join(packageDir, ...prebuildRelative.split('/'));
      assert.ok(!existsSync(join(packageDir, 'build')),
        'OpenHarmony package must not carry local node-gyp build outputs');
      const addon = ffmpeg._loadFfmpegNativeAddon();
      assert.equal(typeof addon.codecs, 'function');
      assert.match(Function.prototype.toString.call(addon.codecs), /\[native code\]/);
      assert.ok(loadedSharedObjects().includes(realpathSync(prebuild).replaceAll('\\', '/')),
        'loader did not load the packaged OpenHarmony prebuild');
      const projectRequire = createRequire(join(projectDir, 'package.json'));
      assert.ok(
        Object.keys(projectRequire.cache).some((file) => resolve(file) === resolve(prebuild)),
        'loader did not require the packaged OpenHarmony prebuild',
      );

      const fixtureDir = join(workDir, 'ffmpeg-fixtures');
      mkdirSync(fixtureDir, { recursive: true });
      const sourcePath = join(fixtureDir, 'fixture.c');
      writeFileSync(sourcePath, fixtureSource);
      const proprietaryLibrary = join(fixtureDir, 'libffmpeg-proprietary.so');
      const freeLibrary = join(fixtureDir, 'libffmpeg-free.so');
      const unrelatedLibrary = join(fixtureDir, 'libffmpeg-unrelated.so');
      run('cc', ['-shared', '-fPIC', '-o', proprietaryLibrary, sourcePath], {
        cwd: fixtureDir,
        capture: true,
      });
      run('cc', ['-shared', '-fPIC', '-DFIXTURE_FREE_ONLY', '-o', freeLibrary, sourcePath], {
        cwd: fixtureDir,
        capture: true,
      });
      run('cc', ['-shared', '-fPIC', '-DFIXTURE_NO_SYMBOLS', '-o', unrelatedLibrary, sourcePath], {
        cwd: fixtureDir,
        capture: true,
      });
      for (const library of [proprietaryLibrary, freeLibrary, unrelatedLibrary]) {
        assert.ok(existsSync(library), `failed to build FFmpeg fixture library: ${library}`);
      }

      const codecs = ffmpeg.getFfmpegCodecs(proprietaryLibrary);
      assert.deepEqual(codecs, expectedProprietaryCodecs);
      assert.deepEqual(ffmpeg.getFfmpegCodecs(freeLibrary), expectedFreeCodecs);
      assert.deepEqual(addon.codecs(proprietaryLibrary), expectedProprietaryCodecs);

      assert.throws(() => ffmpeg.getFfmpegCodecs(join(fixtureDir, 'missing-library.so')),
        /missing-library\.so/);
      assert.throws(() => ffmpeg.getFfmpegCodecs(42), /invalid string argument/);
      assert.throws(() => addon.codecs(), /invalid arguments/);
      assert.throws(() => ffmpeg.getFfmpegCodecs(unrelatedLibrary), /avcodec_descriptor_next/);

      const logs = [];
      const warnings = [];
      const originalLog = console.log;
      const originalWarn = console.warn;
      console.log = (...args) => logs.push(args.join(' '));
      console.warn = (...args) => warnings.push(args.join(' '));
      try {
        await ffmpeg.checkFfmpeg({ ffmpegPath: freeLibrary, json: true });
        await assert.rejects(
          ffmpeg.checkFfmpeg({ ffmpegPath: proprietaryLibrary, json: true }),
          /2 proprietary codecs found/,
        );
      } finally {
        console.log = originalLog;
        console.warn = originalWarn;
      }
      assert.equal(logs.length, 2, 'checkFfmpeg must emit one JSON report per call');
      const freeReport = JSON.parse(logs[0]);
      assert.deepEqual(freeReport.free, expectedFreeCodecs);
      assert.deepEqual(freeReport.proprietary, []);
      const proprietaryReport = JSON.parse(logs[1]);
      assert.deepEqual(proprietaryReport.free, expectedFreeCodecs);
      assert.deepEqual(proprietaryReport.proprietary, expectedProprietaryCodecs.slice(0, 2));
      assert.equal(warnings.length, 1);
      assert.match(warnings[0], /does not contain proprietary codecs \(2 found\)/);

      Object.assign(result, {
        platformMapping: ['darwin', 'linux', 'openharmony', 'win32'],
        openHarmonyPrebuildLoaded: true,
        nativeCodecs: codecs.length,
        freeCodecs: expectedFreeCodecs.length,
        missingDecoderFiltered: true,
        proprietaryDetection: true,
        checkFfmpegJson: true,
        missingLibraryRejected: true,
        missingSymbolsRejected: true,
        invalidArgumentsRejected: true,
      });
    }

    return { result, assets: [] };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
