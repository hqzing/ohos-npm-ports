import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@grafeo-db/js';
const portPackage = '@ohos-npm-ports/grafeo-db-js';
const nativeBinary = 'grafeo.openharmony-arm64.node';
const expectedFeatures = [
  'gql',
  'cypher',
  'sparql',
  'gremlin',
  'graphql',
  'sql-pgq',
  'algos',
  'vector-index',
  'text-index',
  'hybrid-search',
  'cdc',
  'spatial',
  'triple-store',
  'arrow-export',
  'jsonl-import',
  'parquet-import',
  'storage',
];

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
}

async function rejection(promise) {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error('expected the promise to reject');
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'grafeo.js');
  assert.equal(pkg.types, 'grafeo.d.ts');
  assert.ok(Array.isArray(pkg.files), 'package files must be an array');
  for (const file of ['index.js', 'index.d.ts', 'grafeo.js', 'error-status.js', 'grafeo.d.ts']) {
    assert.ok(pkg.files.includes(file), `published files must include ${file}`);
  }
  const optional = pkg.optionalDependencies ?? {};
  assert.ok(Object.keys(optional).length >= 6, 'upstream desktop optional bindings must be preserved');
  for (const [name, range] of Object.entries(optional)) {
    assert.equal(range, version, `optionalDependencies["${name}"] must remain ${version}`);
  }
  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assertAarch64Elf(join(packageDir, nativeBinary));
    const loader = readFileSync(join(packageDir, 'index.js'), 'utf8');
    assert.match(loader, /process\.platform === 'openharmony'/);
    assert.ok(loader.includes("require('./grafeo.openharmony-arm64.node')"));
  }

  const api = requirePackage(upstream);
  for (const name of ['GrafeoDB', 'version', 'features', 'simdSupport']) {
    assert.equal(typeof api[name], 'function', `missing export ${name}`);
  }
  assert.equal(api.version(), version);
  assert.equal(typeof api.simdSupport(), 'string');
  assert.ok(api.simdSupport().length > 0);
  assert.deepEqual([...api.features()].sort(), [...expectedFeatures].sort());

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  const esm = await importPackage(upstream);
  assert.equal(typeof esm.GrafeoDB, 'function');
  assert.equal(esm.GrafeoDB, api.GrafeoDB);

  const db = api.GrafeoDB.create();
  let vectorHit;
  try {
    assert.equal(db.nodeCount(), 0);
    assert.equal(db.edgeCount(), 0);
    const alix = db.createNode(['Person'], { name: 'Alix', age: 30 });
    const gus = db.createNode(['Person'], { name: 'Gus', age: 25 });
    const edge = db.createEdge(alix.id, gus.id, 'KNOWS', { since: 2024 });
    assert.equal(db.nodeCount(), 2);
    assert.equal(db.edgeCount(), 1);
    assert.equal(db.getNode(alix.id).get('name'), 'Alix');
    assert.equal(db.getEdge(edge.id).edgeType, 'KNOWS');
    db.setNodeProperty(gus.id, 'age', 26);
    assert.equal(db.getNode(gus.id).get('age'), 26);
    assert.equal(db.addNodeLabel(alix.id, 'Employee'), true);
    assert.equal(db.getNode(alix.id).hasLabel('Employee'), true);

    const result = await db.execute(
      'MATCH (p:Person) WHERE p.age >= $min RETURN p.name AS name, p.age AS age ORDER BY name',
      { min: 25 },
    );
    assert.deepEqual(result.columns, ['name', 'age']);
    assert.deepEqual(result.toArray(), [
      { name: 'Alix', age: 30 },
      { name: 'Gus', age: 26 },
    ]);
    assert.equal(result.scalar(), 'Alix');
    assert.equal(result.length, 2);
    const linked = await db.execute(
      "MATCH (a:Person {name: $name})-[:KNOWS]->(b:Person) RETURN b.name AS name",
      { name: 'Alix' },
    );
    assert.deepEqual(linked.toArray(), [{ name: 'Gus' }]);
    const cypher = await db.executeCypher('MATCH (p:Person) RETURN count(p) AS n');
    assert.deepEqual(cypher.toArray(), [{ n: 2 }]);

    const ids = await db.batchCreateNodes('Doc', 'embedding', [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ]);
    assert.equal(ids.length, 3);
    await db.createVectorIndex('Doc', 'embedding', 3, 'cosine');
    const hits = await db.vectorSearch('Doc', 'embedding', [1, 0, 0], 3);
    assert.equal(hits.length, 3);
    assert.equal(hits[0][0], ids[0]);
    assert.ok(hits[0][1] < 0.01);
    vectorHit = { length: hits.length, nearest: hits[0][0] === ids[0] };

    assert.equal(db.createProjection('people', ['Person']), true);
    assert.ok(db.listProjections().includes('people'));
    assert.equal(db.dropProjection('people'), true);

    const stream = await db.executeStream('MATCH (p:Person) RETURN p.name AS name');
    const streamed = [];
    let row;
    while ((row = await stream.next()) !== null) streamed.push(row.name);
    assert.deepEqual(streamed.sort(), ['Alix', 'Gus']);
    assert.equal(await stream.next(), null);
    await stream.close();

    const rolledBack = db.beginTransaction();
    assert.equal(rolledBack.isActive, true);
    await rolledBack.execute("INSERT (:Person {name: 'Mia'})");
    rolledBack.rollback();
    assert.equal(rolledBack.isActive, false);
    assert.equal(db.nodeCount(), 5);
    const committed = db.beginTransaction();
    await committed.execute("INSERT (:Person {name: 'Mia'})");
    committed.commit();
    assert.equal(db.nodeCount(), 6);
    const people = await db.execute('MATCH (p:Person) RETURN count(p) AS n');
    assert.deepEqual(people.toArray(), [{ n: 3 }]);

    const division = await rejection(db.execute('RETURN 1 / 0 AS x'));
    assert.ok(division instanceof Error);
    assert.equal(division.gqlStatus, '22012');
    assert.match(division.message, /GRAFEO-Q006/);
    assert.equal(division.cause, undefined);
    const syntax = await rejection(db.execute('MATCH (n RETURN n'));
    assert.equal(syntax.gqlStatus, '42001');
    const refused = await rejection(db.execute('START TRANSACTION'));
    assert.ok(refused.gqlStatus?.startsWith('25'));
    let propertyError;
    try {
      db.setNodeProperty(999999, 'key', 'value');
    } catch (error) {
      propertyError = error;
    }
    assert.ok(propertyError instanceof Error);
    assert.equal(propertyError.gqlStatus, '02000');
    assert.match(propertyError.message, /GRAFEO-V002/);
  } finally {
    db.close();
  }
  assert.throws(() => db.nodeCount(), /Database closed/);

  const tempDir = mkdtempSync(join(tmpdir(), 'grafeo-port-test-'));
  let csvCount;
  let jsonlCount;
  try {
    const dbPath = join(tempDir, 'sample.grafeo');
    let persistent = api.GrafeoDB.create(dbPath);
    persistent.createNode(['City'], { name: 'Berlin' });
    persistent.close();
    persistent = api.GrafeoDB.open(dbPath);
    assert.equal(persistent.nodeCount(), 1);
    assert.equal(
      (await persistent.execute('MATCH (c:City) RETURN c.name AS name')).scalar(),
      'Berlin',
    );

    const csvPath = join(tempDir, 'people.csv');
    writeFileSync(csvPath, 'name,home city\nAlix,Amsterdam\nGus,Berlin\n');
    csvCount = await persistent.importCsv(csvPath, { label: 'Imported' });
    assert.equal(csvCount, 2);
    const jsonlPath = join(tempDir, 'events.jsonl');
    writeFileSync(jsonlPath, '{"id":1}\n{"id":2,"tag":"ok"}\n');
    jsonlCount = await persistent.importJsonl(jsonlPath, { label: 'Event' });
    assert.equal(jsonlCount, 2);
    const imported = await persistent.execute('MATCH (n:Imported) RETURN properties(n) AS props');
    assert.deepEqual(
      imported.toArray().map((row) => row.props['home city']).sort(),
      ['Amsterdam', 'Berlin'],
    );

    const backups = join(tempDir, 'backups');
    persistent.backupFull(backups);
    const epoch = Number(persistent.currentEpoch());
    persistent.close();
    const restoredPath = join(tempDir, 'restored.grafeo');
    api.GrafeoDB.restoreToEpoch(backups, epoch, restoredPath);
    const restored = api.GrafeoDB.open(restoredPath);
    assert.equal(restored.nodeCount(), 5);
    restored.close();

    const graphDb = api.GrafeoDB.create();
    try {
      await graphDb.execute('CREATE GRAPH trips');
      const trips = graphDb.graph('trips');
      const prague = trips.createNode(['City'], { name: 'Prague' });
      const berlin = trips.createNode(['City'], { name: 'Berlin' });
      trips.createEdge(prague.id, berlin.id, 'ROUTE', { km: 350 });
      const route = await trips.execute(
        "MATCH (a:City {name: $name})-[:ROUTE]->(b) RETURN b.name AS name",
        { name: 'Prague' },
      );
      assert.deepEqual(route.toArray(), [{ name: 'Berlin' }]);
      assert.equal(graphDb.nodeCount(), 0);
    } finally {
      graphDb.close();
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  return {
    result: {
      features: expectedFeatures.length,
      crud: true,
      query: true,
      cypher: true,
      transactions: true,
      stream: true,
      projection: true,
      vector: vectorHit,
      errors: { division: '22012', syntax: '42001', property: '02000' },
      persistent: true,
      imports: { csv: csvCount, jsonl: jsonlCount },
      backup: true,
      graph: true,
      esm: true,
    },
    assets: [],
  };
}
