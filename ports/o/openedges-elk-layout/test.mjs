import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@openedges/elk-layout';
const portPackage = '@ohos-npm-ports/openedges-elk-layout';

function assertFiniteBox(node, label) {
  for (const field of ['x', 'y', 'width', 'height']) {
    assert.ok(Number.isFinite(node[field]), `${label}.${field} must be finite`);
  }
}

function assertSeparated(a, b, label) {
  assert.ok(
    b.x >= a.x + a.width || b.x + b.width <= a.x || b.y >= a.y + a.height || b.y + b.height <= a.y,
    `${label} nodes overlap: ${JSON.stringify([a, b])}`,
  );
}

function richGraph() {
  return {
    id: 'root',
    children: [
      {
        id: 'parent',
        width: 120,
        height: 100,
        layoutOptions: { 'elk.algorithm': 'layered' },
        labels: [{ id: 'parent-label', text: 'Parent', width: 40, height: 10 }],
        children: [
          {
            id: 'child1',
            width: 30,
            height: 20,
            ports: [{ id: 'p1', width: 6, height: 6, layoutOptions: { 'elk.port.side': 'EAST' } }],
          },
          {
            id: 'child2',
            width: 30,
            height: 20,
            ports: [{ id: 'p2', width: 6, height: 6 }],
          },
        ],
        edges: [{ id: 'inner', sources: ['child1'], targets: ['child2'] }],
      },
      { id: 'sibling', width: 40, height: 30 },
    ],
    edges: [{ id: 'outer', sources: ['parent'], targets: ['sibling'] }],
  };
}

function largeGraph() {
  return {
    id: 'root',
    children: Array.from({ length: 30 }, (_, index) => ({
      id: `n${index}`,
      width: 20 + (index % 5),
      height: 20,
    })),
    edges: Array.from({ length: 29 }, (_, index) => ({
      id: `e${index}`,
      sources: [`n${index}`],
      targets: [`n${index + 1}`],
    })),
  };
}

async function exercise(ELKClass, { workerUrl } = {}) {
  const elk = new ELKClass({ defaultLayoutOptions: {} });
  const rich = await elk.layout(richGraph());
  assert.equal(rich.id, 'root');
  const parent = rich.children.find((node) => node.id === 'parent');
  const sibling = rich.children.find((node) => node.id === 'sibling');
  assert.ok(parent && sibling, 'rich layout must keep top-level children');
  assertFiniteBox(parent, 'parent');
  assertFiniteBox(sibling, 'sibling');
  assertSeparated(parent, sibling, 'top-level');
  assert.ok(parent.children.length === 2, 'nested children must be preserved');
  for (const node of parent.children) assertFiniteBox(node, node.id);
  assertSeparated(parent.children[0], parent.children[1], 'nested');
  assert.ok(parent.ports === undefined || parent.ports.length === 0);
  assert.equal(parent.children[0].ports[0].id, 'p1');
  assert.ok(parent.edges[0].sections.length >= 1, 'nested edge must have a route section');
  assert.ok(rich.edges[0].sections.length >= 1, 'outer edge must have a route section');
  assert.equal(parent.labels[0].text, 'Parent');
  assertFiniteBox(parent.labels[0], 'parent-label');

  const large = await elk.layout(largeGraph());
  assert.equal(large.children.length, 30);
  assert.equal(large.edges.length, 29);
  for (const node of large.children) assertFiniteBox(node, node.id);
  for (let index = 1; index < large.children.length; index += 1) {
    const previous = large.children[index - 1];
    const current = large.children[index];
    assert.ok(
      current.x > previous.x || current.y > previous.y,
      `chain nodes ${previous.id} and ${current.id} were not separated`,
    );
  }
  assert.ok(large.children[29].x > large.children[0].x, 'layered chain must progress horizontally');

  const stress = await elk.layout(
    {
      id: 'stress-root',
      children: [
        { id: 's1', width: 20, height: 20 },
        { id: 's2', width: 20, height: 20 },
      ],
    },
    { layoutOptions: { 'elk.algorithm': 'stress' } },
  );
  assert.equal(stress.children.length, 2);
  for (const node of stress.children) assertFiniteBox(node, node.id);
  assertSeparated(stress.children[0], stress.children[1], 'stress');

  const algorithms = await elk.knownLayoutAlgorithms();
  for (const id of [
    'org.eclipse.elk.layered',
    'org.eclipse.elk.stress',
    'org.eclipse.elk.mrtree',
    'org.eclipse.elk.rectpacking',
  ]) {
    assert.ok(algorithms.some((entry) => entry.id === id), `missing algorithm ${id}`);
  }
  const options = await elk.knownLayoutOptions();
  assert.ok(options.some((entry) => entry.id === 'org.eclipse.elk.algorithm'), 'missing elk.algorithm option');
  const categories = await elk.knownLayoutCategories();
  assert.ok(categories.length > 0, 'layout categories must not be empty');

  await assert.rejects(() => elk.layout(null), /Missing mandatory parameter 'graph'/);
  await assert.rejects(
    () =>
      elk.layout({
        id: 'bad',
        layoutOptions: { 'elk.algorithm': 'missing.algorithm' },
        children: [{ id: 'bad-child', width: 10, height: 10 }],
      }),
    Error,
  );
  const recovered = await elk.layout({
    id: 'recovered',
    layoutOptions: { 'elk.algorithm': 'layered' },
    children: [
      { id: 'r1', width: 10, height: 10 },
      { id: 'r2', width: 10, height: 10 },
    ],
    edges: [{ id: 're', sources: ['r1'], targets: ['r2'] }],
  });
  assert.equal(recovered.children.length, 2);
  for (const node of recovered.children) assertFiniteBox(node, node.id);
  assertSeparated(recovered.children[0], recovered.children[1], 'recovered');

  let workerLayout = null;
  if (workerUrl) {
    const workerElk = new ELKClass({ workerUrl });
    try {
      const worked = await workerElk.layout({
        id: 'worker-root',
        layoutOptions: { 'elk.algorithm': 'layered' },
        children: [
          { id: 'w1', width: 20, height: 20 },
          { id: 'w2', width: 20, height: 20 },
        ],
        edges: [{ id: 'we', sources: ['w1'], targets: ['w2'] }],
      });
      assert.equal(worked.id, 'worker-root');
      assertSeparated(worked.children[0], worked.children[1], 'worker');
      const workerAlgorithms = await workerElk.knownLayoutAlgorithms();
      assert.ok(workerAlgorithms.some((entry) => entry.id === 'org.eclipse.elk.layered'));
      workerLayout = true;
    } finally {
      workerElk.terminateWorker();
    }
  }

  return { rich: true, large: true, stress: true, metadata: true, errorRecovery: true, worker: workerLayout };
}

