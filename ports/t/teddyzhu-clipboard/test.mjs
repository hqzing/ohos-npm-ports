// @test-platforms: openharmony
// @test-platform-reason: Upstream ships prebuilt bindings only for desktop platforms; this port builds an OpenHarmony arm64 binding backed by the system Pasteboard and UDMF APIs, so functional verification targets OpenHarmony.

import assert from 'node:assert/strict';
import {
  closeSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@teddyzhu/clipboard';
const portPackage = '@ohos-npm-ports/teddyzhu-clipboard';
const nativeBinary = 'clipboard.openharmony-arm64.node';
const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==';
const exportsList = [
  'ClipboardListener',
  'ClipboardManager',
  'clearClipboard',
  'getClipboardBuffer',
  'getClipboardFiles',
  'getClipboardHtml',
  'getClipboardImage',
  'getClipboardImageData',
  'getClipboardImageRaw',
  'getClipboardText',
  'getFullClipboardData',
  'isWaylandClipboardAvailable',
  'setClipboardBuffer',
  'setClipboardContents',
  'setClipboardFiles',
  'setClipboardHtml',
  'setClipboardImage',
  'setClipboardImageRaw',
  'setClipboardText',
];

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitFor(predicate, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(50);
  }
  throw new Error(message);
}

function assertAarch64Elf(binaryPath) {
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = Buffer.alloc(20);
  const fd = openSync(binaryPath, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.ok(header.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])), 'binding must be an ELF file');
  assert.equal(header[4], 2, 'binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
  const binaryBytes = readFileSync(binaryPath);
  for (const symbol of [
    'OH_Pasteboard_Create',
    'OH_Pasteboard_GetData',
    'OH_Pasteboard_SetData',
    'OH_Pasteboard_ClearData',
    'OH_Pasteboard_Subscribe',
    'OH_PasteboardObserver_SetData',
    'OH_UdmfData_Create',
    'OH_UdmfRecord_AddPlainText',
    'OH_UdmfRecord_GetPlainText',
    'OH_UdmfRecord_AddHtml',
    'OH_UdmfRecord_AddFileUri',
    'OH_UdmfRecord_AddArrayBuffer',
    'OH_UdmfRecord_GetArrayBuffer',
    'OH_UdsArrayBuffer_SetData',
  ]) {
    assert.ok(
      binaryBytes.includes(Buffer.from(symbol)),
      `binding must contain the ${symbol} OpenHarmony API name`,
    );
  }
}

