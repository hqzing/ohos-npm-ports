import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@lottiefiles/dotlottie-io';
const portPackage = '@ohos-npm-ports/lottiefiles-dotlottie-io';
const nativeBinary = 'release/node/dotlottie-io.openharmony-arm64.node';

const minimalLottie = (name) => ({
  v: '5.9.0',
  fr: 60,
  ip: 0,
  op: 60,
  w: 100,
  h: 100,
  nm: name,
  layers: [],
});
const MINIMAL_LOTTIE = Buffer.from(JSON.stringify(minimalLottie('Minimal')));
const THEME = Buffer.from(JSON.stringify({ rules: [] }));
const STATE_MACHINE = Buffer.from(
  JSON.stringify({
    initial: 'main',
    states: [{ name: 'main', animation: 'hero', type: 'PlaybackState', transitions: [] }],
  }),
);
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const FONT = Buffer.from('OpenHarmony test font bytes');
const MP3 = Buffer.from([0xff, 0xfb, 0x90, 0x64, 0x00, 0x00, 0x00, 0x00]);
const EMBEDDED_IMAGE_LOTTIE = Buffer.from(
  JSON.stringify({
    ...minimalLottie('Embedded Image'),
    assets: [
      {
        id: 'image_0',
        w: 1,
        h: 1,
        u: '',
        p: `data:image/png;base64,${PNG.toString('base64')}`,
        e: 1,
      },
    ],
  }),
);
const EMBEDDED_FONT_LOTTIE = Buffer.from(
  JSON.stringify({
    ...minimalLottie('Embedded Font'),
    fonts: {
      list: [
        {
          fName: 'TestFont',
          fFamily: 'TestFamily',
          fStyle: 'Regular',
          fPath: `data:font/ttf;base64,${FONT.toString('base64')}`,
          origin: 0,
        },
      ],
    },
  }),
);

function makePackage(api, id, lottie = MINIMAL_LOTTIE) {
  const builder = new api.DotLottieBuilder();
  builder.addAnimation(id, lottie);
  return builder.build();
}

