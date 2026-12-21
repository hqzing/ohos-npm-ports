// @test-platforms: openharmony
// @test-platform-reason: The port ships a source-built OpenHarmony arm64 addon with bundled libpq runtime libraries and no desktop prebuilds; upstream and override desktop installs require a host libpq development package, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { closeSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const upstream = 'libpq';
const portPackage = '@ohos-npm-ports/libpq';
const serverPath = fileURLToPath(new URL('./test-server.mjs', import.meta.url));
const slash = (value) => value.replaceAll('\\', '/');

function startServer() {
  const child = spawn(process.execPath, [serverPath], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '';
  let stderr = '';
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`fake PostgreSQL server did not start: ${stderr}`));
    }, 10000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      const match = stdout.match(/^PORT (\d+)$/m);
      if (match) {
        clearTimeout(timer);
        resolve({ child, port: Number(match[1]) });
      }
    });
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      if (!stdout.includes('PORT ')) {
        clearTimeout(timer);
        reject(new Error(`fake PostgreSQL server exited (${code ?? signal}): ${stderr}`));
      }
    });
  });
}

async function stopServer(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, 'close');
  child.kill('SIGTERM');
  if (!(await Promise.race([closed.then(() => true), new Promise((done) => setTimeout(() => done(false), 2000))]))) {
    child.kill('SIGKILL');
    await closed;
  }
}