export default async function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const binaryPath = join(packageRoot, nativeBinary);

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'index.js');
    assert.equal(pkg.types, 'index.d.ts');
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const file of ['index.js', 'index.d.ts', 'README.zh-CN.md', nativeBinary]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(pkg.publishConfig, undefined, 'upstream publishConfig must be removed');
    assert.equal(pkg.packageManager, undefined, 'unsupported packageManager pin must be removed');
    const optional = pkg.optionalDependencies ?? {};
    assert.ok(Object.keys(optional).length > 0, 'upstream platform optionalDependencies must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.ok(name.startsWith('@teddyzhu/clipboard-'), `unexpected optionalDependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must stay at upstream version ${version}`);
    }
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(loader.includes(`./${nativeBinary}`), 'loader must probe the packaged OpenHarmony binding');
    assertAarch64Elf(binaryPath);
  }

  const workDir = mkdtempSync(join(tmpdir(), 'teddyzhu-clipboard-port-'));
  const previousStore = process.env.TEDDYZHU_CLIPBOARD_FILE;
  process.env.TEDDYZHU_CLIPBOARD_FILE = join(workDir, 'clipboard-store.bin');
  let api;
  let listener;
  try {
    api = requirePackage(upstream);
    for (const name of exportsList) {
      assert.equal(typeof api[name], 'function', `missing export ${name}`);
    }
    if (mode === 'overrides') {
      assert.equal(api.__napiBindingTarget, 'native');
      const projectRequire = createRequire(join(projectDir, 'package.json'));
      const loadedBindings = Object.keys(projectRequire.cache)
        .filter((file) => file.endsWith('.node'))
        .map((file) => realpathSync(file));
      assert.ok(
        loadedBindings.includes(realpathSync(binaryPath)),
        `OpenHarmony loader did not select the packaged binding: ${loadedBindings.join(', ')}`,
      );
    }

    const manager = new api.ClipboardManager();
    assert.equal(api.isWaylandClipboardAvailable(), false);
    api.clearClipboard();
    assert.equal(api.getClipboardText(), '');
    assert.equal(api.getClipboardHtml(), '');
    assert.deepEqual(api.getClipboardFiles(), []);
    assert.deepEqual(manager.getAvailableFormats(), []);
    const emptySnapshot = api.getFullClipboardData();
    assert.deepEqual(emptySnapshot.availableFormats, []);
    assert.equal(emptySnapshot.text, undefined);
    assert.equal(emptySnapshot.image, undefined);

    api.setClipboardText('OpenHarmony clipboard');
    assert.equal(api.getClipboardText(), 'OpenHarmony clipboard');
    assert.equal(manager.getText(), 'OpenHarmony clipboard');
    assert.deepEqual(manager.getAvailableFormats(), ['text']);
    assert.equal(manager.hasFormat('text'), true);
    assert.equal(manager.hasFormat('html'), false);
    assert.throws(() => manager.hasFormat('unknown'), /Unsupported format/);
    manager.setText('你好世界 🌍 émojis');
    assert.equal(manager.getText(), '你好世界 🌍 émojis');
    await manager.setTextAsync('async clipboard text');
    assert.equal(await manager.getTextAsync(), 'async clipboard text');
    api.setClipboardText('');
    assert.equal(api.getClipboardText(), '');

    manager.setHtml('<p>hello OpenHarmony</p>');
    assert.equal(manager.getHtml(), '<p>hello OpenHarmony</p>');
    assert.equal(api.getClipboardText(), '');
    assert.deepEqual(manager.getAvailableFormats(), ['html']);
    manager.setRichText('{\\rtf1 OpenHarmony}');
    assert.equal(manager.getRichText(), '{\\rtf1 OpenHarmony}');
    assert.equal(manager.getHtml(), '');
    assert.deepEqual(manager.getAvailableFormats(), ['rtf']);
    api.setClipboardHtml('<strong>OH</strong>');
    assert.equal(api.getClipboardHtml(), '<strong>OH</strong>');

    api.setClipboardContents({
      text: 'Hello',
      html: '<strong>Hello</strong>',
      rtf: '{\\rtf1 Hello}',
    });
    const snapshot = api.getFullClipboardData();
    assert.deepEqual([...snapshot.availableFormats].sort(), ['html', 'rtf', 'text']);
    assert.equal(snapshot.text, 'Hello');
    assert.equal(snapshot.html, '<strong>Hello</strong>');
    assert.equal(snapshot.rtf, '{\\rtf1 Hello}');
    api.clearClipboard();
    api.setClipboardContents(snapshot);
    const restoredSnapshot = api.getFullClipboardData();
    assert.equal(restoredSnapshot.text, 'Hello');
    assert.equal(restoredSnapshot.html, '<strong>Hello</strong>');
    assert.equal(restoredSnapshot.rtf, '{\\rtf1 Hello}');
    api.setClipboardContents({ text: 'ignoring formats', availableFormats: [] });
    assert.equal(manager.getText(), 'ignoring formats');

    const png = Buffer.from(pngBase64, 'base64');
    api.setClipboardImageRaw(png);
    assert.equal(manager.hasFormat('image'), true);
    assert.equal(manager.hasFormat('text'), false);
    assert.deepEqual(manager.getAvailableFormats(), ['image']);
    const raw = api.getClipboardImageRaw();
    assert.ok(Buffer.isBuffer(raw));
    assert.equal(raw.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    const imageData = api.getClipboardImageData();
    assert.equal(imageData.width, 1);
    assert.equal(imageData.height, 1);
    assert.equal(imageData.size, imageData.data.length);
    assert.equal(imageData.data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    const imageBase64 = api.getClipboardImage();
    assert.equal(imageBase64, raw.toString('base64'));
    assert.equal(Buffer.from(imageBase64, 'base64').toString('hex'), raw.toString('hex'));
    api.setClipboardImage(imageBase64);
    assert.equal(api.getClipboardImage(), imageBase64);
    manager.setImageRaw(png);
    assert.equal(await manager.getImageBase64Async(), imageBase64);
    const asyncImageData = await manager.getImageDataAsync();
    assert.equal(asyncImageData.width, 1);
    assert.equal(asyncImageData.height, 1);
    manager.setImageBase64(imageBase64);
    assert.equal(manager.getImageBase64(), imageBase64);
    assert.equal(manager.getImageRaw().subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.throws(() => manager.setImageBase64('***'), /Invalid base64 data/);
    assert.throws(() => manager.setImageRaw(Buffer.from([1, 2, 3])), /Failed to set image/);

    const fileA = join(workDir, '报告 100% #1.txt');
    const fileB = join(workDir, 'second file.txt');
    writeFileSync(fileA, 'alpha');
    writeFileSync(fileB, 'beta');
    const uris = [pathToFileURL(fileA).href, pathToFileURL(fileB).href];
    manager.setFiles([fileA, fileB]);
    assert.deepEqual(manager.getFiles(), [fileA, fileB]);
    assert.deepEqual(api.getClipboardFiles(), [fileA, fileB]);
    assert.deepEqual(manager.getAvailableFormats(), ['files']);
    assert.equal(manager.hasFormat('files'), true);
    assert.deepEqual(
      manager.getBuffer('text/uri-list').toString('utf8').split(/\r?\n/).filter(Boolean),
      uris,
    );
    api.setClipboardFiles(uris);
    assert.deepEqual(manager.getFiles(), [fileA, fileB]);
    api.setClipboardContents({ files: uris });
    assert.deepEqual(api.getFullClipboardData().files, [fileA, fileB]);
    api.setClipboardContents({ files: [fileA] });
    assert.deepEqual(api.getClipboardFiles(), [fileA]);
    manager.setBuffer('text/uri-list', Buffer.from(`# File list\r\n${uris.join('\r\n')}\r\n`));
    assert.deepEqual(manager.getFiles(), [fileA, fileB]);
    assert.deepEqual(api.getFullClipboardData().files, [fileA, fileB]);
    manager.setText('keep me');
    for (const invalid of [
      'relative.txt',
      'https://example.com/file.txt',
      `${uris[0]}?query=1`,
      `${uris[0]}#fragment`,
    ]) {
      assert.throws(() => manager.setFiles([invalid]), /absolute paths|without queries or fragments/);
      assert.throws(() => api.setClipboardFiles([invalid]), /absolute paths|without queries or fragments/);
      assert.throws(() => manager.setContents({ files: [invalid] }), /absolute paths|without queries or fragments/);
      assert.throws(() => api.setClipboardContents({ files: [invalid] }), /absolute paths|without queries or fragments/);
    }
    assert.equal(manager.getText(), 'keep me');

    const format = 'com.example.custom';
    const customData = Buffer.from([0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x00, 0xff]);
    manager.setBuffer(format, customData);
    assert.deepEqual(manager.getBuffer(format), customData);
    assert.deepEqual(manager.getAvailableFormats(), [format]);
    assert.equal(api.getClipboardText(), '');
    assert.ok(api.getFullClipboardData().availableFormats.includes(format));
    api.setClipboardBuffer('com.example.second', Buffer.from('abc'));
    assert.equal(api.getClipboardBuffer('com.example.second').toString('utf8'), 'abc');
    assert.throws(() => manager.getBuffer('com.example.missing'), /No data found/);
    assert.throws(() => api.getClipboardBuffer('com.example.missing'), /No data found/);
    assert.throws(() => manager.setBuffer('', Buffer.from([1])), /must not be empty/);

    api.setClipboardContents({
      text: 'snapshot text',
      html: '<em>snapshot</em>',
      rtf: '{\\rtf1 snapshot}',
      image: { width: 1, height: 1, size: raw.length, data: raw },
      files: [fileA],
    });
    const fullSnapshot = api.getFullClipboardData();
    assert.equal(fullSnapshot.text, 'snapshot text');
    assert.equal(fullSnapshot.html, '<em>snapshot</em>');
    assert.equal(fullSnapshot.rtf, '{\\rtf1 snapshot}');
    assert.ok(fullSnapshot.image);
    assert.equal(fullSnapshot.image.width, 1);
    assert.deepEqual(fullSnapshot.files, [fileA]);
    api.clearClipboard();
    api.setClipboardContents(fullSnapshot);
    const restoredFull = api.getFullClipboardData();
    assert.equal(restoredFull.text, 'snapshot text');
    assert.equal(restoredFull.html, '<em>snapshot</em>');
    assert.equal(restoredFull.rtf, '{\\rtf1 snapshot}');
    assert.ok(restoredFull.image);
    assert.equal(restoredFull.image.width, 1);
    assert.deepEqual(restoredFull.files, [fileA]);

    api.clearClipboard();
    assert.equal(api.getClipboardText(), '');
    assert.equal(api.getClipboardHtml(), '');
    assert.deepEqual(api.getClipboardFiles(), []);
    assert.deepEqual(manager.getAvailableFormats(), []);
    assert.throws(() => manager.getImageRaw(), /does not contain image data/);
    assert.throws(() => manager.getBuffer(format), /No data found/);

    api.setClipboardText('cross-process parent');
    const childScript = [
      `const api = require(process.env.TEDDYZHU_PACKAGE_DIR);`,
      `const initial = api.getClipboardText();`,
      `api.setClipboardText('cross-process child');`,
      `console.log(JSON.stringify({ initial, after: api.getClipboardText() }));`,
    ].join('\n');
    const child = run(process.execPath, ['-e', childScript], {
      cwd: projectDir,
      capture: true,
      timeout: 30000,
      env: {
        TEDDYZHU_PACKAGE_DIR: packageRoot,
        TEDDYZHU_CLIPBOARD_FILE: process.env.TEDDYZHU_CLIPBOARD_FILE,
      },
    });
    const childResult = JSON.parse(child.stdout.trim());
    assert.equal(childResult.initial, 'cross-process parent');
    assert.equal(childResult.after, 'cross-process child');
    assert.equal(api.getClipboardText(), 'cross-process child');

    manager.setText('watch baseline');
    listener = new api.ClipboardListener();
    assert.equal(listener.isWatching(), false);
    assert.equal(listener.getListenerType(), 'openharmony');
    const events = [];
    listener.watch((data) => {
      events.push(data);
    });
    assert.equal(listener.isWatching(), true);
    await sleep(120);
    for (let index = 0; index < 3; index += 1) {
      await sleep(160);
      manager.setText(`watch ${index}`);
    }
    await waitFor(
      () => events.some((data) => data.text === 'watch 2'),
      5000,
      `watcher observed only ${events.length} clipboard events`,
    );
    const watchEvent = events.find((data) => data.text === 'watch 2');
    assert.ok(watchEvent.availableFormats.includes('text'));
    listener.stop();
    assert.equal(listener.isWatching(), false);
    listener.stop();
    assert.equal(listener.isWatching(), false);
    const eventsAfterStop = events.length;
    await sleep(150);
    manager.setText('after stop');
    await sleep(350);
    assert.equal(events.length, eventsAfterStop, 'watcher callback fired after stop');
    listener.watch(() => {});
    assert.equal(listener.isWatching(), true);
    listener.stop();
    assert.equal(listener.isWatching(), false);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        native: true,
        pasteboardApi: true,
        text: true,
        html: true,
        richText: true,
        image: true,
        files: true,
        customBuffer: true,
        contents: true,
        asyncApi: true,
        clear: true,
        crossProcess: true,
        watcher: true,
      },
      assets: [],
    };
  } finally {
    if (listener) {
      try {
        listener.stop();
      } catch {
        // Cleanup must not hide the original test failure.
      }
    }
    if (api) {
      try {
        api.clearClipboard();
      } catch {
        // Cleanup must not hide the original test failure.
      }
    }
    if (previousStore === undefined) delete process.env.TEDDYZHU_CLIPBOARD_FILE;
    else process.env.TEDDYZHU_CLIPBOARD_FILE = previousStore;
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
