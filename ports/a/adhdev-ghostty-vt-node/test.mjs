import assert from 'node:assert/strict';
import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@adhdev/ghostty-vt-node';
const portPackage = '@ohos-npm-ports/adhdev-ghostty-vt-node';

function assertAarch64Elf(file) {
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} must be ELF`);
  assert.equal(header[4], 2, `${file} must be 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  let openharmonyPrebuiltName = 'upstream';

  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilt'), 'prebuilt directory must be published');
  assert.ok(pkg.files.includes('binding-candidates.js'), 'binding-candidates.js must be published');
  assert.ok(pkg.files.includes('index.d.ts'), 'index.d.ts must be published');
  assert.ok(!existsSync(join(packageRoot, 'build')), 'installed package must not contain a local build directory');
  for (const hook of ['preinstall', 'install', 'postinstall']) {
    assert.equal(pkg.scripts?.[hook], undefined, `unexpected install-time lifecycle script: ${hook}`);
  }

  if (mode === 'overrides') {
    assert.equal(pkg.dependencies?.['node-addon-api'], undefined, 'build-only node-addon-api must not be a runtime dependency');
    assert.ok(pkg.devDependencies?.['node-addon-api'], 'node-addon-api must remain available for source builds');
    assert.ok(pkg.devDependencies?.['cmake-js'], 'cmake-js must remain available for source builds');
  }

  const prebuiltRoot = join(packageRoot, 'prebuilt');
  const triplet = `${process.platform}-${process.arch}-node${process.versions.modules}`;
  const hasNativeBinding = existsSync(prebuiltRoot) && readdirSync(prebuiltRoot, { withFileTypes: true }).some(
    (entry) => entry.isDirectory()
      && entry.name.startsWith(`${process.platform}-${process.arch}-node`)
      && existsSync(join(prebuiltRoot, entry.name, 'ghostty_vt_node.node')),
  );

  if (process.platform === 'openharmony') {
    const openharmonyPrebuiltNames = readdirSync(join(packageRoot, 'prebuilt')).filter((name) =>
      name.startsWith('openharmony-arm64-node'),
    );
    assert.equal(openharmonyPrebuiltNames.length, 1, `expected one OpenHarmony prebuilt, got ${openharmonyPrebuiltNames.join(', ')}`);
    openharmonyPrebuiltName = openharmonyPrebuiltNames[0];
    const prebuiltDir = join(packageRoot, 'prebuilt', openharmonyPrebuiltName);
    assert.ok(existsSync(prebuiltDir), 'OpenHarmony prebuilt directory is missing');
    for (const name of ['ghostty_vt_node.node', 'libghostty-vt.so', 'libghostty-vt.so.0', 'libghostty-vt.so.0.1.0']) {
      const file = join(prebuiltDir, name);
      assert.ok(existsSync(file), `missing OpenHarmony native file: ${name}`);
      const stat = lstatSync(file);
      assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${name} must be a regular file`);
      assert.ok(stat.size > 0, `${name} must not be empty`);
      assertAarch64Elf(file);
    }
    const manifest = JSON.parse(readFileSync(join(prebuiltDir, 'manifest.json'), 'utf8'));
    assert.equal(manifest.platform, 'openharmony');
    assert.equal(manifest.arch, 'arm64');
    assert.equal(manifest.apiLevel, 2);
    assert.equal(manifest.release, true);
    assert.deepEqual(manifest.provenance.problems, []);
    assert.equal(manifest.provenance.ghosttySourceClean, true);
    assert.equal(manifest.provenance.zigVersion, '0.15.2');
    assert.ok(manifest.files['ghostty_vt_node.node'], 'manifest must record the native addon');
  }

  if (!hasNativeBinding) {
    assert.throws(
      () => requirePackage(upstream),
      (error) => {
        assert.ok(error instanceof Error, 'loader must throw an Error');
        assert.match(error.message, /Unable to load @adhdev\/ghostty-vt-node native binding/);
        assert.ok(
          error.message.includes(`running triplet "${triplet}"`),
          `loader must report the running triplet ${triplet}: ${error.message}`,
        );
        return true;
      },
    );
    return {
      result: {
        bindingAvailable: false,
        unsupportedTriplet: triplet,
      },
      assets: [],
    };
  }

  const binding = requirePackage(upstream);
  assert.equal(typeof binding.createTerminal, 'function');
  assert.equal(binding.bindingInfo.apiLevel, 2);
  assert.equal(binding.bindingInfo.napiVersion, 8);
  assert.match(binding.bindingInfo.sourceDigest, /^[0-9a-f]{64}$/);
  assert.match(binding.bindingInfo.ghosttyRevision, /^[0-9a-f]{40}$/);
  assert.equal(binding.capabilities.viewport, true);

  if (process.platform === 'openharmony') {
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith(`/prebuilt/${openharmonyPrebuiltName}/ghostty_vt_node.node`)),
      `OpenHarmony loader did not select the packaged addon: ${sharedObjects.join(', ')}`,
    );
    assert.ok(
      sharedObjects.some((file) => new RegExp(`/prebuilt/${openharmonyPrebuiltName}/libghostty-vt\\.so(?:\\.0(?:\\.1\\.0)?)?$`).test(file)),
      `OpenHarmony runtime did not load the bundled libghostty-vt: ${sharedObjects.join(', ')}`,
    );
  }

  const terminal = binding.createTerminal({ cols: 12, rows: 4, scrollback: 100000 });
  try {
    for (const name of ['write', 'resize', 'formatPlainText', 'formatVT', 'getCursorPosition', 'getViewport', 'readRow', 'scrollViewport', 'dispose']) {
      assert.equal(typeof terminal[name], 'function', `missing terminal method: ${name}`);
    }

    terminal.write('old\r\n'.repeat(40) + '> FINAL');
    const view = terminal.getViewport({ includeRows: 'all', cells: true });
    assert.deepEqual(view.scrollbar, { total: 41, offset: 37, len: 4 });
    assert.deepEqual([view.cursorRow, view.cursorCol, view.cursorViewportRow], [3, 7, 3]);
    assert.equal(view.coordinateSpace, 'active');
    assert.equal(view.activeScreen, 'primary');
    assert.equal(view.rows, 4);
    assert.equal(view.cols, 12);
    assert.equal(view.scrollbackRows, 37);
    assert.equal(view.activeOriginRow, 37);
    assert.equal(view.viewportOriginRow, 37);
    assert.equal(view.viewportScrollbackOffset, 0);
    assert.equal(view.lines.length, 4);
    assert.equal(view.lines[view.cursorRow].text, '> FINAL');
    assert.equal(view.lines[view.cursorRow].coordinateSpace, 'active');
    assert.equal(view.lines[0].text, 'old');
    assert.equal(view.lines[0].cells.length, 12);

    terminal.write('Z');
    const marked = terminal.getViewport({ includeRows: 'cursor', cells: true });
    assert.equal(marked.lines[0].text, '> FINALZ');
    assert.equal(marked.lines[0].cells[7].text, 'Z');
    const revision = marked.revision;
    assert.ok(revision > view.revision);
    const activeRow = terminal.readRow(3);
    assert.equal(activeRow.text, '> FINALZ');
    assert.equal(activeRow.row, 3);
    assert.equal(activeRow.coordinateSpace, 'active');
    assert.equal(activeRow.revision, revision);

    terminal.scrollViewport('top');
    const scrolled = terminal.getViewport();
    assert.equal(scrolled.viewportScrollbackOffset, 37);
    assert.equal(scrolled.cursorViewportRow, null);
    assert.equal(terminal.readRow(3).text, '> FINALZ');
    assert.equal(terminal.readRow(3, { space: 'viewport' }).text, 'old');
    assert.throws(
      () => terminal.readRow(3, { expectedRevision: revision }),
      (error) => error && error.code === 'ERR_GHOSTTY_STALE_REVISION',
    );
    assert.throws(
      () => terminal.readRow(99),
      (error) => error && error.code === 'ERR_GHOSTTY_ROW_OUT_OF_RANGE',
    );
    terminal.scrollViewport('bottom');
    assert.equal(terminal.getViewport().viewportScrollbackOffset, 0);

    terminal.write('\x1bc\x1b[?1049hA한e\u0301');
    const alt = terminal.getViewport({ includeRows: 'cursor', cells: true });
    assert.equal(alt.activeScreen, 'alternate');
    assert.equal(alt.lines[0].text, 'A한e\u0301');
    assert.deepEqual(
      alt.lines[0].cells.slice(0, 4).map((cell) => [cell.text, cell.width, cell.wideKind]),
      [
        ['A', 1, 'narrow'],
        ['한', 2, 'wide'],
        ['', 0, 'spacer-tail'],
        ['e\u0301', 1, 'narrow'],
      ],
    );
    assert.equal(terminal.formatPlainText({ trim: true }), 'A한e\u0301');
    assert.equal(typeof terminal.formatVT(), 'string');
    assert.deepEqual(terminal.getCursorPosition(), { col: 4, row: 0 });

    terminal.write(Buffer.from('!'));
    assert.equal(terminal.formatPlainText({ trim: true }), 'A한e\u0301!');
    terminal.resize(20, 5);
    const resized = terminal.getViewport();
    assert.equal(resized.cols, 20);
    assert.equal(resized.rows, 5);

    const detachedGetViewport = terminal.getViewport;
    assert.equal(detachedGetViewport().cols, 20);
    terminal.dispose();
    assert.throws(
      () => terminal.write('x'),
      (error) => error && error.code === 'ERR_GHOSTTY_DISPOSED',
    );
  } finally {
    try {
      terminal.dispose();
    } catch {
      /* already disposed */
    }
  }

  return {
    result: {
      bindingApiLevel: binding.bindingInfo.apiLevel,
      viewportCapability: binding.capabilities.viewport,
      scrollbar: { total: 41, offset: 37, len: 4 },
      alternateScreen: true,
      unicodeCells: 4,
      staleRevisionGuard: true,
      disposedGuard: true,
      resizedCols: 20,
      resizedRows: 5,
      prebuilt: openharmonyPrebuiltName,
    },
    assets: [],
  };
}
