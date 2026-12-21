// @test-platforms: openharmony
// @test-platform-reason: This port ships a source-built OpenHarmony AArch64 N-API binding while desktop platforms keep upstream optional prebuilt packages, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const upstream = "@apache-arrow/adbc-driver-manager";
const portPackage = "@ohos-npm-ports/apache-arrow-adbc-driver-manager";
const fixtureSource = fileURLToPath(new URL('./adbc-fixture-driver.c', import.meta.url));

export default async function test({ projectDir, mode, version, revision, resolvePackage, importPackage, run }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  if (mode === 'overrides') {
    const bindingPath = join(packageDir, 'adbc-driver-manager.openharmony-arm64.node');
    assert.ok(existsSync(bindingPath), 'missing packaged OpenHarmony native binding');
    const stat = lstatSync(bindingPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = readFileSync(bindingPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
    assert.equal(header[4], 2, 'binding must be 64-bit ELF');
    assert.equal(header[5], 1, 'binding must be little-endian ELF');
    assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
    const loader = readFileSync(join(packageDir, 'binding.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must select OpenHarmony');
    assert.ok(loader.includes("require('./adbc-driver-manager.openharmony-arm64.node')"), 'loader must probe the package-local binding');
  }

  const api = await importPackage(upstream);
  assert.equal(typeof api.AdbcDatabase, 'function');
  assert.equal(typeof api.AdbcConnection, 'function');
  assert.equal(typeof api.AdbcStatement, 'function');
  assert.equal(typeof api.AdbcError, 'function');
  assert.deepEqual(api.LoadFlags, {
    SearchEnv: 2,
    SearchUser: 4,
    SearchSystem: 8,
    AllowRelativePaths: 16,
    Default: 30,
  });
  assert.deepEqual(api.ObjectDepth, { All: 0, Catalogs: 1, Schemas: 2, Tables: 3 });
  assert.equal(api.InfoCode.VendorName, 0);
  assert.equal(api.InfoCode.DriverVersion, 101);
  assert.equal(api.InfoCode.DriverAdbcVersion, 103);
  assert.deepEqual(api.IngestMode, {
    Append: 'adbc.ingest.mode.append',
    Create: 'adbc.ingest.mode.create',
    CreateAppend: 'adbc.ingest.mode.create_append',
    Replace: 'adbc.ingest.mode.replace',
  });

  if (mode === 'overrides') {
    const bindingPath = join(packageDir, 'adbc-driver-manager.openharmony-arm64.node');
    const loaded = process.report.getReport().sharedObjects.map((file) => {
      try {
        return realpathSync(file);
      } catch {
        return file;
      }
    });
    assert.ok(loaded.includes(realpathSync(bindingPath)), `loader did not load the packaged OpenHarmony binding: ${loaded.join(', ')}`);
  }

  const fixtureDir = mkdtempSync(join(projectDir, '.adbc-fixture-'));
  const driverPath = join(fixtureDir, 'libadbc_fixture.so');
  const manifestDir = join(fixtureDir, 'drivers');
  mkdirSync(manifestDir);
  try {
    run('cc', ['-shared', '-fPIC', '-o', driverPath, fixtureSource], { cwd: fixtureDir, capture: true });
    assert.ok(existsSync(driverPath), 'failed to build the ADBC test driver');
    const manifestFile = join(manifestDir, 'fixture.toml');
    writeFileSync(manifestFile, `manifest_version = 1\nname = "fixture"\n[Driver]\nshared = "${driverPath}"\nentrypoint = "AdbcDriverInit"\n`);

    assert.throws(
      () => new api.AdbcDatabase({ driver: join(fixtureDir, 'missing-driver.so') }),
      /Error loading shared library|Driver not found|Cannot find native binding|Internal Error/i,
    );

    const db = new api.AdbcDatabase({
      driver: 'fixture',
      manifestSearchPaths: [manifestDir],
      loadFlags: api.LoadFlags.SearchSystem,
    });
    const conn = await db.connect();
    assert.ok(conn instanceof api.AdbcConnection);

    const table = await conn.query('SELECT id, name FROM fixture ORDER BY id');
    assert.equal(table.constructor.name, 'Table');
    const Table = table.constructor;
    assert.equal(table.numRows, 3);
    assert.equal(table.numCols, 2);
    assert.deepEqual([...table.getChild('id')], [1n, 2n, 3n]);
    assert.deepEqual([...table.getChild('name')], ['alice', 'bob', 'carol']);
    assert.deepEqual(table.schema.fields.map((field) => field.name), ['id', 'name']);

    const reader = await conn.queryStream('SELECT id, name FROM fixture');
    let streamedRows = 0;
    for await (const batch of reader) streamedRows += batch.numRows;
    assert.equal(streamedRows, 3);

    const params = table;
    assert.equal(await conn.execute('UPDATE fixture SET name = ? WHERE id = ?', params), 1);

    const stmt = await conn.createStatement();
    assert.ok(stmt instanceof api.AdbcStatement);
    try {
      await stmt.setSqlQuery('SELECT id, name FROM fixture WHERE id = ?');
      await stmt.bind(params);
      const stmtReader = await stmt.executeQuery();
      let statementRows = 0;
      for await (const batch of stmtReader) statementRows += batch.numRows;
      assert.equal(statementRows, 3);
    } finally {
      await stmt.close();
    }

    const info = await conn.getInfo([api.InfoCode.VendorName, api.InfoCode.DriverName]);
    assert.ok(info instanceof Table);
    assert.equal(info.numRows, 2);
    assert.deepEqual([...info.getChild('info_name')], [100, 101]);
    assert.deepEqual([...info.getChild('info_value')], ['fixture-driver', 'fixture-value']);

    const tableTypes = await conn.getTableTypes();
    assert.ok(tableTypes instanceof Table);
    assert.deepEqual([...tableTypes.getChild('table_type')], ['table', 'view']);

    const objects = await conn.getObjects({ depth: api.ObjectDepth.All });
    assert.ok(objects instanceof Table);
    assert.equal(objects.numRows, 1);
    assert.deepEqual([...objects.getChild('catalog_name')], ['main']);

    const schema = await conn.getTableSchema({ tableName: 'fixture' });
    assert.deepEqual(schema.fields.map((field) => field.name), ['id', 'name']);
    assert.equal(schema.fields[0].nullable, true);
    assert.equal(schema.fields[1].nullable, true);

    conn.setOption('adbc.connection.autocommit', 'true');
    conn.setAutoCommit(true);
    await conn.commit();
    await conn.rollback();
    assert.throws(
      () => conn.setReadOnly(true),
      (error) => {
        assert.ok(error instanceof api.AdbcError);
        assert.equal(error.name, 'AdbcError');
        assert.equal(error.code, 'NotImplemented');
        assert.equal(error.vendorCode, undefined);
        assert.equal(error.sqlState, undefined);
        assert.match(error.message, /does not support read-only/);
        return true;
      },
    );

    const data = await conn.query('SELECT id, name FROM fixture');
    assert.ok(data instanceof Table);
    assert.equal(await conn.ingest('fixture_ingest', data), 1);
    assert.equal(await conn.ingest('fixture_ingest_append', data, { mode: api.IngestMode.Append }), 1);
    const ingestReader = await conn.queryStream('SELECT id, name FROM fixture');
    assert.equal(await conn.ingestStream('fixture_ingest_stream', ingestReader), 1);

    await assert.rejects(
      () => conn.query('SELECT FAIL'),
      (error) => {
        assert.ok(error instanceof api.AdbcError);
        assert.equal(error.name, 'AdbcError');
        assert.equal(error.code, 'InvalidArguments');
        assert.equal(error.vendorCode, 42);
        assert.equal(error.sqlState, 'HY000');
        assert.match(error.message, /fixture driver failure/);
        return true;
      },
    );
    await assert.rejects(
      () => conn.execute('INSERT FAIL'),
      (error) => {
        assert.ok(error instanceof api.AdbcError);
        assert.equal(error.code, 'InvalidArguments');
        assert.equal(error.vendorCode, 42);
        return true;
      },
    );

    await conn.close();
    await db.close();

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        nativeBinding: true,
        queryRows: table.numRows,
        streamedRows,
        statementRows: 3,
        infoRows: info.numRows,
        tableTypes: [...tableTypes.getChild('table_type')],
        objectsRows: objects.numRows,
        schemaFields: schema.fields.map((field) => field.name),
        ingest: true,
        ingestStream: true,
        structuredError: true,
        optionError: true,
      },
      assets: [],
    };
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }
}
