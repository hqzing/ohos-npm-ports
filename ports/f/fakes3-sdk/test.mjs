import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import http from 'node:http';
import { dirname, join } from 'node:path';

const upstream = 'fakes3-sdk';
const portPackage = '@ohos-npm-ports/fakes3-sdk';
const nativeBinary = 'fakes3.openharmony-arm64.node';
const fakeAuth =
  'AWS4-HMAC-SHA256 Credential=any/20240101/us-east-1/s3/aws4_request, Signature=00';

const slash = (value) => value.replaceAll('\\', '/');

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

function request(server, method, path, { host, body = Buffer.alloc(0), auth = true } = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const headers = auth ? { authorization: fakeAuth } : {};
  if (host) headers.host = host;
  if (payload.length > 0) headers['content-length'] = String(payload.length);
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: server.host, port: server.port, method, path, headers },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          resolve({ status: res.statusCode, headers: res.headers, body: buffer, text: buffer.toString('utf8') });
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

const hash = (algorithm, data) => createHash(algorithm).update(data).digest();
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();

function signedRequest(server, credentials, method, path, { query = {}, body = Buffer.alloc(0) } = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body);
  const url = new URL(server.endpoint);
  const encode = (value) =>
    encodeURIComponent(String(value)).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const canonicalUri = path.split('/').map(encode).join('/') || '/';
  const canonicalQuery = Object.keys(query)
    .sort()
    .map((key) => `${encode(key)}=${encode(query[key])}`)
    .join('&');
  const now = new Date();
  const amzDate = now.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const region = 'us-east-1';
  const scope = `${dateStamp}/${region}/s3/aws4_request`;
  const payloadHash = hash('sha256', payload).toString('hex');
  const headers = {
    host: url.host,
    'content-length': String(payload.length),
    'x-amz-content-sha256': payloadHash,
    'x-amz-date': amzDate,
  };
  const headerNames = Object.keys(headers).sort();
  const canonicalHeaders = headerNames.map((name) => `${name}:${headers[name]}\n`).join('');
  const signedHeaders = headerNames.join(';');
  const canonicalRequest = [
    method,
    canonicalUri,
    canonicalQuery,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join('\n');
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    scope,
    hash('sha256', canonicalRequest).toString('hex'),
  ].join('\n');
  const signingKey = hmac(
    hmac(hmac(hmac(`AWS4${credentials.secretAccessKey}`, dateStamp), region), 's3'),
    'aws4_request',
  );
  const signature = createHmac('sha256', signingKey).update(stringToSign).digest('hex');
  const requestHeaders = {
    ...headers,
    authorization:
      `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`,
  };
  const requestPath = `${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ''}`;
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: url.hostname,
        port: url.port,
        method,
        path: requestPath,
        headers: requestHeaders,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          resolve({ status: res.statusCode, headers: res.headers, body: buffer, text: buffer.toString('utf8') });
        });
      },
    );
    req.on('error', reject);
    req.end(payload);
  });
}

