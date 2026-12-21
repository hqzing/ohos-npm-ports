import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';

const upstream = 'tdl';
const portPackage = '@ohos-npm-ports/tdl';
const addonExports = [
  'tdoCreate', 'tdoSend', 'tdoReceive', 'tdoExecute', 'tdoDestroy',
  'tdnInit', 'tdnRef', 'tdnUnref', 'tdnCreateClientId', 'tdnSend', 'tdnReceive',
  'tdnExecute', 'setLogMessageCallback', 'loadTdjson',
];

const mockSource = String.raw`#include <stddef.h>
#include <stdio.h>
#include <string.h>

typedef void (*td_log_callback)(int verbosity, const char *message);
static td_log_callback log_callback;
static int next_client_id = 1;
static char response_buffer[4096];

static int contains(const char *haystack, const char *needle) {
  return haystack != NULL && strstr(haystack, needle) != NULL;
}

const char *td_execute(const char *request);

void *td_json_client_create(void) { return (void *)&next_client_id; }
void td_json_client_send(void *client, const char *request) { (void)client; (void)request; }
const char *td_json_client_receive(void *client, double timeout) { (void)client; (void)timeout; return NULL; }
const char *td_json_client_execute(void *client, const char *request) {
  (void)client;
  return td_execute(request);
}
void td_json_client_destroy(void *client) { (void)client; }

int td_create_client_id(void) { return next_client_id++; }
void td_send(int client_id, const char *request) { (void)client_id; (void)request; }
const char *td_receive(double timeout) { (void)timeout; return NULL; }

const char *td_execute(const char *request) {
  if (contains(request, "\"@type\":\"testTdlPortLog\"")) {
    if (log_callback != NULL) log_callback(3, "tdl-port-mock-log");
    return "{\"@type\":\"ok\"}";
  }
  if (contains(request, "\"@type\":\"testTdlPortEcho\"")) {
    snprintf(response_buffer, sizeof(response_buffer),
      "{\"@type\":\"testResponse\",\"received\":true,\"nested\":[{\"@type\":\"item\",\"value\":7}]}");
    return response_buffer;
  }
  if (contains(request, "\"@type\":\"getOption\"")) {
    snprintf(response_buffer, sizeof(response_buffer),
      "{\"@type\":\"optionValue\",\"name\":\"version\",\"value\":{\"@type\":\"optionValueString\",\"value\":\"1.8.61\"}}");
    return response_buffer;
  }
  return "{\"@type\":\"ok\"}";
}

void td_set_log_message_callback(int max_verbosity, td_log_callback callback) {
  (void)max_verbosity;
  log_callback = callback;
}
`;

function assertElfAarch64(file) {
  const header = readFileSync(file).subarray(0, 20);
  assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', 'addon must be ELF');
  assert.equal(header[4], 2, 'addon must be 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
}

export default async function test({ requirePackage, resolvePackage, run, mode, version, revision }) {
  const manifestPath = resolvePackage('tdl/package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/index.js');
  assert.equal(pkg.types, 'index.d.ts');

  const packageRoot = dirname(manifestPath);
  const packageRequire = createRequire(manifestPath);
  const nodeGypBuild = packageRequire('node-gyp-build');
  const resolvedBinding = nodeGypBuild.resolve(packageRoot);
  assert.ok(existsSync(resolvedBinding), `missing native binding: ${resolvedBinding}`);
  assert.ok(lstatSync(resolvedBinding).isFile(), 'native binding must be a regular file');
  assert.ok(
    resolvedBinding.startsWith(join(packageRoot, 'prebuilds')),
    `binding must come from packaged prebuilds: ${resolvedBinding}`,
  );
  if (process.platform === 'openharmony') {
    assert.equal(resolvedBinding, join(packageRoot, 'prebuilds', 'openharmony-arm64', 'tdl.node'));
    assertElfAarch64(resolvedBinding);
  }

  const addon = packageRequire(resolvedBinding);
  for (const name of addonExports) {
    assert.equal(typeof addon[name], 'function', `missing addon export ${name}`);
  }
  assert.throws(
    () => addon.loadTdjson(join(packageRoot, 'definitely-missing-tdjson.so')),
    /Dynamic Loading Error/,
  );

  const tdl = requirePackage(upstream);
  for (const name of [
    'configure', 'init', 'execute', 'setLogMessageCallback',
    'createClient', 'createBareClient', 'TDLibError', 'UnknownError',
  ]) {
    assert.equal(typeof tdl[name], 'function', `missing public export ${name}`);
  }
  const tdError = new tdl.TDLibError(400, 'Bad Request');
  assert.equal(tdError.name, 'TDLibError');
  assert.equal(tdError.code, 400);
  assert.equal(tdError._, 'error');
  assert.equal(tdError.toString(), 'TDLibError: 400 Bad Request');
  const unknown = new tdl.UnknownError('boom');
  assert.equal(unknown.name, 'UnknownError');
  assert.equal(unknown.message, 'boom');

  const report = {
    name: pkg.name,
    version: pkg.version,
    binding: relative(packageRoot, resolvedBinding).split(sep).join('/'),
    addon: true,
    execute: false,
    callback: false,
    mockLibrary: false,
  };

  if (process.platform === 'win32') return { result: report, assets: [] };

  const tempDir = mkdtempSync(join(tmpdir(), 'tdl-port-'));
  try {
    const sourcePath = join(tempDir, 'mock_tdjson.c');
    const libraryName = process.platform === 'darwin' ? 'libtdjson.dylib' : 'libtdjson.so';
    const libraryPath = join(tempDir, libraryName);
    writeFileSync(sourcePath, mockSource);
    const compileArgs = process.platform === 'darwin'
      ? ['-dynamiclib', '-fPIC', '-O2', '-o', libraryPath, sourcePath]
      : ['-shared', '-fPIC', '-O2', '-o', libraryPath, sourcePath];
    run('cc', compileArgs, { cwd: tempDir, capture: true });
    assert.ok(existsSync(libraryPath), 'mock tdjson library was not compiled');

    tdl.configure({ libdir: tempDir, verbosityLevel: 'default' });
    tdl.init();
    assert.throws(() => tdl.configure({ verbosityLevel: 0 }), /already initialized/);

    const option = tdl.execute({ _: 'getOption', name: 'version' });
    assert.equal(option._, 'optionValue');
    assert.equal(option.name, 'version');
    assert.equal(option.value._, 'optionValueString');
    assert.equal(option.value.value, '1.8.61');

    const echo = tdl.execute({ _: 'testTdlPortEcho', payload: { nested: [{ _: 'x' }] } });
    assert.equal(echo._, 'testResponse');
    assert.equal(echo.received, true);
    assert.equal(echo.nested.length, 1);
    assert.equal(echo.nested[0]._, 'item');
    assert.equal(echo.nested[0].value, 7);

    const seen = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('log callback timed out')), 5000);
      tdl.setLogMessageCallback(5, (level, message) => {
        clearTimeout(timer);
        resolve({ level, message });
      });
      const response = tdl.execute({ _: 'testTdlPortLog' });
      assert.equal(response._, 'ok');
    });
    assert.deepEqual(seen, { level: 3, message: 'tdl-port-mock-log' });
    tdl.setLogMessageCallback(5, null);

    report.execute = true;
    report.callback = true;
    report.mockLibrary = true;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  return { result: report, assets: [] };
}
