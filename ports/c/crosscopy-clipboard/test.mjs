// @test-platforms: openharmony
// @test-platform-reason: Upstream ships prebuilt native bindings only for desktop platforms; this port supplies a source-built OpenHarmony arm64 binding backed by the Pasteboard API, so functional verification targets OpenHarmony.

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
import { join } from 'node:path';

const upstream = '@crosscopy/clipboard';
const portPackage = '@ohos-npm-ports/crosscopy-clipboard';
const nativeBinary = 'clipboard.openharmony-arm64.node';
const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==';
const exportsList = [
  'ClipboardWatcherJs',
  'availableFormats',
  'clear',
  'getBuffer',
  'getFiles',
  'getHtml',
  'getImageBase64',
  'getImageBinary',
  'getRtf',
  'getText',
  'hasFiles',
  'hasHtml',
  'hasImage',
  'hasRtf',
  'hasText',
  'setBuffer',
  'setFiles',
  'setHtml',
  'setImageBase64',
  'setImageBinary',
  'setRtf',
  'setText',
  'startWatch',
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

export default async function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = join(manifestPath, '..');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const file of ['index.js', 'index.d.ts', nativeBinary]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(pkg.publishConfig, undefined, 'upstream publishConfig must be removed');
    assert.equal(pkg.packageManager, undefined, 'unsupported packageManager pin must be removed');
    const optional = pkg.optionalDependencies ?? {};
    assert.ok(Object.keys(optional).length > 0, 'upstream platform optionalDependencies must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.ok(name.startsWith('@crosscopy/clipboard-'), `unexpected optionalDependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must stay at upstream version ${version}`);
    }
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(loader.includes(`./${nativeBinary}`), 'loader must probe the packaged OpenHarmony binding');
    const binaryPath = join(packageRoot, nativeBinary);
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
    for (const symbol of ['OH_Pasteboard_SetData', 'OH_UdmfData_Create', 'OH_Pasteboard_Subscribe']) {
      assert.ok(binaryBytes.includes(symbol), `binding must contain the ${symbol} Pasteboard API name`);
    }
  }

  let api;
  const workDir = mkdtempSync(join(tmpdir(), 'crosscopy-clipboard-port-'));
  const previousStore = process.env.CROSSCOPY_CLIPBOARD_FILE;
  process.env.CROSSCOPY_CLIPBOARD_FILE = join(workDir, 'clipboard-store.bin');
  try {
    api = requirePackage(upstream);
    for (const name of exportsList) {
      assert.equal(typeof api[name], 'function', `missing export ${name}`);
    }
    if (mode === 'overrides') {
      const projectRequire = createRequire(join(projectDir, 'package.json'));
      const loadedBindings = Object.keys(projectRequire.cache)
        .filter((file) => file.endsWith('.node'))
        .map((file) => realpathSync(file));
      const expected = realpathSync(join(packageRoot, nativeBinary));
      assert.ok(
        loadedBindings.includes(expected),
        `OpenHarmony loader did not select the packaged binding: ${loadedBindings.join(', ')}`,
      );
    }

    await api.clear();
    assert.equal(api.hasText(), false);
    assert.deepEqual(api.availableFormats(), []);

    await api.setText('OpenHarmony clipboard');
    assert.equal(api.hasText(), true);
    assert.equal(await api.getText(), 'OpenHarmony clipboard');
    assert.ok(api.availableFormats().includes('text/plain'));
    await api.setText('你好世界 🌍 émojis');
    assert.equal(await api.getText(), '你好世界 🌍 émojis');
    await api.setText('');
    assert.equal(await api.getText(), '');

    await api.setHtml('<p>hello</p>');
    assert.equal(api.hasHtml(), true);
    assert.equal(api.hasText(), false);
    assert.match(await api.getHtml(), /hello/);
    assert.ok(api.availableFormats().includes('text/html'));

    await api.setRtf('{\\rtf1 hello}');
    assert.equal(api.hasRtf(), true);
    assert.equal(api.hasHtml(), false);
    assert.equal(await api.getRtf(), '{\\rtf1 hello}');

    const png = Buffer.from(pngBase64, 'base64');
    await api.setImageBinary(Array.from(png));
    assert.equal(api.hasImage(), true);
    assert.equal(api.hasText(), false);
    const imageBinary = Buffer.from(await api.getImageBinary());
    assert.equal(imageBinary.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    const encodedImage = await api.getImageBase64();
    assert.equal(encodedImage.includes('='), false);
    assert.equal(encodedImage, imageBinary.toString('base64').replace(/=+$/, ''));
    await api.setImageBase64(encodedImage);
    assert.equal(api.hasImage(), true);
    await assert.rejects(() => api.setImageBase64('***'));
    await assert.rejects(() => api.setImageBinary([1, 2, 3]));

    const fileA = join(workDir, 'alpha.txt');
    const fileB = join(workDir, 'beta.txt');
    writeFileSync(fileA, 'alpha');
    writeFileSync(fileB, 'beta');
    await api.setFiles([fileA, fileB]);
    assert.equal(api.hasFiles(), true);
    assert.equal(api.hasImage(), false);
    assert.deepEqual(await api.getFiles(), [`file://${fileA}`, `file://${fileB}`]);
    await api.setFiles([`file://${fileA}`]);
    assert.deepEqual(await api.getFiles(), [`file://${fileA}`]);

    const format = 'com.ava.test-format';
    const customData = [0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x00, 0xff];
    await api.setBuffer(format, customData);
    assert.equal(api.hasFiles(), false);
    assert.equal(api.hasText(), false);
    assert.deepEqual(Array.from(await api.getBuffer(format)), customData);
    assert.ok(api.availableFormats().includes(format));
    await api.setBuffer(format, []);
    assert.deepEqual(Array.from(await api.getBuffer(format)), []);
    await assert.rejects(() => api.getBuffer('com.ava.missing'));
    await assert.rejects(() => api.setBuffer('', [1]));

    await api.setText('clear me');
    assert.equal(api.hasText(), true);
    await api.clear();
    for (const name of ['hasText', 'hasHtml', 'hasRtf', 'hasImage', 'hasFiles']) {
      assert.equal(api[name](), false, `${name} must be false after clear`);
    }
    assert.deepEqual(api.availableFormats(), []);
    assert.equal(await api.getText(), '');
    assert.deepEqual(await api.getFiles(), []);
    await assert.rejects(() => api.getBuffer(format));

    await api.setText('cross-process parent');
    const childScript = [
      `const api = require(process.env.CROSSCOPY_PACKAGE_DIR);`,
      '(async () => {',
      '  const initialText = await api.getText();',
      `  await api.setText('cross-process child');`,
      '  console.log(JSON.stringify({ initialText, setOk: true, hasText: api.hasText() }));',
      '})().catch((error) => { console.error(error); process.exit(1); });',
    ].join('\n');
    const child = run(process.execPath, ['-e', childScript], {
      cwd: projectDir,
      capture: true,
      timeout: 30000,
      env: { CROSSCOPY_PACKAGE_DIR: packageRoot },
    });
    const childResult = JSON.parse(child.stdout.trim());
    assert.equal(childResult.initialText, 'cross-process parent');
    assert.equal(childResult.setOk, true);
    assert.equal(childResult.hasText, true);
    assert.equal(await api.getText(), 'cross-process child');

    await api.setText('watch baseline');
    let callbacks = 0;
    const watcher = api.startWatch(() => {
      callbacks += 1;
    });
    assert.equal(watcher.isRunning, true);
    await sleep(120);
    for (let index = 0; index < 3; index += 1) {
      await sleep(180);
      await api.setText(`watch ${index}`);
    }
    await waitFor(() => callbacks >= 2, 4000, `watcher observed only ${callbacks} clipboard changes`);
    watcher.stop();
    assert.equal(watcher.isRunning, false);
    watcher.stop();
    assert.equal(watcher.isRunning, false);
    const stoppedAt = callbacks;
    await sleep(150);
    await api.setText('after stop');
    await sleep(350);
    assert.equal(callbacks, stoppedAt, 'watcher callback fired after stop');

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        native: true,
        pasteboardApi: true,
        text: true,
        html: true,
        rtf: true,
        image: true,
        files: true,
        customBuffer: true,
        clear: true,
        crossProcess: true,
        watcher: true,
      },
      assets: [],
    };
  } finally {
    if (api) {
      try {
        await api.clear();
      } catch {
        // Cleanup must not hide the original test failure.
      }
    }
    if (previousStore === undefined) delete process.env.CROSSCOPY_CLIPBOARD_FILE;
    else process.env.CROSSCOPY_CLIPBOARD_FILE = previousStore;
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
