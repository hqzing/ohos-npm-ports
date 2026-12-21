import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = 'formcad';
const portPackage = '@ohos-npm-ports/formcad';
const slotPackage = '@ohos-npm-ports/formcad-openharmony-arm64';
const upstreamTargets = [
  'formcad-linux-x64-gnu',
  'formcad-linux-x64-musl',
  'formcad-linux-arm64-gnu',
  'formcad-linux-arm64-musl',
  'formcad-darwin-arm64',
];

function verifyElf(binary) {
  const stat = lstatSync(binary);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = readFileSync(binary).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
}

function verifyPng(bytes, width, height) {
  const data = new Uint8Array(bytes);
  assert.deepEqual([...data.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  assert.equal(view.getUint32(16), width);
  assert.equal(view.getUint32(20), height);
  assert.ok(data.byteLength > 1000, 'rendered PNG is unexpectedly empty');
}

export default async function test(context) {
  const { projectDir, mode, version, revision, resolvePackage, run } = context;
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const packageRoot = join(projectDir, 'node_modules', ...upstream.split('/'));
  const importInstalled = (relative) => import(pathToFileURL(join(packageRoot, relative)).href);
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.main, './dist/index.js');
  assert.equal(pkg.bin.formcad, 'dist/cli.js');
  for (const name of upstreamTargets) {
    assert.equal(pkg.optionalDependencies?.[name], version, `upstream optional dependency drifted: ${name}`);
  }

  const formcad = await importInstalled('dist/index.js');
  await formcad.init();
  assert.equal(formcad.isInitialized(), true);
  assert.equal(formcad.version(), version);
  const backend = formcad.activeBackend();
  assert.ok(backend === 'native' || backend === 'wasm', `unexpected backend: ${backend}`);

  const nativePackages = await import(pathToFileURL(join(packageRoot, 'dist', 'native-packages.js')).href);
  assert.equal(nativePackages.nativePackageFor('linux', 'arm64', () => false), 'formcad-linux-arm64-gnu');
  assert.equal(nativePackages.nativePackageFor('linux', 'arm64', () => true), 'formcad-linux-arm64-musl');
  assert.equal(nativePackages.nativePackageFor('darwin', 'arm64', () => false), 'formcad-darwin-arm64');
  assert.equal(nativePackages.nativePackageFor('win32', 'x64', () => false), undefined);

  if (mode === 'overrides') {
    assert.equal(
      nativePackages.nativePackageFor('openharmony', 'arm64', () => {
        throw new Error('musl probing must not run for OpenHarmony');
      }),
      slotPackage,
    );
    assert.equal(pkg.optionalDependencies?.[slotPackage], expectedVersion);
  }

  if (mode === 'overrides' && process.platform === 'openharmony') {
    assert.equal(backend, 'native', 'OpenHarmony must load the source-built native slot addon');
    const binary = resolvePackage(slotPackage);
    const slotRoot = dirname(binary);
    const slotManifest = JSON.parse(readFileSync(join(slotRoot, 'package.json'), 'utf8'));
    assert.equal(slotManifest.name, slotPackage);
    assert.equal(slotManifest.version, expectedVersion);
    assert.deepEqual(slotManifest.os, ['openharmony']);
    assert.deepEqual(slotManifest.cpu, ['arm64']);
    assert.equal(slotManifest.main, 'formcad.node');
    assert.ok(slotManifest.files.includes('formcad.node'));
    assert.equal(existsSync(binary), true);
    assert.ok(statSync(binary).size > 0, 'installed OpenHarmony binding is empty');
    verifyElf(binary);
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => realpathSync(file));
    const sharedObjects = (process.report?.getReport?.().sharedObjects ?? [])
      .filter((file) => existsSync(file))
      .map((file) => realpathSync(file));
    const binaryReal = realpathSync(binary);
    assert.ok(
      loaded.includes(binaryReal) || sharedObjects.includes(binaryReal),
      `OpenHarmony loader did not load the slot binding: ${[...loaded, ...sharedObjects].join(', ')}`,
    );
  }

  const schemaModule = await importInstalled('dist/schema.js');
  assert.equal(schemaModule.CAD_RECIPE_SCHEMA_VERSION, 1);
  assert.ok(schemaModule.CAD_RECIPE_SCHEMA.$id);
  const opsModule = await importInstalled('dist/ops.js');
  assert.equal(opsModule.OP_CATALOG.box.family, 'primitive');
  const partsModule = await importInstalled('dist/parts.js');
  assert.equal(typeof partsModule.bearing, 'function');
  const workerModule = await importInstalled('dist/worker.js');
  assert.equal(typeof workerModule.createCadWorkerClient, 'function');
  const mcpModule = await importInstalled('dist/mcp.js');
  assert.equal(typeof mcpModule.createMcpHandler, 'function');

  const beforeCount = formcad.liveSolidCount();
  const part = formcad.withScope(() =>
    formcad.Solid.box(40, 30, 12, { center: [true, true, false] })
      .fillet((e) => e.vertical(), 3)
      .workplane((f) => f.top())
      .hole({ at: [[-10, 0], [10, 0]], size: 'M3', counterbore: true })
      .withName('PortPart')
      .withColor('#2563eb'),
  );
  try {
    assert.equal(part.name, 'PortPart');
    const measured = part.measure();
    assert.equal(measured.isManifold, true);
    assert.equal(part.check('geometry').valid, true);
    assert.ok(measured.volume > 10_000 && measured.volume < 14_400);

    const step = formcad.exportStepAssembly([part], 'port-part.step');
    assert.ok(step.includes('MANIFOLD_SOLID_BREP'));
    const reimported = formcad.importStep(step);
    try {
      assert.equal(reimported.length, 1);
      assert.ok(Math.abs(reimported[0].measure().volume - measured.volume) < 1);
    } finally {
      for (const solid of reimported) solid.dispose();
    }

    const threeMf = formcad.export3mfAssembly([part]);
    assert.equal(threeMf[0], 0x50);
    assert.equal(threeMf[1], 0x4b);
    const glb = formcad.exportGlbAssembly([part]);
    assert.equal(new TextDecoder().decode(glb.slice(0, 4)), 'glTF');
    const svg = formcad.projectFourViewSvg(part, { title: 'PortPart' });
    assert.ok(svg.includes('<svg') && svg.includes('<path'));
    const png = formcad.renderPreviewPng(part, { layout: 'single', width: 320, height: 240 });
    verifyPng(png, 320, 240);
  } finally {
    part.dispose();
  }
  assert.equal(formcad.liveSolidCount(), beforeCount, 'B-Rep handles leaked');

  const recipe = {
    schemaVersion: formcad.CAD_RECIPE_SCHEMA_VERSION,
    name: 'port-plate',
    params: { w: 40, h: 25, t: 6 },
    steps: [
      { op: 'box', id: 'blank', size: ['w', 'h', 't'], center: [true, true, false] },
      { op: 'fillet', id: 'rounded', target: 'blank', edges: 'vertical', radius: 3 },
    ],
    outputs: ['rounded'],
  };
  assert.deepEqual(formcad.validateRecipe(recipe), { valid: true, errors: [] });
  const cache = new formcad.RecipeCache(8);
  try {
    const first = formcad.runRecipe(recipe, { cache });
    try {
      assert.equal(first.outputs.length, 1);
      assert.equal(first.cacheStats.misses, 2);
    } finally {
      first.dispose();
    }
    const second = formcad.runRecipe(recipe, { cache });
    try {
      assert.equal(second.outputs.length, 1);
      assert.equal(second.cacheStats.hits, 2);
      assert.equal(second.cacheStats.misses, 0);
    } finally {
      second.dispose();
    }
  } finally {
    cache.dispose();
  }
  assert.equal(formcad.liveSolidCount(), beforeCount, 'recipe leaked B-Rep handles');

  const cli = join(packageRoot, 'dist', 'cli.js');
  const tempDir = mkdtempSync(join(projectDir, 'formcad-port-'));
  try {
    const schemaOutput = run(process.execPath, [cli, 'schema'], { cwd: projectDir, capture: true });
    const schemaJson = JSON.parse(schemaOutput.stdout);
    assert.equal(schemaJson.$id, formcad.CAD_RECIPE_SCHEMA.$id);

    const recipePath = join(tempDir, 'part.json');
    const stepPath = join(tempDir, 'part.step');
    writeFileSync(recipePath, `${JSON.stringify(recipe)}\n`);
    const validateOutput = run(process.execPath, [cli, 'validate', recipePath], {
      cwd: projectDir,
      capture: true,
    });
    assert.ok(validateOutput.stdout.includes('"valid": true'));
    const buildOutput = run(process.execPath, [cli, 'build', recipePath, '-o', stepPath, '--param', 'w=30'], {
      cwd: projectDir,
      capture: true,
    });
    assert.ok(buildOutput.stdout.includes('Geometry: ok'));
    assert.ok(readFileSync(stepPath, 'utf8').includes('MANIFOLD_SOLID_BREP'));

    const mcpInput = [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    ].join('\n') + '\n';
    const mcpOutput = run(process.execPath, [cli, 'mcp'], {
      cwd: projectDir,
      input: mcpInput,
      capture: true,
    });
    const messages = mcpOutput.stdout
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    assert.equal(messages.length, 2);
    assert.equal(messages[0].id, 1);
    assert.equal(messages[1].id, 2);
    assert.ok(Array.isArray(messages[1].result.tools) && messages[1].result.tools.length >= 10);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      native: backend === 'native',
      solid: true,
      exports: true,
      roundTrip: true,
      render: true,
      recipe: true,
      cache: true,
      cli: true,
      mcp: true,
    },
    assets: [],
  };
}
