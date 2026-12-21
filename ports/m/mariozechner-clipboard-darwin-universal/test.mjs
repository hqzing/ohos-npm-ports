// @test-platforms: openharmony
// @test-platform-reason: Upstream ships only a macOS universal N-API binary and marks the package darwin-only; this port replaces it with a source-built OpenHarmony arm64 binding backed by the Pasteboard and UDMF APIs, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@mariozechner/clipboard-darwin-universal';
const portPackage = '@ohos-npm-ports/mariozechner-clipboard-darwin-universal';
const nativeBinary = 'clipboard.openharmony-arm64.node';
const legacyBinary = 'clipboard.darwin-universal.node';
const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAX+XDSwAAAABJRU5ErkJggg==';
const exportsList = [
  'availableFormats',
  'callThreadsafeFunction',
  'clear',
  'getHtml',
  'getImageBase64',
  'getImageBinary',
  'getRtf',
  'getText',
  'hasHtml',
  'hasImage',
  'hasRtf',
  'hasText',
  'setHtml',
  'setImageBase64',
  'setImageBinary',
  'setRtf',
  'setText',
  'watch',
];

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
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding is not ELF');
  assert.equal(header[4], 2, 'binding is not 64-bit ELF');
  assert.equal(header[5], 1, 'binding is not little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding is not AArch64 ELF');
  const binaryBytes = readFileSync(binaryPath);
  for (const symbol of ['OH_Pasteboard_SetData', 'OH_UdmfData_Create', 'OH_Pasteboard_Subscribe']) {
    assert.ok(
      binaryBytes.includes(Buffer.from(symbol)),
      `binding does not contain the ${symbol} Pasteboard API name`,
    );
  }
}

export default async function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);
  const binaryPath = join(packageRoot, nativeBinary);

  if (mode === 'overrides') {
    assert.equal(pkg.main, nativeBinary);
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.license, 'MIT');
    assert.equal(pkg.engines?.node, '>= 10');
    assert.ok(Array.isArray(pkg.files), 'published files must be an array');
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.ok(!pkg.files.includes(legacyBinary), 'macOS universal binary must not be published');
    assert.equal(existsSync(join(packageRoot, legacyBinary)), false, 'macOS universal binary must not be installed');
    assertAarch64Elf(binaryPath);
  }

  const workDir = mkdtempSync(join(tmpdir(), 'mariozechner-clipboard-port-'));
  const previousStore = process.env.MARIOZECHNER_CLIPBOARD_FILE;
  process.env.MARIOZECHNER_CLIPBOARD_FILE = join(workDir, 'clipboard-store.bin');
  let api;
  try {
    api = requirePackage(upstream);
    assert.deepEqual(Object.keys(api).sort(), exportsList);
    if (mode === 'overrides') {
      const projectRequire = createRequire(join(projectDir, 'package.json'));
      const loadedBindings = Object.keys(projectRequire.cache)
        .filter((file) => file.endsWith('.node'))
        .map((file) => realpathSync(file));
      assert.ok(
        loadedBindings.includes(realpathSync(binaryPath)),
        `OpenHarmony binding was not loaded: ${loadedBindings.join(', ')}`,
      );
    }

    await api.clear();
    assert.equal(api.hasText(), false);
    assert.equal(api.hasHtml(), false);
    assert.equal(api.hasRtf(), false);
    assert.equal(api.hasImage(), false);
    assert.deepEqual(api.availableFormats(), []);

    await api.setText('OpenHarmony clipboard');
    assert.equal(api.hasText(), true);
    assert.equal(await api.getText(), 'OpenHarmony clipboard');
    assert.ok(api.availableFormats().includes('text/plain'));
    await api.setText('你好世界 🌍 émojis');
    assert.equal(await api.getText(), '你好世界 🌍 émojis');
    await api.setText('');
    assert.equal(await api.getText(), '');
    assert.equal(await api.getHtml(), '');

    await api.setHtml('<p>hello OpenHarmony</p>');
    assert.equal(api.hasHtml(), true);
    assert.equal(api.hasText(), false);
    assert.equal(await api.getHtml(), '<p>hello OpenHarmony</p>');
    assert.ok(api.availableFormats().includes('text/html'));

    await api.setRtf('{\\rtf1 OpenHarmony}');
    assert.equal(api.hasRtf(), true);
    assert.equal(api.hasHtml(), false);
    assert.equal(await api.getRtf(), '{\\rtf1 OpenHarmony}');
    assert.ok(api.availableFormats().includes('text/rtf'));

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
    assert.ok(api.availableFormats().includes('image/png'));
    await assert.rejects(() => api.setImageBase64('***'));
    await assert.rejects(() => api.setImageBinary([1, 2, 3]));

    await api.setText('clear me');
    assert.equal(api.hasText(), true);
    await api.clear();
    for (const name of ['hasText', 'hasHtml', 'hasRtf', 'hasImage']) {
      assert.equal(api[name](), false, `${name} must be false after clear`);
    }
    assert.deepEqual(api.availableFormats(), []);
    assert.equal(await api.getText(), '');
    await assert.rejects(() => api.getImageBinary());

    await api.setText('cross-process parent');
    const childScript = [
      `const api = require(process.env.MARIOZECHNER_PACKAGE_DIR);`,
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
      env: { MARIOZECHNER_PACKAGE_DIR: packageRoot },
    });
    const childResult = JSON.parse(child.stdout.trim());
    assert.equal(childResult.initialText, 'cross-process parent');
    assert.equal(childResult.setOk, true);
    assert.equal(childResult.hasText, true);
    assert.equal(await api.getText(), 'cross-process child');

    const threadValues = await new Promise((resolve, reject) => {
      const seen = [];
      const timer = setTimeout(() => reject(new Error('callThreadsafeFunction timed out')), 5000);
      api.callThreadsafeFunction((error, value) => {
        if (error) {
          clearTimeout(timer);
          reject(error);
          return;
        }
        seen.push(value);
        if (seen.length === 10) {
          clearTimeout(timer);
          resolve(seen);
        }
      });
    });
    assert.deepEqual(threadValues.sort((left, right) => left - right), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

    await api.setText('watch baseline');
    const watchStarted = Date.now();
    api.watch();
    const watchElapsed = Date.now() - watchStarted;
    assert.ok(watchElapsed >= 4000 && watchElapsed < 15000, `watch returned after ${watchElapsed}ms`);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        native: true,
        pasteboardApi: true,
        exports: exportsList.length,
        text: true,
        html: true,
        rtf: true,
        image: true,
        clear: true,
        crossProcess: true,
        threadsafeFunction: true,
        watch: true,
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
    if (previousStore === undefined) delete process.env.MARIOZECHNER_CLIPBOARD_FILE;
    else process.env.MARIOZECHNER_CLIPBOARD_FILE = previousStore;
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
