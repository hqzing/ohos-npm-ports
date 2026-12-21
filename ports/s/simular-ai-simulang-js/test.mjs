import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@simular-ai/simulang-js';
const portPackage = '@ohos-npm-ports/simular-ai-simulang-js';
const nativeBinding = 'simulang-js.openharmony-arm64.node';
const bundledFiles = [
  nativeBinding,
  'libsimulang_ohos_compat.so',
  'libssl.so.3',
  'libcrypto.so.3',
  'libasound.so.2',
];

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAAAXNSR0IB2cksfwAAAARnQU1BAACxjwv8YQUAAAAgY0hSTQAAeiYAAICEAAD6AAAAgOgAAHUwAADqYAAAOpgAABdwnLpRPAAAAAlwSFlzAAAuIwAALiMBeKU/dgAAAAd0SU1FB+oCCg0oEshKbfEAAAAMSURBVAjXY/j//z8ABf4C/tzMWecAAAAASUVORK5CYII=';
const TINY_JPEG_BASE64 =
  '/9j/4AAQSkZJRgABAgAAAQABAAD/wAARCAABAAEDAREAAhEBAxEB/9sAQwAGBAUGBQQGBgUGBwcGCAoQCgoJCQoUDg8MEBcUGBgXFBYWGh0lHxobIxwWFiAsICMmJykqKRkfLTAtKDAlKCko/9sAQwEHBwcKCAoTCgoTKBoWGigoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgo/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD6poA//9k=';
