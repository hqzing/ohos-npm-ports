import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@basetenlabs/performance-client';
const portPackage = '@ohos-npm-ports/basetenlabs-performance-client';
const isOpenHarmony = process.platform === 'openharmony';

const normalizePath = (file) => (file.startsWith('\\\\?\\') ? file.slice(4) : file);

function listen(handler) {
  const server = createServer(handler);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function closeServer(server) {
  server.closeAllConnections?.();
  await new Promise((resolve) => server.close(resolve));
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const binding = requirePackage(upstream);
  for (const name of [
    'BatchPostIterator',
    'CancellationToken',
    'Endpoint',
    'EndpointPool',
    'HttpClientWrapper',
    'PerformanceClient',
    'RequestProcessingPreference',
  ]) {
    assert.equal(typeof binding[name], 'function', `missing export: ${name}`);
  }
  assert.equal(binding.__napiBindingTarget, 'native');

  if (isOpenHarmony) {
    const packageRoot = normalizePath(realpathSync(dirname(manifestPath)));
    const localBinding = join(packageRoot, 'performance-client.openharmony-arm64.node');
    assert.ok(existsSync(localBinding), 'missing bundled OpenHarmony native binding');
    const stat = statSync(localBinding);
    assert.ok(stat.isFile() && stat.size > 0, 'OpenHarmony native binding must be a non-empty regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony native binding must not be executable');
    const header = readFileSync(localBinding).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', 'OpenHarmony binding must be ELF');
    assert.equal(header[4], 2, 'OpenHarmony binding must be 64-bit');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
    const loaded = process.report.getReport().sharedObjects.map((file) => {
      try {
        return normalizePath(realpathSync(file));
      } catch {
        return normalizePath(file);
      }
    });
    assert.ok(loaded.includes(localBinding), `bundled OpenHarmony binding was not loaded: ${loaded.join(', ')}`);
  }

  const {
    PerformanceClient,
    RequestProcessingPreference,
    HttpClientWrapper,
    EndpointPool,
    CancellationToken,
  } = binding;

  assert.throws(() => new PerformanceClient(null, 'test-key'), /Failed to convert JavaScript value|Expected/i);
  assert.throws(() => new EndpointPool([]), /endpoints must not be empty/);
  assert.throws(
    () => new PerformanceClient('http://127.0.0.1:1', 'key', 1, undefined, undefined, undefined, {
      accessToken: async () => ({ token: 't' }),
    }),
    /either apiKey or credentials/,
  );
  assert.throws(
    () => new PerformanceClient('http://127.0.0.1:1', undefined, 1, undefined, undefined, undefined, {}),
    /accessToken\(options\) method/,
  );

  const defaults = new RequestProcessingPreference();
  assert.equal(defaults.maxConcurrentRequests, 256);
  assert.equal(defaults.batchSize, 8);
  assert.equal(defaults.timeoutS, 3600);
  assert.equal(defaults.maxCharsPerRequest, 8000);
  assert.equal(defaults.pinInitialEndpointOnce, false);
  assert.ok(defaults.hedgeDelay == null);
  assert.ok(defaults.totalTimeoutS == null);
  assert.equal(defaults.hedgeBudgetPct, 0.1);
  assert.equal(defaults.retryBudgetPct, 0.05);
  assert.equal(defaults.maxRetries, 5);
  assert.equal(defaults.initialBackoffMs, 125);
  assert.equal(defaults.sendBatchKey, false);
  assert.ok(defaults.compression == null);
  assert.equal(defaults.requestBodyFormat, 'json');
  assert.deepEqual(defaults.nonRetryableStatusCodes, []);

  const preference = new RequestProcessingPreference(
    4,
    2,
    30,
    1000,
    true,
    0.25,
    60,
    0.15,
    0.08,
    3,
    250,
    undefined,
    'override-key',
    { 'x-custom-header': 'value' },
    [529, 429, 529],
  );
  assert.equal(preference.maxConcurrentRequests, 4);
  assert.equal(preference.batchSize, 2);
  assert.equal(preference.timeoutS, 30);
  assert.equal(preference.maxCharsPerRequest, 1000);
  assert.equal(preference.pinInitialEndpointOnce, true);
  assert.equal(preference.hedgeDelay, 0.25);
  assert.equal(preference.totalTimeoutS, 60);
  assert.equal(preference.hedgeBudgetPct, 0.15);
  assert.equal(preference.retryBudgetPct, 0.08);
  assert.equal(preference.maxRetries, 3);
  assert.equal(preference.initialBackoffMs, 250);
  assert.equal(preference.primaryApiKeyOverride, 'override-key');
  assert.deepEqual(preference.extraHeaders, { 'x-custom-header': 'value' });
  assert.deepEqual(preference.nonRetryableStatusCodes, [429, 529]);
  preference.sendBatchKey = true;
  assert.equal(preference.sendBatchKey, true);
  preference.compression = 'zstd';
  assert.equal(preference.compression, 'zstd');
  assert.throws(() => {
    preference.compression = 'gzip';
  }, /unsupported compression/);
  preference.compression = null;
  assert.ok(preference.compression == null);
  preference.requestBodyFormat = 'msgpack';
  assert.equal(preference.requestBodyFormat, 'msgpack');
  assert.throws(() => {
    preference.requestBodyFormat = 'yaml';
  }, /unsupported request body format/);
  preference.requestBodyFormat = null;
  assert.equal(preference.requestBodyFormat, 'json');

  const token = new CancellationToken();
  assert.equal(token.isCancelled, false);
  token.cancel();
  assert.equal(token.isCancelled, true);

  let releaseSlow;
  const slowReleased = new Promise((resolve) => {
    releaseSlow = resolve;
  });
  const seen = [];
  const server = await listen(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks);
    let json = null;
    if (raw.length && !req.headers['content-encoding']) {
      try {
        json = JSON.parse(raw.toString('utf8'));
      } catch {
        json = null;
      }
    }
    seen.push({ method: req.method, url: req.url, headers: req.headers, raw, json });
    const send = (status, payload, headers = {}) => {
      if (res.writableEnded) return;
      res.writeHead(status, { 'content-type': 'application/json', 'x-test-server': 'local', ...headers });
      res.end(JSON.stringify(payload));
    };
    if (req.url === '/echo') {
      send(200, {
        method: req.method,
        path: req.url,
        authorization: req.headers.authorization ?? null,
        custom: req.headers['x-custom-header'] ?? null,
        body: json,
      });
    } else if (req.url === '/msgpack') {
      send(200, {
        contentType: req.headers['content-type'],
        accept: req.headers.accept,
        body: raw.toString('hex'),
      });
    } else if (req.url === '/auth') {
      if (req.headers.authorization === 'Bearer stale') {
        send(401, { error: 'unauthorized' }, {
          'www-authenticate': 'Bearer realm="baseten", error="invalid_token"',
        });
      } else {
        send(200, { ok: true, authorization: req.headers.authorization ?? null });
      }
    } else if (req.url === '/stream') {
      if (json?.id === 0) await slowReleased;
      send(200, { id: json?.id }, { 'x-result': String(json?.id) });
    } else if (req.url === '/v1/embeddings') {
      const input = Array.isArray(json?.input) ? json.input : [];
      send(200, {
        object: 'list',
        data: input.map((_, index) => ({
          object: 'embedding',
          embedding: [0.5, -0.25, index],
          index,
        })),
        model: json?.model ?? 'model',
        usage: { prompt_tokens: input.length, total_tokens: input.length },
      });
    } else if (req.url === '/rerank') {
      const texts = Array.isArray(json?.texts) ? json.texts : [];
      send(200, texts.map((text, index) => ({
        index,
        score: text === 'doc-a' ? 0.9 : 0.1,
        text: json?.return_text ? text : null,
      })));
    } else if (req.url === '/predict') {
      const inputs = Array.isArray(json?.inputs) ? json.inputs : [];
      send(200, inputs.map(() => [
        { label: 'positive', score: 0.75 },
        { label: 'negative', score: 0.25 },
      ]));
    } else if (req.url === '/v1/systemone') {
      send(200, { state: json?.state ?? null, answers: { route: 'billing' } });
    } else {
      send(404, { error: 'not found' });
    }
  });

  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const fastPreference = (headers) => new RequestProcessingPreference(
    1,
    1,
    10,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    0,
    undefined,
    undefined,
    undefined,
    headers,
  );
  try {
    const client = new PerformanceClient(baseUrl, 'test-key', 1);
    assert.ok(client instanceof PerformanceClient);
    const wrapper = client.getClientWrapper();
    assert.ok(wrapper instanceof HttpClientWrapper);
    const sharedWrapper = new HttpClientWrapper(1);
    const sharedClient = new PerformanceClient(baseUrl, 'second-key', 1, sharedWrapper);
    assert.ok(sharedClient instanceof PerformanceClient);

    await assert.rejects(() => client.embed([], 'model'), /Input list cannot be empty/);
    await assert.rejects(() => client.rerank('query', []), /Texts list cannot be empty/);
    await assert.rejects(() => client.classify([]), /Inputs list cannot be empty/);
    await assert.rejects(() => client.batchPost('/echo', []), /Payloads list cannot be empty/);
    assert.throws(() => client.batchPostAsCompleted('/echo', []), /Payloads list cannot be empty/);
    await assert.rejects(
      () => client.batchPost('/echo', [{}], fastPreference(), 'INVALID'),
      /Invalid HTTP method/,
    );

    seen.length = 0;
    const batch = await client.batchPost(
      '/echo',
      [{ hello: 'world' }],
      fastPreference({ 'x-custom-header': 'value' }),
    );
    assert.equal(batch.data.length, 1);
    assert.equal(batch.data[0].method, 'POST');
    assert.equal(batch.data[0].authorization, 'Bearer test-key');
    assert.equal(batch.data[0].custom, 'value');
    assert.deepEqual(batch.data[0].body, { hello: 'world' });
    assert.equal(batch.response_headers.length, 1);
    assert.equal(batch.response_headers[0]['x-test-server'], 'local');
    assert.equal(batch.individual_request_times.length, 1);
    assert.ok(batch.individual_request_times[0] >= 0);
    assert.ok(batch.total_time >= 0);
    assert.equal(seen.length, 1);

    const ordered = await client.batchPost(
      '/echo',
      [{ n: 0 }, { n: 1 }, { n: 2 }],
      new RequestProcessingPreference(2, 1, 10, undefined, undefined, undefined, undefined, undefined, undefined, 0),
    );
    assert.deepEqual(ordered.data.map((entry) => entry.body.n), [0, 1, 2]);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'GET']) {
      seen.length = 0;
      const result = await client.batchPost('/echo', [{}], fastPreference(), method);
      assert.equal(result.data.length, 1);
      assert.equal(seen[0].method, method);
    }

    seen.length = 0;
    const embed = await client.embed(
      ['alpha', 'beta'],
      'embedding-model',
      'float',
      3,
      'user-1',
      fastPreference(),
    );
    assert.equal(embed.object, 'list');
    assert.equal(embed.model, 'embedding-model');
    assert.equal(embed.data.length, 2);
    assert.deepEqual(embed.data[0].embedding, [0.5, -0.25, 0]);
    assert.equal(embed.data[1].index, 1);
    assert.equal(embed.usage.prompt_tokens, 2);
    assert.equal(embed.usage.total_tokens, 2);
    assert.equal(embed.response_headers.length, 2);
    assert.equal(seen.length, 2);
    assert.ok(seen.every((entry) => entry.url === '/v1/embeddings'));
    const alphaRequest = seen.find((entry) => entry.json?.input?.[0] === 'alpha');
    assert.ok(alphaRequest, 'embedding request for alpha was not received');
    assert.equal(alphaRequest.json.encoding_format, 'float');
    assert.equal(alphaRequest.json.dimensions, 3);
    assert.equal(alphaRequest.json.user, 'user-1');

    seen.length = 0;
    const rerank = await client.rerank(
      'query',
      ['doc-a', 'doc-b'],
      true,
      'rerank-model',
      true,
      false,
      'Right',
      fastPreference(),
    );
    assert.equal(rerank.object, 'list');
    assert.equal(rerank.data.length, 2);
    assert.deepEqual(rerank.data.map((entry) => entry.index), [0, 1]);
    assert.equal(rerank.data[0].text, 'doc-a');
    assert.ok(rerank.data[0].score > rerank.data[1].score);
    assert.equal(seen.length, 2);
    assert.ok(seen.every((entry) => entry.url === '/rerank'));
    const rerankRequest = seen.find((entry) => entry.json?.texts?.[0] === 'doc-a');
    assert.ok(rerankRequest, 'rerank request for doc-a was not received');
    assert.equal(rerankRequest.json.query, 'query');
    assert.equal(rerankRequest.json.raw_scores, true);
    assert.equal(rerankRequest.json.return_text, true);

    seen.length = 0;
    const classify = await client.classify(
      ['text-a', 'text-b'],
      'classify-model',
      false,
      false,
      'Right',
      fastPreference(),
    );
    assert.equal(classify.object, 'list');
    assert.equal(classify.data.length, 2);
    assert.equal(classify.data[0][0].label, 'positive');
    assert.equal(classify.data[0][1].score, 0.25);
    assert.equal(seen.length, 2);
    assert.ok(seen.every((entry) => entry.url === '/predict'));
    const classifyRequest = seen.find((entry) => entry.json?.inputs?.[0]?.[0] === 'text-a');
    assert.ok(classifyRequest, 'classification request for text-a was not received');
    assert.equal(classifyRequest.json.model, 'classify-model');

    seen.length = 0;
    const systemOne = await client.batchSystemOne([
      { state: 'My invoice was charged twice.', questions: { route: { type: 'choice' } } },
    ], fastPreference());
    assert.equal(systemOne.data.length, 1);
    assert.equal(systemOne.data[0].state, 'My invoice was charged twice.');
    assert.equal(systemOne.data[0].answers.route, 'billing');
    assert.equal(seen[0].url, '/v1/systemone');

    let stream;
    try {
      stream = client.batchPostAsCompleted(
        '/stream',
        [{ id: 0 }, { id: 1 }],
        new RequestProcessingPreference(2, 1, 10, undefined, undefined, undefined, undefined, undefined, undefined, 0),
      );
      const first = await stream.next();
      assert.equal(first.done, false);
      assert.equal(first.value.index, 1);
      assert.deepEqual(first.value.data, { id: 1 });
      assert.equal(first.value.responseHeaders['x-result'], '1');
      assert.ok(first.value.duration >= 0);
      releaseSlow();
      const rest = [];
      for await (const entry of stream) rest.push(entry.index);
      assert.deepEqual(rest, [0]);
    } finally {
      releaseSlow();
      await stream?.return();
    }

    const tokens = ['stale', 'fresh'];
    const optionsLog = [];
    const credentialClient = new PerformanceClient(baseUrl, undefined, 1, undefined, undefined, undefined, {
      accessToken: async (options) => {
        optionsLog.push(options);
        return { token: tokens.shift() };
      },
    });
    seen.length = 0;
    await assert.rejects(
      () => credentialClient.batchPost('/auth', [{}], fastPreference()),
      /401/,
    );
    const retried = await credentialClient.batchPost('/auth', [{}], fastPreference());
    assert.equal(retried.data[0].ok, true);
    assert.equal(retried.data[0].authorization, 'Bearer fresh');
    assert.deepEqual(seen.map((entry) => entry.headers.authorization), ['Bearer stale', 'Bearer fresh']);
    assert.deepEqual(optionsLog, [{}, { refusedToken: 'stale' }]);

    const failingClient = new PerformanceClient(baseUrl, undefined, 1, undefined, undefined, undefined, {
      accessToken: async () => {
        throw new Error('identity provider unavailable');
      },
    });
    seen.length = 0;
    await assert.rejects(
      () => failingClient.batchPost('/auth', [{}], fastPreference()),
      /identity provider unavailable/,
    );
    assert.equal(seen.length, 0);

    seen.length = 0;
    const traceParent = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';
    const tracePreference = fastPreference();
    tracePreference.traceContext = { traceparent: traceParent, tracestate: 'vendor=value' };
    assert.deepEqual(tracePreference.traceContext, { traceparent: traceParent, tracestate: 'vendor=value' });
    await client.batchPost('/echo', [{}], tracePreference);
    tracePreference.traceContext = undefined;
    assert.ok(tracePreference.traceContext == null);
    await client.batchPost('/echo', [{}], tracePreference);
    assert.equal(seen[0].headers.traceparent, traceParent);
    assert.equal(seen[0].headers.tracestate, 'vendor=value');
    assert.equal(seen[1].headers.traceparent, undefined);
    assert.equal(seen[1].headers.tracestate, undefined);

    seen.length = 0;
    const batchKeyPreference = fastPreference();
    assert.equal(batchKeyPreference.sendBatchKey, false);
    batchKeyPreference.sendBatchKey = true;
    assert.equal(batchKeyPreference.sendBatchKey, true);
    await client.batchPost('/echo', [{}, {}, {}], batchKeyPreference);
    await client.batchPost('/echo', [{}], fastPreference());
    const keyed = seen.slice(0, 3);
    const keys = new Set(keyed.map((entry) => entry.headers['x-baseten-batch-key']));
    assert.equal(keys.size, 1);
    const [batchKey] = keys;
    assert.ok(batchKey);
    for (const entry of keyed) {
      assert.ok(entry.headers['x-baseten-customer-request-id'].startsWith(`${batchKey}-`));
    }
    assert.equal(seen[3].headers['x-baseten-batch-key'], undefined);

    seen.length = 0;
    const msgpackPreference = fastPreference();
    msgpackPreference.requestBodyFormat = 'msgpack';
    const msgpack = await client.batchPost('/msgpack', [{ x: 1 }], msgpackPreference);
    assert.equal(msgpack.data[0].contentType, 'application/msgpack');
    assert.equal(msgpack.data[0].accept, 'application/json, application/msgpack');
    assert.equal(msgpack.data[0].body, '81a17801');
  } finally {
    releaseSlow();
    await closeServer(server);
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      exports: true,
      preference: true,
      cancellation: true,
      validation: true,
      batchPost: true,
      methods: true,
      embeddings: true,
      rerank: true,
      classify: true,
      systemOne: true,
      streamedResponses: true,
      credentials: true,
      traceContext: true,
      batchKey: true,
      msgpack: true,
    },
    assets: [],
  };
}