export default async function test({ requirePackage, importPackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'js/index.js');
  assert.equal(pkg.browser, 'js/index.browser.js');
  assert.equal(pkg.types, 'typings/elk-api.d.ts');
  assert.equal(pkg.exports['.'].default, './js/index.js');
  assert.equal(pkg.exports['.'].require.default, './js/index.js');
  assert.equal(pkg.exports['./js/elk-worker.js'].default, './js/elk-worker.js');
  assert.equal(pkg.exports['./package.json'], './package.json');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('js/'));
  assert.ok(pkg.files.includes('dist/wasm-node/'), 'Node.js WASM backend must be published');
  assert.ok(pkg.files.includes('dist/wasm/'), 'browser WASM backend must be published');
  assert.ok(pkg.files.includes('typings/'));

  const optional = pkg.optionalDependencies ?? {};
  assert.equal(Object.keys(optional).length, 6, 'desktop optional platform packages must remain declared');
  for (const [name, range] of Object.entries(optional)) {
    assert.equal(range, version, `optional dependency ${name} must track the upstream version`);
  }

  for (const relative of [
    'js/index.js',
    'js/elk-worker.js',
    'js/load-wasm.js',
    'dist/wasm-node/org_eclipse_elk_wasm.js',
    'dist/wasm-node/org_eclipse_elk_wasm_bg.wasm',
    'dist/wasm/org_eclipse_elk_wasm.js',
    'dist/wasm/org_eclipse_elk_wasm_bg.wasm',
  ]) {
    const file = join(packageDir, relative);
    assert.ok(existsSync(file), `installed package is missing ${relative}`);
    const stat = lstatSync(file);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, `${relative} must be a non-empty regular file`);
  }
  for (const relative of [
    'dist/wasm-node/org_eclipse_elk_wasm_bg.wasm',
    'dist/wasm/org_eclipse_elk_wasm_bg.wasm',
  ]) {
    const wasm = readFileSync(join(packageDir, relative));
    assert.deepEqual([...wasm.subarray(0, 4)], [0x00, 0x61, 0x73, 0x6d], `${relative} must be valid WebAssembly`);
  }

  let openharmonyWasmLoader = false;
  if (process.platform === 'openharmony') {
    if (mode === 'overrides') {
      const indexSource = readFileSync(join(packageDir, 'js/index.js'), 'utf8');
      const workerSource = readFileSync(join(packageDir, 'js/elk-worker.js'), 'utf8');
      assert.match(indexSource, /process\.platform === 'openharmony'/, 'main entry must route OpenHarmony to WASM');
      assert.match(indexSource, /require\('\.\/load-wasm\.js'\)\(\)/, 'main entry must use the bundled WASM loader');
      assert.match(workerSource, /process\.platform === 'openharmony'/, 'worker must route OpenHarmony to WASM');
      assert.equal(existsSync(join(packageDir, 'dist/elk-layout.node')), false, 'no desktop native addon should be bundled');
      openharmonyWasmLoader = true;
    }
  }

  const ELK = requirePackage(upstream);
  assert.equal(typeof ELK, 'function', 'CommonJS entry must export the ELK constructor');
  assert.equal(ELK.default, ELK);
  const cjsResult = await exercise(ELK, {
    workerUrl: resolvePackage(`${upstream}/js/elk-worker.js`),
  });
  assert.equal(cjsResult.worker, true, 'worker_threads layout must work');

  const esm = await importPackage(upstream);
  assert.equal(typeof esm.default, 'function', 'ESM import must expose the ELK constructor');
  const esmElk = new esm.default();
  const esmLayout = await esmElk.layout({
    id: 'esm-root',
    layoutOptions: { 'elk.algorithm': 'layered' },
    children: [
      { id: 'e1', width: 25, height: 25 },
      { id: 'e2', width: 25, height: 25 },
    ],
    edges: [{ id: 'ee', sources: ['e1'], targets: ['e2'] }],
  });
  assert.equal(esmLayout.id, 'esm-root');
  assert.equal(esmLayout.children.length, 2);
  assertSeparated(esmLayout.children[0], esmLayout.children[1], 'esm');

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      richLayout: cjsResult.rich,
      binaryLayout: cjsResult.large,
      stressLayout: cjsResult.stress,
      metadata: cjsResult.metadata,
      errorRecovery: cjsResult.errorRecovery,
      workerThread: cjsResult.worker,
      esmImport: true,
      openharmonyWasmLoader,
    },
    assets: [],
  };
}