export default async function test({
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');
  assert.ok(Array.isArray(pkg.files), 'package files must be an array');
  const optional = pkg.optionalDependencies ?? {};
  assert.equal(Object.keys(optional).length, 7, 'upstream platform optionalDependencies must be preserved');
  for (const [name, range] of Object.entries(optional)) {
    assert.equal(range, version, `optionalDependencies["${name}"] must remain ${version}`);
  }
  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.equal(pkg.scripts, undefined, 'dev-only scripts must not be published');
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assertAarch64Elf(binaryPath);
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.match(loader, /process\.platform === 'openharmony'/);
    assert.ok(loader.includes(`require('./${nativeBinary}')`));
  }

  const api = requirePackage(upstream);
  for (const name of ['start', 'FakeS3Server', 'ClockControl', 'RequestsControl']) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }
  assert.equal(api.__napiBindingTarget, 'native');

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const binaryPath = slash(realpathSync(join(packageRoot, nativeBinary)));
    const sharedObjects = (process.report?.getReport?.().sharedObjects ?? []).map((file) => {
      try {
        return slash(realpathSync(file));
      } catch {
        return slash(file);
      }
    });
    assert.ok(
      sharedObjects.includes(binaryPath),
      `OpenHarmony loader did not load bundled ${nativeBinary}: ${sharedObjects.join(', ')}`,
    );
  }

  const esm = await importPackage(upstream);
  assert.equal(esm.start, api.start);
  assert.equal(esm.FakeS3Server, api.FakeS3Server);

  let roundTrip = false;
  let largeObject = false;
  {
    const server = await api.start({ inlineThreshold: 64 * 1024, memoryLimit: '4MiB' });
    try {
      assert.match(server.endpoint, /^http:\/\/127\.0\.0\.1:\d+$/);
      assert.equal(server.host, '127.0.0.1');
      assert.ok(server.port > 0);
      assert.equal(server.endpoint, `http://127.0.0.1:${server.port}`);
      assert.equal(server.accessKey, 'fakes3');
      assert.equal(server.secretKey, 'fakes3secret');
      assert.deepEqual(server.memory(), { used: 0, limit: 4 * 1024 * 1024 });

      let res = await request(server, 'PUT', '/demo');
      assert.equal(res.status, 200);
      res = await request(server, 'PUT', '/demo/hello.txt', { body: 'hello OpenHarmony' });
      assert.equal(res.status, 200);
      assert.match(res.headers.etag ?? '', /^"[0-9a-f]+"$/);
      res = await request(server, 'GET', '/demo/hello.txt');
      assert.equal(res.status, 200);
      assert.equal(res.text, 'hello OpenHarmony');
      res = await request(server, 'HEAD', '/demo/hello.txt');
      assert.equal(res.status, 200);
      assert.equal(res.body.length, 0);
      res = await request(server, 'GET', '/');
      assert.equal(res.status, 200);
      assert.match(res.text, /<Name>demo<\/Name>/);
      res = await request(server, 'GET', '/demo?list-type=2');
      assert.equal(res.status, 200);
      assert.match(res.text, /<Key>hello\.txt<\/Key>/);

      // Exceed inlineThreshold so the Linux/OpenHarmony memfd spill path runs.
      const large = Buffer.alloc(2 * 1024 * 1024 + 17);
      for (let i = 0; i < large.length; i++) large[i] = i % 251;
      res = await request(server, 'PUT', '/demo/big.bin', { body: large });
      assert.equal(res.status, 200);
      assert.ok(server.memory().used >= large.length, 'memory() must account for stored object data');
      res = await request(server, 'GET', '/demo/big.bin');
      assert.equal(res.status, 200);
      assert.ok(res.body.equals(large), 'large object round trip changed its bytes');
      res = await request(server, 'GET', '/demo?list-type=2');
      assert.equal(res.status, 200);
      assert.match(res.text, /<Key>big\.bin<\/Key>/);

      const overLimit = Buffer.alloc(3 * 1024 * 1024, 1);
      res = await request(server, 'PUT', '/demo/too-big.bin', { body: overLimit });
      assert.equal(res.status, 507);
      assert.equal(server.memory().limit, 4 * 1024 * 1024);

      res = await request(server, 'DELETE', '/demo/hello.txt');
      assert.equal(res.status, 204);
      res = await request(server, 'GET', '/demo/hello.txt');
      assert.equal(res.status, 404);
      res = await request(server, 'DELETE', '/demo/big.bin');
      assert.equal(res.status, 204);
      res = await request(server, 'DELETE', '/demo');
      assert.equal(res.status, 204);
      roundTrip = true;
      largeObject = true;
    } finally {
      await server.stop();
    }
  }

  let clockAndLogs = false;
  let snapshots = false;
  {
    const server = await api.start();
    try {
      const clock = server.clock;
      assert.equal(clock.isFrozen(), false);
      assert.equal(clock.isShifted(), false);
      assert.ok(clock.now() instanceof Date);
      clock.freeze(new Date('2030-01-02T03:04:05Z'));
      assert.equal(clock.isFrozen(), true);
      assert.equal(clock.now().toISOString(), '2030-01-02T03:04:05.000Z');
      let res = await request(server, 'PUT', '/clock-bucket');
      assert.equal(res.status, 200);
      res = await request(server, 'PUT', '/clock-bucket/k', { body: 'x' });
      assert.equal(res.status, 200);
      res = await request(server, 'HEAD', '/clock-bucket/k');
      assert.equal(res.status, 200);
      assert.match(res.headers['last-modified'] ?? '', /2030/);
      clock.advance('31d');
      assert.equal(clock.now().toISOString(), '2030-02-02T03:04:05.000Z');
      clock.advance(-86_400_000);
      assert.equal(clock.now().toISOString(), '2030-02-01T03:04:05.000Z');
      clock.set(new Date('2031-01-01T00:00:00Z'));
      assert.equal(clock.now().toISOString(), '2031-01-01T00:00:00.000Z');
      clock.unfreeze();
      assert.equal(clock.isFrozen(), false);
      assert.equal(clock.isShifted(), true);
      assert.throws(() => clock.advance('soon'), /invalid duration/);
      clock.reset();
      assert.equal(clock.isShifted(), false);
      clock.freeze();
      server.reset();
      assert.equal(clock.isFrozen(), false);

      const log = server.requests;
      res = await request(server, 'PUT', '/log-bucket');
      assert.equal(res.status, 200);
      res = await request(server, 'PUT', '/log-bucket/a/1', { body: 'hello' });
      assert.equal(res.status, 200);
      res = await request(server, 'PUT', '/log-bucket/b/2', { body: 'hi' });
      assert.equal(res.status, 200);
      res = await request(server, 'GET', '/log-bucket/missing');
      assert.equal(res.status, 404);
      const all = log.list();
      assert.deepEqual(all.map((entry) => entry.operation), ['CreateBucket', 'PutObject', 'PutObject', 'GetObject']);
      assert.equal(log.list({ operation: 'putobject' }).length, 2);
      assert.deepEqual(log.list({ keyPrefix: 'b/' }).map((entry) => entry.key), ['b/2']);
      assert.deepEqual(log.list({ status: 404 }).map((entry) => entry.operation), ['GetObject']);
      assert.deepEqual(log.list({ status: 'error' }).map((entry) => entry.status), [404]);
      assert.equal(log.list({ status: '2xx' }).length, 3);
      assert.equal(log.list({ method: 'put' }).length, 3);
      assert.deepEqual(log.list({ after: all[2].seq }).map((entry) => entry.operation), ['GetObject']);
      assert.equal(log.list({ limit: 1 })[0].operation, 'GetObject');
      assert.equal(log.count({ operation: 'PutObject', limit: 1 }), 2);
      assert.throws(() => log.list({ status: 'weird' }), /invalid status/);
      log.clear();
      assert.equal(log.count(), 0);
      res = await request(server, 'GET', '/');
      assert.equal(res.status, 200);
      assert.ok(log.list()[0].seq > all.at(-1).seq);
      log.configure({ enabled: false });
      res = await request(server, 'GET', '/');
      assert.equal(res.status, 200);
      assert.equal(log.count(), 1);
      log.configure({ enabled: true, capacity: 2 });
      for (let i = 0; i < 3; i++) {
        res = await request(server, 'GET', '/');
        assert.equal(res.status, 200);
      }
      assert.equal(log.count(), 2);
      clockAndLogs = true;

      server.reset({ snapshots: true });
      assert.equal(log.count(), 0);
      res = await request(server, 'PUT', '/seeded');
      assert.equal(res.status, 200);
      res = await request(server, 'PUT', '/seeded/k', { body: 'v1' });
      assert.equal(res.status, 200);
      const info = server.snapshot('seeded');
      assert.equal(info.name, 'seeded');
      assert.ok(info.created instanceof Date);
      assert.equal(info.buckets, 1);
      assert.equal(info.objects, 1);
      const auto = server.snapshot();
      assert.match(auto.name, /^snap-\d+$/);
      assert.throws(() => server.snapshot('seeded'), /already|exists/i);
      res = await request(server, 'PUT', '/seeded/k', { body: 'v2' });
      assert.equal(res.status, 200);
      res = await request(server, 'PUT', '/later');
      assert.equal(res.status, 200);
      assert.equal(server.restore('seeded').name, 'seeded');
      assert.equal(server.restore('seeded').name, 'seeded');
      res = await request(server, 'GET', '/');
      assert.equal(res.status, 200);
      assert.match(res.text, /<Name>seeded<\/Name>/);
      assert.doesNotMatch(res.text, /<Name>later<\/Name>/);
      res = await request(server, 'GET', '/seeded/k');
      assert.equal(res.status, 200);
      assert.equal(res.text, 'v1');
      server.deleteSnapshot('seeded');
      assert.equal(server.snapshots().length, 1);
      assert.throws(() => server.restore('seeded'), /seeded/);
      assert.throws(() => server.deleteSnapshot('seeded'), /seeded/);
      server.reset();
      assert.equal(server.snapshots().length, 1);
      server.reset({ snapshots: true });
      assert.equal(server.snapshots().length, 0);
      snapshots = true;
    } finally {
      await server.stop();
    }
  }

  let auth = false;
  let options = false;
  {
    const server = await api.start({
      auth: true,
      accessKey: 'DEFAULTKEY',
      secretKey: 'DEFAULTSECRET',
      users: [{ name: 'alice', accessKey: 'ALICEKEY', secretKey: 'ALICESECRET' }],
    });
    try {
      assert.equal(server.accessKey, 'DEFAULTKEY');
      assert.equal(server.secretKey, 'DEFAULTSECRET');
      assert.equal(server.users.length, 2);
      assert.equal(server.users[1].name, 'alice');
      assert.equal(server.users[1].accessKey, 'ALICEKEY');
      assert.match(server.users[1].accountId, /^\d{12}$/);
      assert.match(server.users[1].canonicalId, /^[0-9a-f]{64}$/);
      const defaultCredentials = { accessKeyId: 'DEFAULTKEY', secretAccessKey: 'DEFAULTSECRET' };
      const aliceCredentials = { accessKeyId: 'ALICEKEY', secretAccessKey: 'ALICESECRET' };
      let res = await signedRequest(server, defaultCredentials, 'GET', '/');
      assert.equal(res.status, 200);
      res = await signedRequest(server, { ...defaultCredentials, secretAccessKey: 'WRONG' }, 'GET', '/');
      assert.equal(res.status, 403);
      assert.match(res.text, /SignatureDoesNotMatch/);
      res = await signedRequest(server, aliceCredentials, 'PUT', '/alice-bucket');
      assert.equal(res.status, 200);
      res = await signedRequest(server, defaultCredentials, 'GET', '/');
      assert.equal(res.status, 200);
      assert.doesNotMatch(res.text, /<Name>alice-bucket<\/Name>/);
      res = await signedRequest(server, aliceCredentials, 'GET', '/');
      assert.equal(res.status, 200);
      assert.match(res.text, /<Name>alice-bucket<\/Name>/);
      res = await request(server, 'GET', '/', { auth: false });
      assert.equal(res.status, 403);
      auth = true;
    } finally {
      await server.stop();
    }
  }

  {
    const aws = await api.start({ bucketDefaults: 'aws' });
    const legacy = await api.start();
    try {
      let res = await request(aws, 'PUT', '/bucket');
      assert.equal(res.status, 200);
      res = await request(aws, 'GET', '/bucket?publicAccessBlock');
      assert.equal(res.status, 200);
      assert.match(res.text, /<BlockPublicAcls>true<\/BlockPublicAcls>/);
      res = await request(legacy, 'PUT', '/bucket');
      assert.equal(res.status, 200);
      res = await request(legacy, 'GET', '/bucket?publicAccessBlock');
      assert.equal(res.status, 404);
      await assert.rejects(api.start({ bucketDefaults: '2023' }), /invalid bucketDefaults/);
      await assert.rejects(api.start({ memoryLimit: 'lots' }), /invalid memoryLimit/);
    } finally {
      await Promise.all([aws.stop(), legacy.stop()]);
    }

    const domains = await api.start({ domains: ['s3.test'] });
    try {
      let res = await request(domains, 'PUT', '/vhb');
      assert.equal(res.status, 200);
      res = await request(domains, 'PUT', '/obj', { host: 'vhb.s3.test', body: 'data' });
      assert.equal(res.status, 200);
      res = await request(domains, 'GET', '/vhb/obj');
      assert.equal(res.status, 200);
      assert.equal(res.text, 'data');
      res = await request(domains, 'GET', '/obj', { host: 'vhb.s3.test' });
      assert.equal(res.status, 200);
      assert.equal(res.text, 'data');
    } finally {
      await domains.stop();
    }

    const quiet = await api.start({ requestLog: false });
    try {
      const res = await request(quiet, 'GET', '/');
      assert.equal(res.status, 200);
      assert.equal(quiet.requests.count(), 0);
    } finally {
      await quiet.stop();
    }
    options = true;
  }

  {
    const server = await api.start();
    const { port, clock, requests } = server;
    await server.stop();
    await server.stop();
    assert.throws(() => server.memory(), /stopped/);
    assert.throws(() => server.reset(), /stopped/);
    assert.throws(() => server.snapshot(), /stopped/);
    assert.throws(() => clock.now(), /stopped/);
    assert.throws(() => requests.list(), /stopped/);
    const again = await api.start({ port });
    try {
      assert.equal(again.port, port);
    } finally {
      await again.stop();
    }
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      exports: 4,
      bindingTarget: api.__napiBindingTarget,
      esm: true,
      roundTrip,
      largeObject,
      clockAndLogs,
      snapshots,
      auth,
      options,
    },
    assets: [],
  };
}