export default async function test({
  projectDir,
  requirePackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const entryPath = resolvePackage(upstream);
  const packageDir = dirname(dirname(dirname(entryPath)));
  const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'release/node/index.js');
    assert.equal(pkg.exports['.'].require, './release/node/index.js');
    assert.equal(pkg.exports['.'].import, './release/node/index.js');
    assert.equal(pkg.exports['./web'].import, './release/browser/dotlottie-io.browser.mjs');
    assert.equal(pkg.exports['./dotlottie-io.wasm'], './release/browser/dotlottie-io.wasm');
    assert.ok(Array.isArray(pkg.files), 'files must be an array');
    assert.ok(pkg.files.includes('release/node/'), 'release/node must be published');
    assert.ok(pkg.files.includes(nativeBinary), 'the OpenHarmony binding must be published');
    assert.ok(pkg.files.includes('release/browser/dotlottie-io.*'), 'the browser bundle must be published');
    assert.ok(pkg.files.includes('release/browser/web.d.ts'), 'web types must be published');
    assert.equal(pkg.packageManager, undefined, 'packageManager must not require Yarn 4');
    for (const script of ['prepublishOnly', 'prepare', 'preversion', 'version']) {
      assert.equal(Object.hasOwn(pkg.scripts ?? {}, script), false, `${script} must be removed`);
    }
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 9, 'desktop optional dependencies must remain intact');
    for (const [name, range] of Object.entries(optional)) {
      assert.ok(name.startsWith('@lottiefiles/dotlottie-io-'), `unexpected optional dependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must keep the upstream version`);
    }
    const bindingPath = join(packageDir, nativeBinary);
    assert.ok(existsSync(bindingPath), 'installed port package is missing the OpenHarmony binding');
    const stat = lstatSync(bindingPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = readFileSync(bindingPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
    assert.equal(header[4], 2, 'binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'binding must be little-endian ELF');
    assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
  }

  const api = requirePackage(upstream);
  for (const name of [
    'DotLottie',
    'DotLottieBuilder',
    'DotLottieMerger',
    'DotLottieReader',
    'MergeStrategy',
  ]) {
    assert.ok(api[name], `missing public export ${name}`);
  }
  assert.equal(api.MergeStrategy.Rename, 'Rename');
  assert.equal(api.MergeStrategy.Skip, 'Skip');
  assert.equal(api.MergeStrategy.Fail, 'Fail');

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  const builder = new api.DotLottieBuilder();
  builder.version('2');
  builder.generator('ohos-port-test');
  builder.initialAnimation('hero');
  builder.addAnimation('hero', JSON.stringify(minimalLottie('Hero')), {
    name: 'Hero Animation',
    initialTheme: 'dark',
    background: '#ff0000',
    themes: ['dark'],
  });
  builder.addAnimation('second', MINIMAL_LOTTIE);
  builder.addTheme('dark', 'Dark Theme', THEME);
  builder.addStateMachine('interactive', 'Interactive', STATE_MACHINE);
  builder.addImage('logo.png', PNG);
  builder.addFont('font.ttf', FONT);
  builder.addAudio('click.mp3', MP3);
  builder.mergeStrategy(api.MergeStrategy.Fail);
  const built = builder.build();

  assert.deepEqual(built.animationIds(), ['hero', 'second']);
  assert.deepEqual(built.themeIds(), ['dark']);
  assert.deepEqual(built.stateMachineIds(), ['interactive']);
  assert.deepEqual(built.imageFilenames(), ['logo.png']);
  assert.deepEqual(built.fontFilenames(), ['font.ttf']);
  assert.deepEqual(built.audioFilenames(), ['click.mp3']);
  assert.ok(built.getImage('logo.png').equals(PNG));
  assert.ok(built.getFont('font.ttf').equals(FONT));
  assert.ok(built.getAudio('click.mp3').equals(MP3));
  assert.equal(built.getInitialAnimationId(), 'hero');
  assert.equal(JSON.parse(built.getInitialAnimation()).v, '5.9.0');
  assert.deepEqual(built.animationsUsingTheme('dark'), ['hero']);
  assert.deepEqual(built.animationsUsingTheme('missing'), []);
  assert.deepEqual(built.animationsUsedByStateMachine('interactive'), ['hero']);
  assert.deepEqual(built.animationsUsedByStateMachine('missing'), []);
  assert.deepEqual(built.assetReferences('hero'), { images: [], fonts: [], audio: [] });
  assert.equal(built.getAnimationJson('missing'), null);
  assert.equal(built.getThemeJson('missing'), null);
  assert.equal(built.getStateMachineJson('missing'), null);
  assert.equal(JSON.parse(built.getInitialAnimation()).nm, 'Hero');

  const manifest = JSON.parse(built.getManifestJson());
  assert.equal(manifest.version, '2');
  assert.equal(manifest.generator, 'ohos-port-test');
  assert.equal(manifest.initial.animation, 'hero');
  assert.deepEqual(
    manifest.animations.map((entry) => entry.id),
    ['hero', 'second'],
  );
  assert.equal(manifest.animations[0].name, 'Hero Animation');
  assert.equal(manifest.animations[0].initialTheme, 'dark');
  assert.equal(manifest.animations[0].background, '#ff0000');
  assert.deepEqual(manifest.animations[0].themes, ['dark']);
  assert.equal(JSON.parse(built.getAnimationJson('hero')).v, '5.9.0');
  assert.ok(Array.isArray(JSON.parse(built.getThemeJson('dark')).rules));
  assert.equal(JSON.parse(built.getStateMachineJson('interactive')).initial, 'main');

  const mutated = api.DotLottie.fromBytes(built.toBytes());
  mutated.addAnimation('embedded-image', EMBEDDED_IMAGE_LOTTIE);
  mutated.addAnimation('embedded-font', EMBEDDED_FONT_LOTTIE);
  assert.deepEqual(mutated.animationIds(), ['hero', 'second', 'embedded-image', 'embedded-font']);
  assert.ok(mutated.getImage('image_0.png').equals(PNG), 'embedded PNG was not extracted');
  assert.ok(
    mutated.getFont('TestFamily-Regular.ttf').equals(FONT),
    'embedded font was not extracted',
  );
  assert.deepEqual(mutated.assetReferences('embedded-image').images, ['image_0.png']);
  assert.deepEqual(mutated.assetReferences('embedded-font').fonts, ['TestFamily-Regular.ttf']);
  assert.deepEqual(mutated.animationsUsingAsset('image_0.png'), ['embedded-image']);
  assert.deepEqual(mutated.animationsUsingAsset('TestFamily-Regular.ttf'), ['embedded-font']);
  assert.deepEqual(mutated.animationsUsingAsset('missing.png'), []);
  assert.equal(mutated.addImage('logo.png', PNG), 'logo_1.png');
  assert.ok(mutated.getImage('logo_1.png').equals(PNG));
  assert.equal(mutated.addAudio('click.mp3', MP3), 'click_1.mp3');
  assert.ok(mutated.getAudio('click_1.mp3').equals(MP3));
  assert.throws(() => mutated.addAudio('bad.wav', MP3), /mp3/i);
  assert.equal(mutated.addFont('font.ttf', FONT), 'font_1.ttf');
  assert.ok(mutated.getFont('font_1.ttf').equals(FONT));
  mutated.addTheme('air', 'Air Theme', THEME);
  assert.deepEqual(mutated.themeIds(), ['dark', 'air']);
  mutated.removeTheme('air');
  assert.deepEqual(mutated.themeIds(), ['dark']);
  mutated.addStateMachine('sm', null, STATE_MACHINE);
  assert.deepEqual(mutated.stateMachineIds(), ['interactive', 'sm']);
  mutated.removeStateMachine('sm');
  assert.deepEqual(mutated.stateMachineIds(), ['interactive']);
  mutated.removeAnimation('second');
  assert.deepEqual(mutated.animationIds(), ['hero', 'embedded-image', 'embedded-font']);
  assert.throws(() => mutated.removeAnimation('missing'));
  mutated.setInitial('embedded-image', null);
  assert.equal(mutated.getInitialAnimationId(), 'embedded-image');
  mutated.setInitial(null, 'interactive');
  assert.equal(mutated.getInitialAnimationId(), null);
  assert.equal(JSON.parse(mutated.getManifestJson()).initial.stateMachine, 'interactive');
  mutated.setInitial(null, null);
  assert.equal(JSON.parse(mutated.getManifestJson()).initial, undefined);
  assert.equal(mutated.getInitialAnimation(), null);

  const encrypted = mutated.toBytes('port-secret');
  assert.ok(encrypted.length > 0);
  const decrypted = api.DotLottie.fromBytes(encrypted, 'port-secret');
  assert.deepEqual(decrypted.animationIds(), mutated.animationIds());
  assert.ok(decrypted.getImage('image_0.png').equals(PNG));
  assert.throws(() => api.DotLottie.fromBytes(encrypted), /password/i);
  assert.throws(() => api.DotLottie.fromBytes(encrypted, 'wrong-secret'), /password/i);
  const encryptedReader = api.DotLottieReader.fromBytes(encrypted, 'port-secret');
  assert.deepEqual(encryptedReader.animationIds(), mutated.animationIds());
  assert.throws(() => api.DotLottieReader.fromBytes(encrypted), /password/i);

  const mergedRename = new api.DotLottieMerger().merge(makePackage(api, 'hero'), [
    makePackage(api, 'hero'),
  ]);
  assert.deepEqual(mergedRename.animationIds(), ['hero', 'hero_1']);
  const mergedSkip = new api.DotLottieMerger(api.MergeStrategy.Skip).merge(
    makePackage(api, 'hero'),
    [makePackage(api, 'hero')],
  );
  assert.equal(mergedSkip.animationIds().length, 1);
  assert.throws(
    () =>
      new api.DotLottieMerger(api.MergeStrategy.Fail).merge(makePackage(api, 'hero'), [
        makePackage(api, 'hero'),
      ]),
  );
  const mergedDisjoint = new api.DotLottieMerger(api.MergeStrategy.Fail).merge(
    makePackage(api, 'hero'),
    [makePackage(api, 'outro')],
  );
  assert.deepEqual(mergedDisjoint.animationIds(), ['hero', 'outro']);

  const serialized = mutated.toBytes();
  const reader = api.DotLottieReader.fromBytes(serialized);
  assert.deepEqual(reader.animationIds(), mutated.animationIds());
  assert.deepEqual(reader.themeIds(), ['dark']);
  assert.deepEqual(reader.stateMachineIds(), ['interactive']);
  assert.equal(JSON.parse(reader.getManifestJson()).version, '2');
  assert.equal(JSON.parse(reader.getAnimationJson('hero')).v, '5.9.0');
  assert.ok(Array.isArray(JSON.parse(reader.getThemeJson('dark')).rules));
  assert.equal(JSON.parse(reader.getStateMachineJson('interactive')).initial, 'main');
  assert.equal(reader.getAnimationJson('missing'), null);
  assert.equal(reader.getThemeJson('missing'), null);
  assert.equal(reader.getStateMachineJson('missing'), null);
  assert.ok(reader.getImage('image_0.png').equals(PNG));
  assert.equal(reader.getImage('missing.png'), null);
  assert.ok(reader.getFont('TestFamily-Regular.ttf').equals(FONT));
  assert.equal(reader.getFont('missing.ttf'), null);
  assert.ok(reader.getAudio('click.mp3').equals(MP3));
  assert.equal(reader.getAudio('missing.mp3'), null);
  assert.deepEqual(reader.animationsUsingTheme('dark'), ['hero']);
  assert.deepEqual(reader.animationsUsedByStateMachine('interactive'), ['hero']);
  assert.deepEqual(reader.animationsUsedByStateMachine('missing'), []);
  assert.deepEqual(reader.assetReferences('embedded-image').images, ['image_0.png']);
  assert.deepEqual(reader.animationsUsingAsset('image_0.png'), ['embedded-image']);
  assert.equal(reader.getInitialAnimationId(), null);
  assert.equal(reader.getInitialAnimation(), null);

  const temporary = mkdtempSync(join(tmpdir(), 'dotlottie-port-'));
  try {
    const file = join(temporary, 'package.lottie');
    writeFileSync(file, serialized);
    const loaded = api.DotLottie.fromFile(file);
    assert.deepEqual(loaded.animationIds(), mutated.animationIds());
    assert.ok(loaded.getImage('image_0.png').equals(PNG));
    const fromFileReader = api.DotLottieReader.fromBytes(serialized);
    const fileReader = api.DotLottieReader.open(file);
    assert.deepEqual(fileReader.animationIds(), fromFileReader.animationIds());
    assert.deepEqual(fileReader.getImage('image_0.png'), fromFileReader.getImage('image_0.png'));
    const encryptedFile = join(temporary, 'encrypted.lottie');
    writeFileSync(encryptedFile, encrypted);
    assert.deepEqual(
      api.DotLottie.fromFile(encryptedFile, 'port-secret').animationIds(),
      mutated.animationIds(),
    );
    assert.equal(
      api.DotLottieReader.open(encryptedFile, 'port-secret').getAnimationJson('hero'),
      fromFileReader.getAnimationJson('hero'),
    );
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }

  const browserModule = join(packageDir, 'release/browser/dotlottie-io.browser.mjs');
  const browserWasm = join(packageDir, 'release/browser/dotlottie-io.wasm');
  assert.ok(existsSync(browserModule), 'browser ESM bundle is missing');
  assert.ok(existsSync(browserWasm), 'browser WASM binary is missing');
  const web = await import(pathToFileURL(browserModule).href);
  assert.equal(typeof web.init, 'function');
  const wasm = await web.init(readFileSync(browserWasm));
  const webBuilder = new wasm.DotLottieBuilder();
  webBuilder.addAnimation('web', JSON.stringify(minimalLottie('Web')));
  webBuilder.addTheme('web-dark', null, JSON.stringify({ rules: [] }));
  const webPackage = webBuilder.build();
  assert.deepEqual(webPackage.animationIds(), ['web']);
  const webBytes = webPackage.toBytes();
  const webLoaded = wasm.DotLottie.fromBytes(webBytes);
  assert.deepEqual(webLoaded.animationIds(), ['web']);
  const webReader = wasm.DotLottieReader.fromBytes(webBytes);
  assert.equal(JSON.parse(webReader.getManifestJson()).version, '2');
  assert.equal(JSON.parse(webReader.getThemeJson('web-dark')).rules.length, 0);
  const webMerged = new wasm.DotLottieMerger(wasm.MergeStrategy.Skip).merge(
    webLoaded.clone(),
    [webLoaded.clone()],
  );
  assert.deepEqual(webMerged.animationIds(), ['web']);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      native: true,
      exports: true,
      builder: true,
      mutation: true,
      embeddedAssets: true,
      encryption: true,
      merge: {
        rename: mergedRename.animationIds(),
        skipCount: mergedSkip.animationIds().length,
        failRejected: true,
        disjoint: mergedDisjoint.animationIds(),
      },
      reader: true,
      fileIo: true,
      webWasm: true,
    },
    assets: [],
  };
}
