import assert from 'node:assert/strict';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@storyteller-platform/align';
const portPackage = '@ohos-npm-ports/storyteller-platform-align';
const supportPackage = '@ohos-npm-ports/storyteller-platform-align-ghost-story';
const openharmonyPrebuild = 'prebuilds/openharmony-arm64/@storyteller-platform+align.node';

export default async function test({ projectDir, resolvePackage, importPackage, run, mode, version, revision }) {
  const packageDir = dirname(dirname(resolvePackage(upstream)));
  const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.exports['.'].default, './dist/index.js');
  assert.equal(pkg.bin, './dist/cli/bin.js');
  assert.equal(pkg.scripts?.install, 'node-gyp-build');

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.os), 'package os must be an array');
    for (const platform of ['win32', 'darwin', 'linux', 'openharmony']) {
      assert.ok(pkg.os.includes(platform), `package os must include ${platform}`);
    }
    assert.equal(
      pkg.dependencies?.['@storyteller-platform/ghost-story'],
      `npm:${supportPackage}@${expectedVersion}`,
      'ghost-story must resolve through the repackaged OpenHarmony support package',
    );
    assert.ok(pkg.dependencies?.['@node-rs/crc32-wasm32-wasi'], 'crc32 WASI fallback must be installed on OpenHarmony');
    assert.ok(pkg.files?.includes('prebuilds'), 'published files must include prebuilds');

    const prebuildPath = join(packageDir, ...openharmonyPrebuild.split('/'));
    const stat = lstatSync(prebuildPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'OpenHarmony prebuild must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
    const header = readFileSync(prebuildPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony prebuild must be 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony prebuild must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony prebuild must target AArch64');

    const ghostManifestPath = join(
      projectDir,
      'node_modules',
      ...upstream.split('/').slice(0, -1),
      'ghost-story',
      'package.json',
    );
    const ghostPkg = JSON.parse(readFileSync(ghostManifestPath, 'utf8'));
    assert.equal(ghostPkg.name, supportPackage);
    assert.equal(ghostPkg.version, expectedVersion);
    assert.ok(ghostPkg.os?.includes('openharmony'), 'ghost-story must install on OpenHarmony');
    assert.equal(ghostPkg.dependencies?.['onnxruntime-node'], undefined);
    assert.equal(ghostPkg.dependencies?.['@huggingface/transformers'], undefined);
    assert.ok(ghostPkg.optionalDependencies?.['onnxruntime-node']);
    assert.ok(ghostPkg.optionalDependencies?.['@huggingface/transformers']);
  }

  const api = await importPackage(upstream);
  assert.equal(typeof api.align, 'function');
  assert.equal(typeof api.ctcAlign, 'function');
  assert.equal(typeof api.upgradeEpub, 'function');
  assert.equal(typeof api.readTrackSource, 'function');
  assert.deepEqual(api.rangeBehaviour({}), {
    gapSeconds: 5,
    audioChapterSeconds: 300,
    dropUnread: false,
  });
  assert.equal(api.emptyReport('classic').version, api.REPORT_VERSION);
  assert.equal(api.REPORT_VERSION, 4);

  const reportApi = await importPackage(`${upstream}/report`);
  assert.equal(reportApi.REPORT_VERSION, 4);
  assert.equal(reportApi.emptyTotals().sentences, 0);
  const exclusionsApi = await importPackage(`${upstream}/exclusions`);
  assert.equal(exclusionsApi.spineZone(0, 20), 'front');
  assert.equal(exclusionsApi.spineZone(10, 20), 'body');
  assert.equal(exclusionsApi.spineZone(19, 20), 'back');
  assert.equal(exclusionsApi.normalizeTitle("  The  Quick—Brown Fox! "), 'the quick brown fox');

  const native = await import(pathToFileURL(join(packageDir, 'dist', 'errorAlign', 'native.js')).href);
  const jsEditDistance = await import(pathToFileURL(join(packageDir, 'dist', 'errorAlign', 'editDistance.js')).href);
  const { errorAlign } = await import(pathToFileURL(join(packageDir, 'dist', 'errorAlign', 'errorAlign.js')).href);
  const reference = 'the quick brown fox';
  const hypothesis = 'the quik brown fox';
  const nativeMatrix = native.computeLevenshteinDistanceMatrix(reference, hypothesis);
  assert.deepEqual(nativeMatrix, jsEditDistance.computeLevenshteinDistanceMatrix(reference, hypothesis));
  const nativeErrorBacktrace = native.computeErrorAlignDistanceMatrix(reference, hypothesis, true);
  assert.deepEqual(
    nativeErrorBacktrace,
    jsEditDistance.computeErrorAlignDistanceMatrix(reference, hypothesis, true),
  );
  const alignments = errorAlign(reference, hypothesis);
  assert.ok(alignments.some((entry) => entry.opType === 'MATCH' && entry.ref === 'brown'));
  assert.ok(alignments.some((entry) => entry.opType === 'MATCH' && entry.ref === 'fox'));
  assert.ok(alignments.some((entry) => entry.opType === 'SUBSTITUTE' && entry.ref === 'quick' && entry.hyp === 'quik'));
  const alignmentSummary = alignments.map((entry) => `${entry.opType}:${entry.ref ?? ''}:${entry.hyp ?? ''}`);

  const normalizeLoadedPath = (file) => {
    let resolved = file;
    try {
      resolved = realpathSync.native(file);
    } catch {
      try {
        resolved = realpathSync(file);
      } catch {
        // Keep the loader-provided path if it no longer exists on disk.
      }
    }
    const normalized = resolved.replaceAll('\\', '/');
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  };
  const expectedPrebuild = normalizeLoadedPath(join(
    packageDir,
    'prebuilds',
    `${process.platform}-${process.arch}`,
    '@storyteller-platform+align.node',
  ));
  const sharedObjects = process.report.getReport().sharedObjects.map(normalizeLoadedPath);
  assert.ok(
    sharedObjects.includes(expectedPrebuild),
    `native binding did not load from packaged prebuild ${expectedPrebuild}: ${sharedObjects.join(', ')}`,
  );

  const cli = run(process.execPath, [join(packageDir, 'dist', 'cli', 'bin.js'), '--version'], { capture: true });
  assert.equal(cli.code, 0, cli.stderr);
  assert.ok(cli.stdout.trim().includes(expectedVersion), `unexpected CLI version output: ${cli.stdout}`);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      reportVersion: reportApi.REPORT_VERSION,
      rangeDefaults: api.rangeBehaviour({}),
      spineZones: [
        exclusionsApi.spineZone(0, 20),
        exclusionsApi.spineZone(10, 20),
        exclusionsApi.spineZone(19, 20),
      ],
      matrix: nativeMatrix,
      backtraceScoreRows: nativeErrorBacktrace.scoreMatrix.length,
      alignments: alignmentSummary,
      nativeBindingLoaded: true,
      cliVersionMatched: true,
    },
    assets: [],
  };
}