function assertAarch64Elf(file) {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} is not ELF`);
  assert.equal(header[4], 2, `${file} is not 64-bit ELF`);
  assert.equal(header[5], 1, `${file} is not little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${file} is not AArch64`);
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const bundle = join(packageRoot, 'prebuilds', 'openharmony-arm64');
  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds'), 'published files must include prebuilds');
    assert.equal(pkg.gypfile, false);
    for (const name of ['addon.node', 'libpq.so.5']) {
      const file = join(bundle, name);
      const stat = lstatSync(file);
      assert.ok(stat.isFile() && !stat.isSymbolicLink(), `bundled ${name} must be a regular file`);
      assertAarch64Elf(file);
    }
  }

  const PQ = requirePackage(upstream);
  assert.equal(typeof PQ, 'function');
  assert.equal(PQ.PIPELINE_OFF, 0);
  assert.equal(PQ.PIPELINE_ON, 1);
  assert.equal(PQ.PIPELINE_ABORTED, 2);

  const idle = new PQ();
  assert.ok(!idle.connected);
  assert.equal(idle.socket(), -1);
  assert.equal(idle.serverVersion(), 0);
  assert.equal(idle.transactionStatus(), 4);
  assert.equal(idle.escapeLiteral('test'), null);
  assert.equal(idle.escapeIdentifier('test'), null);
  assert.ok(idle.errorMessage().length > 0);
  idle.exec('SELECT 1');
  assert.equal(idle.resultStatus(), 'PGRES_FATAL_ERROR');
  assert.equal(typeof idle.enterPipelineMode, 'function');

  if (mode === 'overrides') {
    const sharedObjects = (process.report?.getReport?.().sharedObjects ?? []).map(slash);
    const bundlePrefix = slash(bundle);
    for (const name of ['addon.node', 'libpq.so.5']) {
      assert.ok(
        sharedObjects.includes(slash(join(bundle, name))),
        `loader did not load bundled ${bundlePrefix}/${name}: ${sharedObjects.join(', ')}`,
      );
    }
  }

  const { child, port } = await startServer();
  try {
    const connectionString =
      `host=127.0.0.1 port=${port} user=port_test dbname=port_test sslmode=disable gssencmode=disable connect_timeout=5`;

    const pq = new PQ();
    pq.connectSync(connectionString);
    assert.equal(pq.connected, true);
    assert.ok(pq.socket() > 0);
    assert.ok(pq.serverVersion() >= 140000);
    assert.equal(pq.transactionStatus(), 0);
    assert.equal(pq.escapeLiteral('bang'), "'bang'");
    assert.equal(pq.escapeLiteral("'; TRUNCATE TABLE data;"), "'''; TRUNCATE TABLE data;'");
    assert.equal(pq.escapeIdentifier('bang'), '"bang"');
    assert.ok(pq.notifies() == null);

    pq.exec("SELECT 1 AS one, 'hello' AS greeting");
    assert.equal(pq.resultStatus(), 'PGRES_TUPLES_OK');
    assert.equal(pq.ntuples(), 1);
    assert.equal(pq.nfields(), 2);
    assert.equal(pq.fname(0), 'one');
    assert.equal(pq.fname(1), 'greeting');
    assert.equal(pq.ftype(0), 23);
    assert.equal(pq.ftype(1), 25);
    assert.equal(pq.ftable(0), 0);
    assert.equal(pq.ftablecol(0), 0);
    assert.equal(pq.getvalue(0, 0), '1');
    assert.equal(pq.getvalue(0, 1), 'hello');
    assert.equal(pq.getisnull(0, 1), false);
    assert.equal(pq.cmdStatus(), 'SELECT 1');

    pq.execParams('SELECT $1::text AS name', ['Brian']);
    assert.equal(pq.resultStatus(), 'PGRES_TUPLES_OK');
    assert.equal(pq.ntuples(), 1);
    assert.equal(pq.nfields(), 1);
    assert.equal(pq.fname(0), 'name');
    assert.equal(pq.getvalue(0, 0), 'Brian');
    assert.equal(pq.ftype(0), 25);

    pq.execParams('SELECT $1::text AS value', [null]);
    assert.equal(pq.ntuples(), 1);
    assert.equal(pq.getisnull(0, 0), true);
    assert.equal(pq.getvalue(0, 0), '');

    pq.prepare('get-name', 'SELECT $1::text AS name', 1);
    assert.equal(pq.resultStatus(), 'PGRES_COMMAND_OK');
    assert.equal(pq.resultErrorMessage(), '');
    pq.describePrepared('get-name');
    assert.equal(pq.nparams(), 1);
    assert.equal(pq.paramtype(0), 25);
    assert.equal(pq.nfields(), 1);
    assert.equal(pq.fname(0), 'name');
    assert.equal(pq.ftype(0), 25);
    pq.execPrepared('get-name', ['Alice']);
    assert.equal(pq.resultStatus(), 'PGRES_TUPLES_OK');
    assert.equal(pq.ntuples(), 1);
    assert.equal(pq.getvalue(0, 0), 'Alice');

    pq.exec('INSERT INTO test_data VALUES(1, NOW())');
    assert.equal(pq.resultStatus(), 'PGRES_COMMAND_OK');
    assert.equal(pq.cmdStatus(), 'INSERT 0 1');
    assert.equal(pq.cmdTuples(), '1');

    pq.exec('SELECT FROM nonexistent_table_xyz');
    assert.equal(pq.resultStatus(), 'PGRES_FATAL_ERROR');
    assert.match(pq.resultErrorMessage(), /nonexistent_table_xyz/);
    const fields = pq.resultErrorFields();
    assert.equal(fields.severity, 'ERROR');
    assert.equal(fields.sqlState, '42P01');
    assert.match(fields.messagePrimary, /nonexistent_table_xyz/);
    assert.equal(fields.sourceFile, 'parse_relation.c');
    assert.equal(fields.sourceFunction, 'parserOpenTable');

    pq.exec('BEGIN');
    assert.equal(pq.transactionStatus(), 2);
    pq.exec('SELECT FROM nonexistent_table_xyz');
    assert.equal(pq.transactionStatus(), 3);
    pq.exec('ROLLBACK');
    assert.equal(pq.transactionStatus(), 0);

    assert.equal(pq.pipelineModeSupported(), true);
    assert.equal(pq.pipelineStatus(), PQ.PIPELINE_OFF);
    assert.equal(pq.enterPipelineMode(), true);
    assert.equal(pq.pipelineStatus(), PQ.PIPELINE_ON);
    assert.equal(pq.exitPipelineMode(), true);
    assert.equal(pq.pipelineStatus(), PQ.PIPELINE_OFF);
    pq.clear();
    pq.clear();
    pq.finish();
    assert.equal(pq.connected, false);

    assert.throws(
      () => new PQ().connectSync('host=127.0.0.1 port=1 user=port_test dbname=port_test connect_timeout=1 sslmode=disable gssencmode=disable'),
      /connection|refused|failed/i,
    );

    const apq = new PQ();
    await new Promise((resolve, reject) => {
      apq.connect(connectionString, (error) => (error ? reject(error) : resolve()));
    });
    assert.equal(apq.connected, true);
    assert.equal(apq.setNonBlocking(true), true);
    assert.equal(apq.isNonBlocking(), true);
    await new Promise((resolve, reject) => {
      apq.writable(() => {
        try {
          assert.equal(apq.sendQuery("SELECT 1 AS one, 'hello' AS greeting"), true);
          assert.equal(apq.flush(), 0);
          const cleanup = () => {
            apq.removeListener('readable', onReadable);
            apq.stopReader();
          };
          const onReadable = () => {
            if (!apq.consumeInput()) {
              cleanup();
              reject(new Error(apq.errorMessage()));
              return;
            }
            if (apq.isBusy()) return;
            cleanup();
            resolve();
          };
          apq.on('readable', onReadable);
          apq.startReader();
        } catch (error) {
          reject(error);
        }
      });
    });
    assert.equal(apq.getResult(), true);
    assert.equal(apq.resultStatus(), 'PGRES_TUPLES_OK');
    assert.equal(apq.ntuples(), 1);
    assert.equal(apq.nfields(), 2);
    assert.equal(apq.getvalue(0, 0), '1');
    assert.equal(apq.getvalue(0, 1), 'hello');
    assert.equal(apq.getResult(), false);
    apq.finish();

    await new Promise((resolve, reject) => {
      new PQ().connect(
        'host=127.0.0.1 port=1 user=port_test dbname=port_test connect_timeout=1 sslmode=disable gssencmode=disable',
        (error) => {
          if (error) resolve();
          else reject(new Error('async connection to a closed port must fail'));
        },
      );
    });
  } finally {
    await stopServer(child);
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      syncConnect: true,
      simpleQuery: true,
      parameterizedQuery: true,
      preparedStatement: true,
      errorDiagnostics: true,
      transactionStatus: true,
      pipelineMode: true,
      asyncQuery: true,
    },
    assets: [],
  };
}
