import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = 'fast-find-in-files';
const portPackage = '@ohos-npm-ports/fast-find-in-files';
const prebuildName = 'fast-find-in-files.node';
const canSymlink = process.platform !== 'win32';

function makeTree(files) {
  const root = mkdtempSync(join(tmpdir(), 'fast-find-in-files-port-'));
  for (const [file, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), content);
  }
  return root;
}

function filePaths(api, options) {
  return api.fastFindInFiles(options).map(({ filePath }) => filePath);
}

function hitPositions(api, options) {
  return api
    .fastFindInFiles(options)
    .flatMap(({ queryHits }) => queryHits.map(({ lineNumber, offset }) => `${lineNumber}:${offset}`));
}

function assertElfAarch64(file) {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon must be ELF');
  assert.equal(header[4], 2, 'addon must be a 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
}

function loadedSharedObjects() {
  return process.report.getReport().sharedObjects.map((file) => {
    try {
      return realpathSync(file).replaceAll('\\', '/');
    } catch {
      return file.replaceAll('\\', '/');
    }
  });
}

export default async function test({ requirePackage, importPackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/index.js');
  assert.equal(pkg.types, 'dist/index.d.ts');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds/**/*'));
  assert.equal(pkg.scripts?.install, 'node-gyp-build');
  assert.ok(pkg.dependencies?.['node-gyp-build']);
  assert.ok(pkg.dependencies?.['node-addon-api']);
  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(`prebuilds/openharmony-arm64/${prebuildName}`));
  }

  const packageRequire = createRequire(join(packageRoot, 'package.json'));
  const resolvedNative = packageRequire('node-gyp-build').path(packageRoot);
  assert.ok(existsSync(resolvedNative), `missing native prebuild: ${resolvedNative}`);
  const nativeStat = lstatSync(resolvedNative);
  assert.ok(nativeStat.isFile() && !nativeStat.isSymbolicLink(), 'native prebuild must be a regular file');
  assert.ok(nativeStat.size > 0, 'native prebuild must not be empty');
  assert.ok(
    resolvedNative.replaceAll('\\', '/').includes(`/prebuilds/${process.platform}-${process.arch}/`),
    `loader selected a prebuild outside the current platform tuple: ${resolvedNative}`,
  );
  assert.ok(!existsSync(join(packageRoot, 'build')), 'installed package must not contain a local build tree');

  if (process.platform === 'openharmony') {
    assert.equal(resolvedNative, join(packageRoot, 'prebuilds', 'openharmony-arm64', prebuildName));
    assert.equal(nativeStat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
    assertElfAarch64(resolvedNative);
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api.fastFindInFiles, 'function');
  assert.equal(typeof api.fastFindInFilesAsync, 'function');
  if (process.platform === 'openharmony') {
    const loaded = loadedSharedObjects();
    assert.ok(
      loaded.includes(realpathSync(resolvedNative).replaceAll('\\', '/')),
      `OpenHarmony prebuild was not loaded: ${loaded.join(', ')}`,
    );
  }
  const imported = await importPackage(upstream);
  const importedApi = imported.fastFindInFiles ? imported : imported.default;
  assert.equal(typeof importedApi.fastFindInFiles, 'function');
  assert.equal(typeof importedApi.fastFindInFilesAsync, 'function');

  const temporaryRoots = [];
  const make = (files) => {
    const root = makeTree(files);
    temporaryRoots.push(root);
    return root;
  };

  try {
    const fixtureRoot = make({
      'visible.txt': 'first line\nneedle here\n',
      '.env': 'needle in a dotfile\n',
      '.hidden/inside.txt': 'needle in a hidden folder\n',
      'binary.dat': Buffer.from([0x6e, 0x65, 0x65, 0x64, 0x6c, 0x65, 0x00, 0x01]),
      'unicode.txt': 'åäö 😀 needle',
      'crlf.txt': 'line\r\nsecond needle line\r\n',
    });

    const expectedVisible = [`${fixtureRoot}/crlf.txt`, `${fixtureRoot}/unicode.txt`, `${fixtureRoot}/visible.txt`];
    assert.deepEqual(filePaths(api, { directory: fixtureRoot, needle: 'needle' }), expectedVisible);

    const hiddenResults = filePaths(api, { directory: fixtureRoot, needle: 'needle', includeHidden: true });
    assert.deepEqual(hiddenResults, [
      `${fixtureRoot}/.env`,
      `${fixtureRoot}/.hidden/inside.txt`,
      `${fixtureRoot}/crlf.txt`,
      `${fixtureRoot}/unicode.txt`,
      `${fixtureRoot}/visible.txt`,
    ]);
    assert.ok(!hiddenResults.some((filePath) => filePath.endsWith('/binary.dat')), 'binary files must be skipped');

    const crlfHit = api
      .fastFindInFiles({ directory: fixtureRoot, needle: 'second' })
      .find(({ filePath }) => filePath.endsWith('/crlf.txt'));
    assert.deepEqual(crlfHit.queryHits[0], {
      link: `${fixtureRoot}/crlf.txt:2:1`,
      line: 'second needle line',
      lineNumber: 2,
      offset: 0,
    });

    const unicodeHit = api
      .fastFindInFiles({ directory: fixtureRoot, needle: 'needle' })
      .find(({ filePath }) => filePath.endsWith('/unicode.txt'));
    assert.equal(unicodeHit.queryHits[0].offset, 7);
    assert.equal(unicodeHit.queryHits[0].line.slice(unicodeHit.queryHits[0].offset), 'needle');
    assert.equal(unicodeHit.queryHits[0].link, `${fixtureRoot}/unicode.txt:1:8`);

    assert.deepEqual(filePaths(api, { directory: `${fixtureRoot}//`, needle: 'needle' }), expectedVisible);
    assert.deepEqual(filePaths(api, { directory: fixtureRoot, needle: 'needle.*' }), []);

    const linesRoot = make({ 'lines.txt': 'first line\nNunc a\nab ab ab\naaa\n' });
    for (const needle of ['ab', /a[b]/]) {
      const [result] = api.fastFindInFiles({ directory: linesRoot, needle });
      assert.equal(result.totalHits, 3);
      assert.deepEqual(
        result.queryHits,
        [0, 3, 6].map((offset) => ({
          link: `${linesRoot}/lines.txt:3:${offset + 1}`,
          line: 'ab ab ab',
          lineNumber: 3,
          offset,
        })),
      );
    }
    for (const needle of ['aa', /a{2}/]) {
      assert.deepEqual(hitPositions(api, { directory: linesRoot, needle }), ['4:0']);
    }
    assert.deepEqual(hitPositions(api, { directory: linesRoot, needle: /^Nunc/ }), ['2:0']);
    assert.deepEqual(hitPositions(api, { directory: linesRoot, needle: /ab$/ }), ['3:6']);
    assert.deepEqual(hitPositions(api, { directory: linesRoot, needle: /^aaa$/ }), ['4:0']);
    assert.deepEqual(hitPositions(api, { directory: linesRoot, needle: /ab(?! ab)/ }), ['3:6']);
    assert.deepEqual(hitPositions(api, { directory: linesRoot, needle: /(?<!ab )ab/ }), ['3:0']);
    assert.deepEqual(hitPositions(api, { directory: linesRoot, needle: /a(?!\n)/ }), [
      '2:5',
      '3:0',
      '3:3',
      '3:6',
      '4:0',
      '4:1',
      '4:2',
    ]);
    assert.deepEqual(hitPositions(api, { directory: linesRoot, needle: /z*/ }), []);
    assert.deepEqual(hitPositions(api, { directory: linesRoot, needle: /a*/ }), ['2:5', '3:0', '3:3', '3:6', '4:0']);
    assert.deepEqual(
      api.fastFindInFiles({ directory: linesRoot, needle: /Nunc a/ }),
      api.fastFindInFiles({ directory: linesRoot, needle: 'Nunc a' }),
    );

    const sticky = /a[b]/y;
    const global = /a[b]/g;
    assert.deepEqual(hitPositions(api, { directory: linesRoot, needle: sticky }), ['3:0', '3:3', '3:6']);
    assert.deepEqual(hitPositions(api, { directory: linesRoot, needle: global }), ['3:0', '3:3', '3:6']);
    assert.deepEqual([sticky.lastIndex, global.lastIndex], [0, 0]);

    const syntaxRoot = make({
      'lookbehind.txt': 'Curabitur mauris leo\n',
      'named.js': "const value = { 'id-needle': 'dead-beef-1234' };\n",
    });
    assert.deepEqual(filePaths(api, { directory: syntaxRoot, needle: /(?<=Curabitur )mauris\b/ }), [
      `${syntaxRoot}/lookbehind.txt`,
    ]);
    assert.deepEqual(filePaths(api, { directory: syntaxRoot, needle: /'id-needle': '(?<id>[\da-f-]+)'/u }), [
      `${syntaxRoot}/named.js`,
    ]);

    const excludeRoot = make({
      'keep.txt': 'Lorem ipsum keep\n',
      'one/two/drop.txt': 'Lorem ipsum drop\n',
      'one/two-extra/keep.txt': 'Lorem ipsum extra\n',
    });
    const keptRelative = [`${excludeRoot}/keep.txt`, `${excludeRoot}/one/two-extra/keep.txt`];
    assert.deepEqual(
      filePaths(api, {
        directory: excludeRoot,
        needle: 'Lorem ipsum',
        excludeFolderPaths: [`${excludeRoot}/one/two`],
      }),
      keptRelative,
    );
    assert.deepEqual(
      filePaths(api, {
        directory: excludeRoot,
        needle: 'Lorem ipsum',
        excludeFolderPaths: ['one/two'],
      }),
      keptRelative,
    );
    assert.deepEqual(
      filePaths(api, {
        directory: `${excludeRoot}/`,
        needle: 'Lorem ipsum',
        excludeFolderPaths: ['./one/two/'],
      }),
      keptRelative,
    );
    assert.deepEqual(
      filePaths(api, { directory: excludeRoot, needle: 'Lorem ipsum', excludeFolderPaths: [/TWO/i] }),
      [`${excludeRoot}/keep.txt`],
    );

    const options = {
      directory: excludeRoot,
      needle: /Lorem/,
      excludeFolderPaths: [/one/, 'one/two'],
    };
    const optionsSnapshot = {
      directory: options.directory,
      needle: options.needle,
      excludeFolderPaths: [...options.excludeFolderPaths],
    };
    api.fastFindInFiles(options);
    assert.deepEqual(options, optionsSnapshot);

    if (canSymlink) {
      const symlinkRoot = make({ 'real/target.txt': 'needle via a link\n' });
      symlinkSync(join(symlinkRoot, 'real/target.txt'), join(symlinkRoot, 'linked.txt'));
      symlinkSync(join(symlinkRoot, 'real'), join(symlinkRoot, 'linked-folder'));
      symlinkSync(join(symlinkRoot, 'missing-target'), join(symlinkRoot, 'broken-link'));
      assert.deepEqual(filePaths(api, { directory: symlinkRoot, needle: 'needle' }), [
        `${symlinkRoot}/linked.txt`,
        `${symlinkRoot}/real/target.txt`,
      ]);
    }

    assert.throws(
      () => api.fastFindInFiles({ directory: join(fixtureRoot, 'nope'), needle: 'x' }),
      /Unable to read directory/,
    );
    assert.throws(
      () => api.fastFindInFiles({ directory: join(fixtureRoot, 'visible.txt'), needle: 'x' }),
      /Unable to read directory/,
    );
    assert.throws(
      () =>
        api.fastFindInFiles({
          directory: fixtureRoot,
          needle: 'x',
          excludeFolderPaths: [/{/],
        }),
      /Invalid exclude pattern/,
    );

    const invalidOptions = [
      undefined,
      null,
      {},
      { directory: 123, needle: 'x' },
      { directory: '', needle: 'x' },
      { directory: fixtureRoot, needle: '' },
      { directory: fixtureRoot, needle: 'two\nlines' },
      { directory: fixtureRoot, needle: 'valid', includeHidden: 'yes' },
      { directory: fixtureRoot, needle: 'valid', excludeFolderPaths: 'level0' },
      { directory: fixtureRoot, needle: 'valid', excludeFolderPaths: [123] },
      { directory: fixtureRoot, needle: 'valid', excludeFolderPaths: [''] },
      { directory: fixtureRoot, needle: 'valid', excludeFolderPaths: ['/'] },
      { directory: fixtureRoot, needle: 'valid', excludeFolderPaths: [/(?<=a)b/] },
      { directory: fixtureRoot, needle: 'valid', excludeFolderPaths: [/a/u] },
      { directory: fixtureRoot, needle: 'valid', excludeFolderPaths: [/a/y] },
    ];
    for (const options of invalidOptions) {
      assert.throws(() => api.fastFindInFiles(options), TypeError);
    }

    for (const needle of ['needle', /needle/]) {
      const options = { directory: fixtureRoot, needle };
      assert.deepEqual(await api.fastFindInFilesAsync(options), api.fastFindInFiles(options));
    }
    for (const needle of ['Lorem ipsum', /lorem\s+IPSUM/i]) {
      const options = { directory: excludeRoot, needle, excludeFolderPaths: ['one/two'] };
      assert.deepEqual(await api.fastFindInFilesAsync(options), api.fastFindInFiles(options));
    }
    await assert.rejects(
      api.fastFindInFilesAsync({ directory: fixtureRoot, needle: 'x', excludeFolderPaths: [/{/] }),
      /Invalid exclude pattern/,
    );
    await assert.rejects(
      api.fastFindInFilesAsync({ directory: join(fixtureRoot, 'nope'), needle: 'x' }),
      /Unable to read directory/,
    );
    await assert.rejects(api.fastFindInFilesAsync({ directory: '', needle: 'x' }), TypeError);

    return {
      result: {
        library: upstream,
        visibleFiles: expectedVisible.length,
        hiddenFiles: hiddenResults.length,
        unicodeOffset: unicodeHit.queryHits[0].offset,
        syncRegexParity: true,
        asyncParity: true,
        binarySkipped: true,
        crlfStripped: true,
        excludeFiltered: true,
        symlinksVerified: canSymlink,
        invalidOptionsRejected: invalidOptions.length,
        nativePrebuild: `${process.platform}-${process.arch}`,
        openHarmonyPrebuildLoaded: process.platform === 'openharmony',
      },
      assets: [],
    };
  } finally {
    for (const root of temporaryRoots) rmSync(root, { recursive: true, force: true });
  }
}