const TINY_GIF_BASE64 = 'R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const TINY_WEBP_BASE64 = 'UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=';

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = Buffer.alloc(20);
  const descriptor = openSync(file, 'r');
  try {
    readSync(descriptor, header, 0, header.length, 0);
  } finally {
    closeSync(descriptor);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, `${file} must be a 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  importPackage,
  requirePackage,
  resolvePackage,
  run,
}) {
  const packageRoot = dirname(resolvePackage(upstream));
  const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(manifest.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(manifest.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(manifest.main, 'wrapped.js');
  assert.equal(manifest.bin['simulang-init-claude'], 'bin/init-claude.mjs');

  if (mode === 'overrides') {
    assert.equal(manifest.scripts?.prepare, undefined, 'prepare script must be removed');
    assert.equal(manifest.scripts?.prepublishOnly, undefined, 'prepublishOnly script must be removed');
    for (const file of bundledFiles) {
      assert.ok(manifest.files.includes(file), `package.json files must include ${file}`);
      const fullPath = join(packageRoot, file);
      assert.ok(existsSync(fullPath), `${file} is missing from the installed package`);
      assertAarch64Elf(fullPath);
    }
    for (const [name, range] of Object.entries(manifest.optionalDependencies ?? {})) {
      if (name.startsWith('@simular-ai/simulang-js-')) {
        assert.equal(range, version, `${name} must stay at upstream version ${version}`);
      }
    }
  }

  const cjs = requirePackage(upstream);
  const esm = await importPackage(upstream);
  assert.equal(cjs.__napiBindingTarget, 'native');
  assert.equal(typeof cjs.Image, 'function');
  assert.equal(typeof esm.Image, 'function');
  assert.equal(typeof esm.setPauseHook, 'function');
  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedAddons = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
  assert.ok(loadedAddons.length > 0, 'no native addon was loaded');
  if (mode === 'overrides' && process.platform === 'openharmony') {
    assert.ok(
      loadedAddons.includes(join(packageRoot, nativeBinding)),
      `OpenHarmony loader did not select the bundled binding: ${loadedAddons.join(', ')}`,
    );
  }
  cjs.initLogger(null, 'off');

  let pauseCalls = 0;
  cjs.setPauseHook(() => {
    pauseCalls += 1;
  });
  const keyA = cjs.keyFromString('A');
  assert.equal(pauseCalls, 1);
  assert.equal(cjs.ariaRoleToString(cjs.AriaRole.Button), 'button');
  assert.equal(pauseCalls, 2);
  new cjs.SamplesBuffer(1, 16000, [0, 0.5, -0.5]);
  new cjs.BoundingBox(0, 0, 1, 1);
  assert.equal(pauseCalls, 2, 'constructors must not run the pause hook');
  cjs.setPauseHook(null);
  assert.equal(cjs.keyFromString('a'), keyA);
  assert.equal(pauseCalls, 2, 'clearing the pause hook must stop it from running');

  const box = new cjs.BoundingBox(8, 16, 48, 64);
  assert.equal(box.left, 8);
  assert.equal(box.width, 40);
  assert.equal(box.height, 48);
  assert.deepEqual(box.center(), [28, 40]);
  assert.equal(box.area(), 1920);
  assert.equal(cjs.BoundingBox.fromXywh(8, 16, 40, 48).equals(box), true);
  assert.equal(box.containsPoint(8, 16), true);
  assert.equal(box.containsPoint(48, 64), false);
  assert.equal(box.toString(), '{x: 8, y: 16, width: 40, height: 48}');
  const beside = new cjs.BoundingBox(60, 16, 80, 64);
  assert.equal(box.isLeftOf(beside), true);
  assert.equal(box.shortestDistanceTo(beside), 12);

  const png = cjs.Image.fromBase64(TINY_PNG_BASE64);
  assert.deepEqual(png.dimensions, [1, 1]);
  assert.equal(png.base64(), TINY_PNG_BASE64);
  assert.equal(png.base64DataUrl(), `data:image/png;base64,${TINY_PNG_BASE64}`);
  const pngDataUrl = cjs.Image.fromBase64(`data:image/png;base64,${TINY_PNG_BASE64}`);
  assert.equal(pngDataUrl.base64(), TINY_PNG_BASE64);
  const jpeg = cjs.Image.fromBase64(TINY_JPEG_BASE64);
  assert.match(jpeg.base64DataUrl(), /^data:image\/jpeg;base64,/);
  const gif = cjs.Image.fromBase64(TINY_GIF_BASE64);
  assert.match(gif.base64DataUrl(), /^data:image\/gif;base64,/);
  const beforeDot = gif.base64();
  gif.drawDot(0, 0, 0, 255, 0, 0);
  assert.notEqual(gif.base64(), beforeDot);
  assert.match(gif.base64DataUrl(), /^data:image\/gif;base64,/);
  const webp = cjs.Image.fromBase64(TINY_WEBP_BASE64);
  assert.match(webp.base64DataUrl(), /^data:image\/webp;base64,/);
  const compressed = cjs.Image.fromBase64(TINY_PNG_BASE64);
  compressed.compress(80);
  assert.match(compressed.base64DataUrl(), /^data:image\/jpeg;base64,/);
  assert.throws(() => compressed.compress(0), /greater than 0/);
  assert.throws(() => cjs.Image.fromBase64(''));

  const audio = new cjs.SamplesBuffer(1, 16000, [0, 0.5, -0.5]);
  assert.equal(audio.channels, 1);
  assert.equal(audio.sampleRate, 16000);
  assert.equal(audio.durationMs, 0.1875);
  assert.equal(new cjs.Credentials('token', null, { 'X-Port-Test': '1' }) instanceof cjs.Credentials, true);
  assert.ok(Array.isArray(cjs.DecisionModel.availableAliases()));
  const providerNames = cjs.Provider.all().map((provider) => provider.name);
  assert.ok(providerNames.includes('openrouter'), 'bundled openrouter provider must load');
  const question = cjs.choice('Which team?', { billing: 'Payments', technical: null });
  assert.equal(question.kind, cjs.QuestionKind.Choice);
  assert.equal(question.options.billing, 'Payments');
  assert.equal(cjs.noul('Urgent?').kind, cjs.QuestionKind.Noul);
  const scored = cjs.score('Severity?', ['low', 'high']);
  assert.equal(scored.kind, cjs.QuestionKind.Score);
  assert.deepEqual(scored.levels, ['low', 'high']);

  for (const capability of [cjs.canSee(), cjs.canUseAccessibility(), cjs.canControl()]) {
    if (capability !== null) {
      assert.equal(typeof capability.kind, 'string');
      assert.equal(typeof capability.reason, 'string');
    }
  }

  const machine = cjs.Machine.local();
  const workDir = mkdtempSync(join(tmpdir(), 'simulang-port-'));
  try {
    const file = machine.file(join(workDir, 'sample.txt'), true);
    file.write('hello', false);
    assert.equal(file.read(), 'hello');
    file.write('world', true);
    assert.equal(file.read(), 'hello\nworld');
    assert.equal(file.size(), 11);
    assert.equal(file.name(), 'sample.txt');
    assert.equal(file.extension(), 'txt');
    const copied = file.copyTo(join(workDir, 'copied.txt'));
    assert.equal(copied.read(), 'hello\nworld');

    const directory = machine.dir(join(workDir, 'nested'), true);
    writeFileSync(join(directory.path(), 'inside.txt'), 'inside');
    assert.equal(directory.name(), 'nested');
    assert.equal(directory.listFiles().length, 1);
    const moved = directory.copyTo(join(workDir, 'nested-copy'));
    assert.equal(moved.listFiles().length, 1);
    moved.delete();
    assert.equal(existsSync(join(workDir, 'nested-copy')), false);

    const saved = join(workDir, 'saved.png');
    png.save(saved);
    assert.ok(statSync(saved).size > 0);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  const sai = requirePackage(`${upstream}/sai`);
  assert.equal(typeof sai.click, 'function');
  assert.equal(typeof sai.ground, 'function');
  assert.equal(typeof sai.UnsupportedSaiPrimitiveError, 'function');
  assert.throws(() => sai.respond({ message: 'hello' }), sai.UnsupportedSaiPrimitiveError);
  await assert.rejects(
    async () => sai.generateImage({ prompt: 'a cat' }),
    (error) => error instanceof sai.UnsupportedSaiPrimitiveError && error.primitive === 'generateImage',
  );
  await assert.rejects(
    async () => sai.exec({ command: 'echo hello' }),
    (error) => error instanceof sai.UnsupportedSaiPrimitiveError && error.primitive === 'exec',
  );
  const saiDir = mkdtempSync(join(tmpdir(), 'simulang-port-sai-'));
  try {
    const target = join(saiDir, 'note.txt');
    assert.equal(sai.writeToFile({ path: target, text: 'first', overwrite: true }), target);
    assert.equal(sai.readFile({ path: target }), 'first');
  } finally {
    rmSync(saiDir, { recursive: true, force: true });
  }

  const cliDir = mkdtempSync(join(tmpdir(), 'simulang-port-cli-'));
  try {
    writeFileSync(join(cliDir, 'package.json'), JSON.stringify({ name: 'simulang-cli-test', version: '1.0.0' }));
    const initCli = join(packageRoot, 'bin', 'init-claude.mjs');
    const check = run(process.execPath, [initCli, '--check'], { cwd: cliDir, capture: true });
    assert.match(check.stdout, /would be created/);
    run(process.execPath, [initCli], { cwd: cliDir, capture: true });
    const claudeFile = join(cliDir, 'CLAUDE.md');
    const claudeText = readFileSync(claudeFile, 'utf8');
    assert.match(claudeText, /@simular-ai\/simulang-js:claude-import:begin/);
    assert.match(claudeText, /CLAUDE\.md/);
    const second = run(process.execPath, [initCli], { cwd: cliDir, capture: true });
    assert.match(second.stdout, /already imports the doc/);
  } finally {
    rmSync(cliDir, { recursive: true, force: true });
  }

  return {
    result: {
      nativeLoaded: true,
      nativeTarget: cjs.__napiBindingTarget,
      pauseHook: true,
      boundingBox: true,
      image: true,
      audioBuffer: true,
      providerConfig: true,
      decisionsQuestions: true,
      capabilities: true,
      filesystem: true,
      sai: true,
      cli: true,
    },
    assets: [],
  };
}
