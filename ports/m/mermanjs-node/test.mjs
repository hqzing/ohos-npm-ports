import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';

const upstream = '@mermanjs/node';
const portPackage = '@ohos-npm-ports/mermanjs-node';
const slotPackage = '@ohos-npm-ports/mermanjs-node-openharmony-arm64';
const nativeBinary = 'merman.node';

function assertAarch64Elf(binaryPath) {
  const header = readFileSync(binaryPath).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding is not ELF');
  assert.equal(header[4], 2, 'binding is not 64-bit ELF');
  assert.equal(header[5], 1, 'binding is not little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding is not AArch64 ELF');
}

export default async function test({
  importPackage,
  requirePackage,
  resolvePackage,
  projectDir,
  mode,
  version,
  revision,
}) {
  const packageRoot = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.equal(
      pkg.optionalDependencies[slotPackage],
      `${version}-${revision}`,
      'OpenHarmony platform slot dependency must track the normalized port version',
    );
    for (const platform of [
      'darwin-arm64',
      'darwin-x64',
      'linux-arm64-gnu',
      'linux-arm64-musl',
      'linux-x64-gnu',
      'linux-x64-musl',
      'win32-x64-msvc',
    ]) {
      const name = `${upstream}-${platform}`;
      assert.equal(pkg.optionalDependencies[name], version, `${name} drifted`);
    }
    assert.equal(existsSync(join(packageRoot, nativeBinary)), false,
      'main loader package must not bundle the native binding');
  }

  const module = await importPackage(upstream);
  assert.equal(typeof module.createNodeEngine, 'function');
  assert.equal(typeof module.MermanEngine, 'function');
  for (const errorName of [
    'MermanDisposedError',
    'MermanError',
    'MermanInvalidTransportError',
    'MermanLifecycleError',
    'MermanMissingPlatformPackageError',
    'MermanNativeLoadError',
    'MermanOperationError',
    'MermanQueueSaturatedError',
    'MermanUnsupportedTargetError',
  ]) {
    assert.equal(typeof module[errorName], 'function', `missing error export ${errorName}`);
  }

  const slotBinding = process.platform === 'openharmony'
    ? requirePackage(slotPackage)
    : null;
  let nativeSlotLoaded = false;
  if (process.platform === 'openharmony') {
    assert.equal(mode, 'overrides');
    const slotEntry = resolvePackage(slotPackage);
    assert.equal(basename(slotEntry), nativeBinary, 'slot main must be the native addon');
    const slotRoot = dirname(slotEntry);
    const slotManifest = JSON.parse(readFileSync(join(slotRoot, 'package.json'), 'utf8'));
    assert.equal(slotManifest.name, slotPackage);
    assert.equal(slotManifest.version, `${version}-${revision}`);
    assert.deepEqual(slotManifest.os, ['openharmony']);
    assert.deepEqual(slotManifest.cpu, ['arm64']);
    assert.equal(slotManifest.main, nativeBinary);
    assert.ok(slotManifest.files.includes(nativeBinary));
    assert.ok(slotManifest.files.includes('THIRD_PARTY_NOTICES.md'));
    const binaryPath = join(slotRoot, nativeBinary);
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
    assertAarch64Elf(binaryPath);
    const bytes = readFileSync(binaryPath);
    assert.ok(bytes.includes(Buffer.from('napi_register_module_v1')),
      'N-API registration symbol is missing');
    const identity = JSON.parse(slotBinding.transportIdentityJson());
    assert.equal(identity.package_version, version);
    assert.equal(identity.transport_kind, 'napi');
    const loaded = Object.keys(createRequire(join(projectDir, 'package.json')).cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => realpathSync(file));
    assert.ok(
      loaded.includes(realpathSync(binaryPath)),
      `OpenHarmony loader did not select ${binaryPath}: ${loaded.join(', ')}`,
    );
    assert.ok(statSync(binaryPath).size > 0);
    nativeSlotLoaded = true;
  }

  const source = 'flowchart LR\nA[你好] -->|Notify| B[End]';
  const engine = await module.createNodeEngine({ eagerInit: true });
  const result = {};
  try {
    const catalog = engine.runtimeCatalog;
    assert.equal(catalog.package_version, version);
    assert.equal(catalog.transport_api_version, 3);
    for (const capability of [
      'svg',
      'draw-list',
      'layout-cytoscape',
      'layout-dagre',
      'layout-elk',
      'layout-shoal',
      'math',
      'parity-svg',
      'rough-svg',
    ]) {
      assert.ok(catalog.capabilities.capability_ids.includes(capability), `missing capability ${capability}`);
    }
    result.capabilities = catalog.capabilities.capability_ids.length;
    engine.warmup();

    const svg = await engine.renderSvg(source);
    assert.match(svg, /^<svg\b/);
    assert.match(svg, /<\/svg>\s*$/);
    assert.match(svg, /你好/);
    assert.equal(engine.renderSvgSync(source), svg);
    assert.deepEqual(engine.renderSvgBufferSync(source), Buffer.from(svg));
    result.svgBytes = svg.length;

    const diagramId = 'ohos-port-diagram';
    const withId = image => image.includes(`id="${diagramId}"`);
    assert.ok(withId(engine.renderSvgSync(source, { diagramId })));
    assert.equal(await engine.renderSvg(source, { diagramId }), engine.renderSvgSync(source, { diagramId }));

    const compactSource = [
      '---',
      'config:',
      '  look: classic',
      '  htmlLabels: false',
      '  flowchart:',
      '    htmlLabels: false',
      '    curve: linear',
      '---',
      'flowchart LR',
      'A[你好] -->|Notify| B[End]',
    ].join('\n');
    const compactOptions = {
      diagramId: 'preview',
      layout: { backend: 'shoal' },
      svg: { profile: 'compact' },
    };
    const compactParity = engine.renderSvgSync(compactSource);
    const compact = engine.renderSvgSync(compactSource, compactOptions);
    assert.ok(compact.includes('id="preview"'));
    assert.ok(compact.length < compactParity.length);
    assert.equal(await engine.renderSvg(compactSource, compactOptions), compact);
    result.compact = true;

    const resvgSafe = await engine.renderSvg(source, {
      optionsJson: JSON.stringify({ svg: { pipeline: 'resvg-safe' } }),
    });
    assert.match(resvgSafe, /^<svg\b/);
    result.resvgSafe = true;

    const math = await engine.executeOperation({
      operationId: 'svg',
      source: 'flowchart LR\nA["$$x^2$$"]',
      optionsJson: JSON.stringify({ site_config: { htmlLabels: true } }),
    });
    assert.match(math.data, /^<svg\b/);
    assert.ok(!math.data.includes('$$'), 'formula delimiters must be rendered');
    result.math = true;

    const themeCatalog = engine.themeCatalog();
    assert.equal(themeCatalog.schema_version, 2);
    assert.equal(themeCatalog.presets.length, 21);
    const exportedTheme = await engine.exportThemePreset(themeCatalog.presets[0].id);
    assert.equal(exportedTheme.schema_version, 2);
    assert.equal(exportedTheme.id, themeCatalog.presets[0].id);
    result.themePresets = themeCatalog.presets.length;

    const drawListSource = [
      '---',
      'config:',
      '  layout: dagre',
      '  look: classic',
      '  htmlLabels: false',
      '  flowchart:',
      '    htmlLabels: false',
      '    curve: linear',
      '---',
      'flowchart LR',
      'Alpha --> Beta',
    ].join('\n');
    const drawList = JSON.parse(engine.drawListJsonSync(drawListSource));
    assert.equal(drawList.schemaVersion, 1);
    assert.ok(Array.isArray(drawList.markers));
    result.drawList = true;

    const prepared = engine.prepare(source);
    try {
      assert.equal(prepared.renderSvgSync(), svg);
      assert.deepEqual(prepared.renderSvgBufferSync(), Buffer.from(svg));
    } finally {
      prepared.dispose();
    }
    result.prepared = true;

    const batch = engine.renderBatchSync([{ source }, { source: compactSource, options: compactOptions }]);
    assert.deepEqual(batch, [{ ok: true, svg }, { ok: true, svg: compact }]);
    result.batch = true;

    assert.throws(
      () => engine.renderSvgSync(source, { timeoutMs: 0 }),
      error => error instanceof module.MermanOperationError &&
        error.code === 'MERMAN_CANCELLED' &&
        error.cancellationDetails?.reason === 'deadline_exceeded',
    );
    result.cancellation = true;

    const marker = 'ohos-icon-registry-marker';
    const scoped = await module.createNodeEngine({
      iconPacks: [{
        json: JSON.stringify({
          prefix: 'original',
          icons: { rocket: { body: `<path data-icon="${marker}" d="M0 0H16V16H0z"/>` } },
        }),
        registrationName: 'fleet',
      }],
    });
    try {
      const iconSvg = await scoped.renderSvg(
        'flowchart TD\nA@{ icon: "fleet:rocket", label: "Launch" }',
        { optionsJson: JSON.stringify({ site_config: { htmlLabels: false } }) },
      );
      assert.ok(iconSvg.includes(`data-icon="${marker}"`));
    } finally {
      await scoped.dispose();
    }
    result.iconRegistry = true;

    await engine.dispose();
    await engine.dispose();
    assert.throws(() => engine.renderSvgSync(source), module.MermanDisposedError);
    await assert.rejects(engine.renderSvg(source), module.MermanDisposedError);
    result.dispose = true;
  } finally {
    await engine.dispose();
  }

  return {
    result: {
      ...result,
      nativeSlotLoaded,
    },
    assets: [],
  };
}
