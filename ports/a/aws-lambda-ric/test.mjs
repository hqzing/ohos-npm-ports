// @test-platforms: openharmony
// @test-platform-reason: Upstream builds its native client only on Linux/macOS through install scripts and publishes no prebuilds; Windows install fails. This port ships an OpenHarmony-built addon, so functional runtime verification targets OpenHarmony while the generic install matrix still validates the package elsewhere.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { closeSync, existsSync, lstatSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = 'aws-lambda-ric';
const portPackage = '@ohos-npm-ports/aws-lambda-ric';
const traceId = 'Root=1-5759e988-bd862e3fe1be46a994272793';
const functionArn = 'arn:aws:lambda:us-east-1:123456789012:function:ric-port';
const clientContext = { client: { app_title: 'ohos-port' }, custom: { port: 'aws-lambda-ric' } };
const identity = { identityId: 'us-east-1:1234', identityPoolId: 'us-east-1:pool' };

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

function readRequestBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    request.on('data', (chunk) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

async function startRuntimeServer(invocations) {
  const queue = [...invocations];
  const pendingNext = [];
  const nextRequests = [];
  const invocationRequests = [];
  const initRequests = [];
  const waiters = [];
  const notify = () => {
    for (const check of [...waiters]) check();
  };
  const waitFor = (predicate, timeout = 20000) => new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      const index = waiters.indexOf(check);
      if (index >= 0) waiters.splice(index, 1);
    };
    const check = () => {
      if (!predicate()) return;
      cleanup();
      resolve();
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('Timed out waiting for Lambda Runtime API requests'));
    }, timeout);
    waiters.push(check);
    check();
  });
  const server = createServer(async (request, response) => {
    if (request.method === 'GET' && request.url === '/2018-06-01/runtime/invocation/next') {
      nextRequests.push({ headers: request.headers });
      notify();
      if (queue.length === 0) {
        pendingNext.push(response);
        return;
      }
      const invocation = queue.shift();
      response.writeHead(200, {
        'Content-Type': 'application/json',
        'lambda-runtime-aws-request-id': invocation.id,
        'lambda-runtime-deadline-ms': String(Date.now() + 300000),
        'lambda-runtime-trace-id': traceId,
        'lambda-runtime-invoked-function-arn': functionArn,
        'lambda-runtime-client-context': JSON.stringify(clientContext),
        'lambda-runtime-cognito-identity': JSON.stringify(identity),
        'lambda-runtime-aws-tenant-id': 'tenant-ohos',
      });
      response.end(JSON.stringify(invocation.event));
      return;
    }
    if (request.method === 'POST' && request.url === '/2018-06-01/runtime/init/error') {
      const rawBody = await readRequestBody(request);
      let body;
      try { body = JSON.parse(rawBody); } catch { body = undefined; }
      initRequests.push({ headers: request.headers, rawBody, body });
      response.writeHead(202, { 'Content-Length': '0' });
      response.end();
      notify();
      return;
    }
    const match = /^\/2018-06-01\/runtime\/invocation\/([^/]+)\/(response|error)$/.exec(request.url);
    if (request.method === 'POST' && match) {
      const rawBody = await readRequestBody(request);
      let body;
      try { body = JSON.parse(rawBody); } catch { body = undefined; }
      invocationRequests.push({
        kind: match[2],
        id: decodeURIComponent(match[1]),
        headers: request.headers,
        rawBody,
        body,
      });
      response.writeHead(202, { 'Content-Length': '0' });
      response.end();
      notify();
      return;
    }
    response.writeHead(404, { 'Content-Length': '0' });
    response.end();
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  return {
    port,
    nextRequests,
    invocationRequests,
    initRequests,
    waitFor,
    async close() {
      for (const response of pendingNext.splice(0)) response.destroy();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function runRic(entryPath, taskRoot, handlerName, invocations, options = {}) {
  const runtime = await startRuntimeServer(invocations);
  const environment = { ...process.env };
  for (const name of [
    'AWS_LAMBDA_MAX_CONCURRENCY',
    'AWS_LAMBDA_NODEJS_USE_ALTERNATIVE_CLIENT_1',
    'AWS_LAMBDA_NODEJS_NO_GLOBAL_AWSLAMBDA',
    'AWS_LAMBDA_NODEJS_WORKER_COUNT',
    'AWS_LAMBDA_RUNTIME_VERBOSE',
    'AWS_LAMBDA_LOG_FORMAT',
    'AWS_LAMBDA_LOG_LEVEL',
    'AWS_EXECUTION_ENV',
    '_LAMBDA_TELEMETRY_LOG_FD',
    '_LAMBDA_TELEMETRY_LOG_FD_PROVIDER_SOCKET',
    '_X_AMZN_TRACE_ID',
  ]) {
    delete environment[name];
  }
  Object.assign(environment, {
    AWS_LAMBDA_RUNTIME_API: `127.0.0.1:${runtime.port}`,
    _HANDLER: handlerName,
    LAMBDA_TASK_ROOT: taskRoot,
    AWS_LAMBDA_FUNCTION_NAME: 'ric-port',
    AWS_LAMBDA_FUNCTION_VERSION: '$LATEST',
    AWS_LAMBDA_FUNCTION_MEMORY_SIZE: '256',
    AWS_LAMBDA_LOG_GROUP_NAME: '/aws/lambda/ric-port',
    AWS_LAMBDA_LOG_STREAM_NAME: '2026/01/01/[1]abcdef',
  });
  const child = spawn(process.execPath, [entryPath], {
    cwd: taskRoot,
    env: environment,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => { stdout += chunk; });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  const exitPromise = new Promise((resolve) => {
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  try {
    if (options.initError) {
      await runtime.waitFor(() => runtime.initRequests.length >= 1);
      const exit = await Promise.race([
        exitPromise,
        delay(10000).then(() => { throw new Error('RIC did not exit after init error'); }),
      ]);
      return { runtime, exit, stdout, stderr };
    }
    await runtime.waitFor(() => runtime.invocationRequests.length >= invocations.length).catch((error) => {
      throw new Error(`${error.message}\nRIC stderr:\n${stderr}`);
    });
    child.kill('SIGTERM');
    const exit = await Promise.race([
      exitPromise,
      delay(5000).then(() => {
        child.kill('SIGKILL');
        return exitPromise;
      }),
    ]);
    return { runtime, exit, stdout, stderr };
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await exitPromise;
    throw error;
  } finally {
    await runtime.close();
  }
}

export default async function test({ resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageRoot = dirname(manifestPath);
  const addonPath = join(packageRoot, 'rapid-client.node');
  assert.ok(existsSync(addonPath), `missing native addon: ${addonPath}`);
  const addonStat = lstatSync(addonPath);
  assert.ok(addonStat.isFile() && !addonStat.isSymbolicLink(), 'rapid-client.node must be a regular file');
  assert.ok(statSync(addonPath).size > 0, 'rapid-client.node must not be empty');
  const header = Buffer.alloc(20);
  const descriptor = openSync(addonPath, 'r');
  try {
    readSync(descriptor, header, 0, header.length, 0);
  } finally {
    closeSync(descriptor);
  }
  assert.ok(header.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])), 'rapid-client.node must be ELF');
  assert.equal(header[4], 2, 'rapid-client.node must be 64-bit');
  assert.equal(header[5], 1, 'rapid-client.node must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'rapid-client.node must be AArch64');

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'index.mjs');
    assert.equal(pkg.type, 'module');
    assert.equal(pkg.bin['aws-lambda-ric'], './index.mjs');
    assert.equal(pkg.scripts, undefined, 'port package must not run install scripts');
    assert.equal(pkg.dependencies?.['node-gyp'], undefined, 'node-gyp must not be a runtime dependency');
    assert.equal(pkg.dependencies?.['node-addon-api'], undefined, 'node-addon-api must not be a runtime dependency');
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('rapid-client.node'));
    assert.equal(addonStat.mode & 0o111, 0, 'the native addon must not be executable');
  }

  const binField = pkg.bin;
  const binEntry = typeof binField === 'string' ? binField : binField?.['aws-lambda-ric'];
  assert.equal(typeof binEntry, 'string');
  const entryPath = join(packageRoot, binEntry);
  assert.ok(existsSync(entryPath), `missing CLI entry: ${entryPath}`);

  const taskRoot = mkdtempSync(join(tmpdir(), 'aws-lambda-ric-port-'));
  try {
    writeFileSync(join(taskRoot, 'handler.cjs'), `'use strict';
exports.handler = async (event, context) => {
  if (event.fail) {
    const error = new Error('port failure ' + event.code);
    error.name = 'PortTestError';
    throw error;
  }
  return {
    echo: event,
    context: {
      functionName: context.functionName,
      functionVersion: context.functionVersion,
      memoryLimitInMB: context.memoryLimitInMB,
      logGroupName: context.logGroupName,
      logStreamName: context.logStreamName,
      invokedFunctionArn: context.invokedFunctionArn,
      awsRequestId: context.awsRequestId,
      tenantId: context.tenantId,
      xRayTraceId: context.xRayTraceId,
      clientContext: context.clientContext,
      identity: context.identity,
      remainingPositive: typeof context.getRemainingTimeInMillis === 'function' && context.getRemainingTimeInMillis() > 0
    },
    runtime: {
      xrayEnv: process.env._X_AMZN_TRACE_ID,
      streamifyResponse: typeof globalThis.awslambda?.streamifyResponse === 'function',
      httpResponseStream: typeof globalThis.awslambda?.HttpResponseStream?.from === 'function',
      invokeStore: typeof globalThis.awslambda?.InvokeStore?.getRequestId === 'function'
    }
  };
};
`);

    const events = [
      { id: 'req-success', event: { action: 'echo', message: 'OpenHarmony' } },
      { id: 'req-failure', event: { action: 'fail', fail: true, code: 7 } },
    ];
    const run = await runRic(entryPath, taskRoot, 'handler.handler', events);
    assert.equal(run.runtime.invocationRequests.length, 2);
    const success = run.runtime.invocationRequests.find((entry) => entry.kind === 'response');
    const failure = run.runtime.invocationRequests.find((entry) => entry.kind === 'error');
    assert.ok(success, 'handler success response was not posted');
    assert.ok(failure, 'handler error response was not posted');
    assert.equal(success.id, 'req-success');
    assert.equal(failure.id, 'req-failure');
    assert.match(success.headers['content-type'], /^application\/json/);

    const response = success.body;
    assert.deepEqual(response.echo, events[0].event);
    assert.deepEqual(response.context, {
      functionName: 'ric-port',
      functionVersion: '$LATEST',
      memoryLimitInMB: '256',
      logGroupName: '/aws/lambda/ric-port',
      logStreamName: '2026/01/01/[1]abcdef',
      invokedFunctionArn: functionArn,
      awsRequestId: 'req-success',
      tenantId: 'tenant-ohos',
      xRayTraceId: traceId,
      clientContext,
      identity,
      remainingPositive: true,
    });
    assert.deepEqual(response.runtime, {
      xrayEnv: traceId,
      streamifyResponse: true,
      httpResponseStream: true,
      invokeStore: true,
    });

    assert.equal(failure.body.errorType, 'PortTestError');
    assert.equal(failure.body.errorMessage, 'port failure 7');
    assert.ok(Array.isArray(failure.body.trace) && failure.body.trace.length > 0, 'error response must include a stack trace');
    assert.ok(failure.body.trace.some((line) => String(line).includes('PortTestError')), 'stack trace must include the error type');
    const xrayHeader = failure.headers['lambda-runtime-function-xray-error-cause'];
    assert.equal(typeof xrayHeader, 'string');
    const xray = JSON.parse(xrayHeader);
    assert.equal(xray.exceptions[0].type, 'PortTestError');
    assert.equal(xray.exceptions[0].message, 'port failure 7');
    assert.ok(Array.isArray(xray.exceptions[0].stack) && xray.exceptions[0].stack.length > 0);

    // The default path must use the bundled C++ addon, not the HTTP fallback.
    assert.ok(run.runtime.nextRequests.length >= 2);
    for (const request of run.runtime.nextRequests) {
      assert.match(request.headers['user-agent'] ?? '', /^AWS_Lambda_Cpp\//, 'native client must serve next requests');
    }

    const initRun = await runRic(entryPath, taskRoot, 'missing.handler', [], { initError: true });
    assert.notEqual(initRun.exit.code, 0, 'missing handler must exit with failure');
    assert.equal(initRun.runtime.initRequests.length, 1);
    const initError = initRun.runtime.initRequests[0];
    assert.equal(initError.headers['lambda-runtime-function-error-type'], 'Runtime.ImportModuleError');
    assert.equal(initError.body.errorType, 'Runtime.ImportModuleError');
    assert.match(initError.body.errorMessage, /missing/);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        packageLayout: true,
        nativeAddon: true,
        contextHeaders: true,
        successResponse: true,
        errorResponse: true,
        xrayErrorHeader: true,
        initError: true,
      },
      assets: [],
    };
  } finally {
    rmSync(taskRoot, { recursive: true, force: true });
  }
}
