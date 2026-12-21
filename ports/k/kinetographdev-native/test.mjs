// @test-platforms: win32,darwin,openharmony
// @test-platform-reason: Upstream 0.4.0 publishes prebuilt bindings only for darwin-arm64, linux-x64-gnu, and win32-x64-msvc; this port adds openharmony-arm64, but the generic Linux consumer job also runs on linux-arm64 where neither the upstream baseline nor this OpenHarmony-only override can load a binding, so functional verification targets the platforms with matching prebuilds.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const upstream = '@kinetographdev/native';
const portPackage = '@ohos-npm-ports/kinetographdev-native';
const nativeBinary = 'kinetograph.openharmony-arm64.node';
const fixtures = fileURLToPath(new URL('./fixtures/', import.meta.url));
const font = 'DMSans-Medium.ttf';

const scene = (extra = {}) =>
  JSON.stringify({
    width: 320,
    height: 180,
    fps: 30,
    durationInFrames: 60,
    fonts: { 'DM Sans': font },
    layers: [
      {
        id: 'card',
        type: 'shape',
        shape: { kind: 'rect', width: 100, height: 50 },
        fill: '#ffffff',
        transform: { x: [{ frame: 0, value: 0 }, { frame: 30, value: 90 }], scale: 2 },
        effects: [{ type: 'dropShadow', x: 0, y: 8, blur: 6, color: '#00000080' }],
      },
      { id: 'title', type: 'text', text: 'hello\nworld', font: 'DM Sans', size: 24, color: '#fff' },
    ],
    ...extra,
  });

const rejects = (fn, code, message) =>
  assert.throws(fn, (error) => {
    assert.ok(error instanceof Error, 'an Error');
    assert.equal(error.code, code, error.message);
    if (message) assert.match(error.message, message);
    return true;
  });

const peak = (samples) => samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0);

export default async function test({
  requirePackage,
  importPackage,
  resolvePackage,
  projectDir,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');
  assert.ok(existsSync(join(packageDir, 'index.js')));
  assert.ok(existsSync(join(packageDir, 'index.d.ts')));
  assert.ok(existsSync(join(packageDir, 'NOTICE')));

  const loader = readFileSync(join(packageDir, 'index.js'), 'utf8');
  assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must have an OpenHarmony branch');
  assert.ok(loader.includes(`require('./${nativeBinary}')`), 'loader must probe the packaged OpenHarmony binding');
  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    const binaryPath = join(packageDir, nativeBinary);
    assert.ok(existsSync(binaryPath), 'OpenHarmony binding is missing');
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
    assert.ok(readFileSync(binaryPath).includes(Buffer.from('napi_register_module_v1')), 'N-API registration symbol is missing');
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      assert.ok(name.startsWith('@kinetographdev/native-'), `unexpected optional dependency ${name}`);
      assert.equal(range, version, `optional dependency ${name} drifted from upstream version`);
    }
  }

  const api = requirePackage(upstream);
  for (const name of [
    'MatteToken', 'Renderer', 'VideoWriter', 'decodeAudio', 'domComputedStyle', 'domIslandEdits',
    'domLayoutBoxes', 'finishDomIsland', 'getCanvasPixels', 'inspect', 'layoutDom', 'layoutText',
    'matteVideo', 'mattingSupport', 'modelUnsupported', 'parseRange', 'probeMedia', 'probeStreams',
    'putCanvasPixels', 'readCanvasPicture', 'releaseCanvasPixels', 'renderCanvas', 'renderDomIsland',
    'resolveExport', 'rgbaToYuv', 'sceneUnknownKeys', 'setFfmpegPath', 'startDomIsland', 'takeProfile',
    'track', 'validateScene', 'version', 'webglBackend', 'webglCompressedFormats', 'webglReleaseThread',
  ]) {
    assert.ok(api[name] !== undefined, `missing public export ${name}`);
  }
  assert.match(api.version(), /^\d+\.\d+\.\d+/);

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
    assert.equal(requirePackage(join(packageDir, nativeBinary)), api);
    const h264 = api.resolveExport('out.mp4');
    assert.equal(h264.codec, 'h264');
    assert.equal(h264.encoder, 'libopenh264');
    assert.equal(h264.container, 'mp4');
    const prores = api.resolveExport('out.mov', { codec: 'prores' });
    assert.equal(prores.codec, 'prores');
    assert.equal(prores.encoder, 'prores_ks');
    assert.equal(prores.container, 'mov');
    const gif = api.resolveExport('out.gif');
    assert.equal(gif.codec, 'gif');
    assert.equal(gif.encoder, 'gif');
    assert.equal(gif.container, 'gif');
  }

  const info = api.validateScene(scene(), fixtures);
  assert.deepEqual(
    [info.width, info.height, info.fps, info.durationInFrames],
    [320, 180, 30, 60],
  );
  assert.ok(info.margin > 0, 'drop shadow should expand the frame margin');
  rejects(() => api.validateScene('{ nope', fixtures), 'SCENE_INVALID', /invalid scene/);
  rejects(() => api.validateScene(scene({ width: 0 }), fixtures), 'SCENE_INVALID', /width and height/);
  rejects(
    () => api.validateScene(scene({ fonts: { 'DM Sans': 'missing.ttf' } }), fixtures),
    'IO',
    /missing\.ttf/,
  );
  const dataUrl =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==';
  assert.equal(
    api.validateScene(
      JSON.stringify({ width: 8, height: 8, fps: 30, durationInFrames: 1, layers: [{ id: 'p', type: 'image', src: dataUrl, width: 8, height: 8 }] }),
      fixtures,
    ).width,
    8,
  );
  rejects(
    () => api.validateScene(JSON.stringify({
      width: 8, height: 8, fps: 30, durationInFrames: 1,
      layers: [{ id: 'a', type: 'group', children: [] }, { id: 'a', type: 'group', children: [] }],
    }), fixtures),
    'SCENE_INVALID',
    /duplicate layer id "a"/,
  );

  const parsedScene = JSON.parse(scene());
  parsedScene.layers[0].opacty = 0.5;
  parsedScene.layers[0].effects[0].blurr = 2;
  assert.deepEqual(api.sceneUnknownKeys(JSON.stringify(parsedScene)), ['layers[0].effects[0].blurr', 'layers[0].opacty']);
  assert.deepEqual(api.sceneUnknownKeys(scene()), []);

  const inspected = JSON.parse(api.inspect(scene(), 15, fixtures));
  assert.equal(inspected.frame, 15);
  assert.equal(inspected.durationInFrames, 60);
  assert.deepEqual(inspected.layers.map((layer) => [layer.id, layer.type]), [['card', 'shape'], ['title', 'text']]);
  assert.equal(inspected.layers[0].transform.x, 45);
  assert.deepEqual(inspected.layers[0].matrix, [2, 0, 0, 2, 45, 0]);
  assert.deepEqual(inspected.layers[0].box, { x: 0, y: 0, width: 100, height: 50 });
  assert.deepEqual(inspected.layers[0].effects, ['dropShadow']);
  assert.deepEqual(inspected.layers[1].text.lines.map((line) => line.text), ['hello', 'world']);
  rejects(() => api.inspect(scene(), 60, fixtures), 'FRAME_OUT_OF_RANGE', /frame 60 is out of range/);
  rejects(() => api.inspect(scene(), -1, fixtures), 'INVALID_ARG', /frame must be/);
  rejects(() => api.inspect(scene(), 1.5, fixtures), 'INVALID_ARG', /frame must be/);

  const request = { text: 'Hello\nwörld', font: 'DM Sans', size: 32, fonts: { 'DM Sans': font }, baseDir: fixtures };
  const layout = api.layoutText(request);
  assert.equal(layout.lines.length, 2);
  assert.deepEqual(layout.glyphs.map((glyph) => glyph.charIndex), [0, 1, 2, 3, 4, 6, 7, 8, 9, 10]);
  assert.ok(layout.glyphs[0].advance > 0 && layout.width > 0 && layout.height > 0);
  assert.deepEqual(api.layoutText(request), layout);
  const wrapped = api.layoutText({ ...request, text: 'alpha beta gamma', maxWidth: 150 });
  assert.ok(wrapped.lines.length > 1 && wrapped.width <= 150);
  const centred = api.layoutText({ ...request, text: 'hi', maxWidth: 300, align: 'center' });
  const left = api.layoutText({ ...request, text: 'hi', maxWidth: 300 });
  assert.ok(centred.glyphs[0].x > left.glyphs[0].x + 100);
  rejects(() => api.layoutText({ ...request, size: 0 }), 'INVALID_ARG', /size/);
  rejects(() => api.layoutText({ ...request, align: 'justify' }), 'INVALID_ARG', /align/);
  rejects(() => api.layoutText({ ...request, font: 'Other' }), 'INVALID_ARG', /"Other"/);

  assert.deepEqual(api.parseRange('10..40', 90), [10, 39]);
  assert.deepEqual(api.parseRange('10..=40', 90), [10, 40]);
  assert.deepEqual(api.parseRange('..30', 90), [0, 29]);
  assert.deepEqual(api.parseRange('60..', 90), [60, 89]);
  rejects(() => api.parseRange('10', 90), 'INVALID_ARG', /should look like/);
  rejects(() => api.parseRange('80..91', 90), 'INVALID_ARG', /runs past the scene/);

  const clip = api.probeMedia('clip.mp4', fixtures);
  assert.equal(clip.kind, 'video');
  assert.deepEqual([clip.width, clip.height], [64, 36]);
  assert.equal(clip.fps, 24);
  assert.equal(clip.frames, 48);
  assert.ok(Math.abs(clip.durationInSeconds - 2) < 1e-3);
  assert.equal(clip.hasAudio, false);
  assert.equal(clip.videoCodec, 'h264');
  const gif = api.probeMedia('spinner.gif', fixtures);
  assert.equal(gif.kind, 'gif');
  assert.deepEqual([gif.width, gif.height], [32, 24]);
  assert.equal(gif.frames, 5);
  assert.ok(Math.abs(gif.durationInSeconds - 0.5) < 1e-9);
  const webm = api.probeMedia('offset.webm', fixtures);
  assert.equal(webm.videoCodec, 'vp9');
  assert.ok(!webm.frames);
  assert.ok(Math.abs(webm.durationInSeconds - 1.2) < 0.05);
  rejects(() => api.probeMedia('nope.mp4', fixtures), 'IO', /nope\.mp4/);
  rejects(() => api.probeMedia('tone-mono.wav', fixtures), 'INVALID_ARG', /no video stream/);

  const streams = api.probeStreams('with-audio.mp4', fixtures);
  assert.match(streams.format, /mp4/);
  assert.ok(streams.durationInSeconds > 0.9 && streams.durationInSeconds < 1.1);
  assert.deepEqual(streams.streams.map((stream) => [stream.kind, stream.codec]), [['video', 'h264'], ['audio', 'aac']]);
  const wavStreams = api.probeStreams('tone-mono.wav', fixtures);
  assert.equal(wavStreams.format, 'wav');
  assert.deepEqual([wavStreams.streams[0].kind, wavStreams.streams[0].channels], ['audio', 1]);
  rejects(() => api.probeStreams('nope.mp4', fixtures), 'IO', /nope\.mp4/);

  const scans = api.scanStreams('clip.mp4', fixtures);
  assert.equal(scans.length, 1);
  assert.equal(scans[0].packets, 48);
  assert.ok(scans[0].bytes > 0);
  assert.ok(scans[0].keyframes.length >= 1);

  const mono = api.decodeAudio('tone-mono.wav', 48000, fixtures);
  assert.equal(mono.sampleRate, 48000);
  assert.equal(mono.channels.length, 1);
  assert.ok(mono.channels[0] instanceof Float32Array);
  assert.ok(Math.abs(mono.channels[0].length - 12000) <= 16);
  assert.ok(peak(mono.channels[0]) > 0.1 && peak(mono.channels[0]) <= 1.01);
  assert.equal(api.decodeAudio('tone-mono.wav', 8000, fixtures).channels[0].length, 2000);
  const stereo = api.decodeAudio('with-audio.mp4', 44100, fixtures);
  assert.equal(stereo.channels.length, 2);
  assert.ok(Math.abs(stereo.channels[0].length - 44100) <= 2048);
  assert.ok(peak(stereo.channels[0]) > 0.1 && peak(stereo.channels[1]) > 0.1);
  assert.equal(api.decodeAudio('clip.mp4', 48000, fixtures), null);
  rejects(() => api.decodeAudio('nope.wav', 48000, fixtures), 'IO', /nope\.wav/);
  rejects(() => api.decodeAudio('tone-mono.wav', 0, fixtures), 'INVALID_ARG', /sampleRate/);

  const domRequest = JSON.stringify({
    root: {
      style: { display: 'flex', flexDirection: 'column', padding: [10, 10, 10, 10], height: 300, boxSizing: 'border-box' },
      children: [{ style: { height: 40, margin: [0, 'auto', 0, 'auto'], width: { percent: 50 } } }, { style: { flexGrow: 1 } }],
    },
    available: { width: 400, height: 300 },
    fonts: { 'DM Sans': font },
    baseDir: fixtures,
  });
  const box = JSON.parse(api.layoutDom(domRequest));
  assert.deepEqual([box.x, box.y, box.width, box.height], [0, 0, 400, 300]);
  assert.deepEqual([box.children[0].x, box.children[0].y, box.children[0].width, box.children[0].height], [105, 10, 190, 40]);
  assert.equal(box.children[1].height, 240);
  rejects(() => api.layoutDom('{ nope'), 'INVALID_ARG', /layoutDom request/);

  const island = (root) =>
    JSON.stringify({
      root,
      viewport: { width: 400, height: 300 },
      fonts: { 'DM Sans': font },
      baseDir: fixtures,
      time: 0,
      path: '$0',
    });
  const el = (tag, path, style = '', children = [], attrs = {}) => ({ kind: 'element', tag, path, attrs, style, children });
  const boxes = JSON.parse(api.domLayoutBoxes(island(el('div', '$0', 'display: flex; gap: 10px; padding: 5px', [
    el('div', '$0.0', 'width: 100px; height: 40px; transform: translate(7px, 3px) scale(2); transform-origin: 0 0'),
    el('div', '$0.1', 'flex: 1; height: 20px'),
  ]))));
  assert.deepEqual(boxes['$0.0'].rect, { x: 12, y: 8, width: 200, height: 80 });
  assert.deepEqual([boxes['$0.1'].x, boxes['$0.1'].width], [115, 280]);
  const styles = api.domComputedStyle(
    island(el('div', '$0', 'width: 50%; font-size: 20px; color: red; transform: translate(10px, 5px)')),
    '$0',
    ['width', 'fontSize', 'color', 'transform', 'nonsense'],
  );
  assert.deepEqual(styles, ['200px', '20px', 'rgb(255, 0, 0)', 'matrix(1, 0, 0, 1, 10, 5)', '']);
  const islandOutput = JSON.parse(api.renderDomIsland(island(el('div', '$0'))));
  assert.ok(Array.isArray(islandOutput.layers));
  assert.ok(Array.isArray(islandOutput.unsupported));
  const sameIsland = island(el('div', '$0', '', [], { class: 'missing' }));
  assert.equal(api.renderDomIsland(sameIsland), api.renderDomIsland(sameIsland));
  assert.equal(api.domIslandEdits(), 1);
  rejects(() => api.renderDomIsland('{ nope'), 'INVALID_ARG', /renderDomIsland request/);
  rejects(() => api.domLayoutBoxes('{}'), 'INVALID_ARG', /domLayoutBoxes request/);

  const matting = api.mattingSupport();
  assert.equal(typeof matting.available, 'boolean');
  assert.ok(['coreml', 'directml', 'cuda', 'webgpu', 'cpu'].includes(matting.backend));
  await assert.rejects(
    api.matteVideo({
      input: join(fixtures, 'clip.mp4'),
      modelPath: join(fixtures, 'DMSans-Medium.ttf'),
      model: 'rvm',
      foreground: join(projectDir, 'never-written.webm'),
    }),
    /unknown model "rvm"/,
  );
  const token = new api.MatteToken();
  assert.equal(token.cancelled, false);
  token.cancel();
  assert.equal(token.cancelled, true);

  const esm = await importPackage(upstream);
  const esmApi = esm.default ?? esm;
  assert.equal(typeof esmApi.version, 'function');
  assert.equal(esmApi.version(), api.version());

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeLoader: true,
      scene: [info.width, info.height, info.margin > 0],
      inspectedFrame: inspected.frame,
      textLines: layout.lines.length,
      textGlyphs: layout.glyphs.length,
      range: api.parseRange('10..=40', 90),
      media: [clip.videoCodec, webm.videoCodec, gif.frames],
      streams: streams.streams.length,
      scanPackets: scans[0].packets,
      audio: [mono.channels.length, stereo.channels.length],
      dom: [box.width, box.children[0].width],
      island: islandOutput.layers.length,
      mattingBackend: matting.backend,
      esm: true,
    },
    assets: [],
  };
}
