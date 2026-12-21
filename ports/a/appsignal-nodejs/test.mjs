import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@appsignal/nodejs';
const portPackage = '@ohos-npm-ports/appsignal-nodejs';

function verifyPackagedFiles(packageDir, agentVersion) {
  const addonPath = join(packageDir, 'build', 'Release', 'extension.node');
  const agentPath = join(packageDir, 'ext', 'appsignal-agent');
  const reportPath = join(packageDir, 'ext', 'install.report');
  for (const file of [addonPath, agentPath, reportPath]) {
    assert.ok(existsSync(file), `missing packaged file: ${file}`);
    const stat = lstatSync(file);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), `packaged file must be regular: ${file}`);
    assert.ok(stat.size > 0, `packaged file is empty: ${file}`);
  }
  assert.notEqual(lstatSync(agentPath).mode & 0o111, 0, 'agent must be executable');
  assert.ok(!existsSync(join(packageDir, 'ext', 'libappsignal.a')), 'build-time static library must not be published');
  assert.ok(!existsSync(join(packageDir, 'ext', 'appsignal.h')), 'build-time header must not be published');
  const elf = readFileSync(addonPath);
  assert.equal(elf.subarray(0, 4).toString('hex'), '7f454c46');
  assert.equal(elf[4], 2);
  assert.equal(elf.readUInt16LE(18), 183);
  assert.ok(elf.includes(Buffer.from('.note.ohos.ident')), 'addon must be linked for OpenHarmony');
  const report = JSON.parse(readFileSync(reportPath, 'utf8'));
  assert.equal(report.result.status, 'success');
  assert.equal(report.build.source, 'local');
  assert.equal(report.build.architecture, 'arm64');
  assert.equal(report.build.target, 'openharmony');
  assert.equal(report.build.agent_version, agentVersion);
}

function verifyNativeAddon(native) {
  for (const name of ['extension', 'span', 'datamap', 'dataarray', 'metrics']) {
    assert.equal(typeof native[name], 'object', `missing native namespace ${name}`);
  }
  assert.equal(typeof native.extension.start, 'function');
  assert.equal(typeof native.extension.stop, 'function');
  assert.equal(typeof native.extension.diagnoseRaw, 'function');
  assert.equal(typeof native.extension.runningInContainer(), 'boolean');

  const map = native.datamap.create();
  native.datamap.setString('framework', 'OpenHarmony', map);
  native.datamap.setInteger('answer', 42, map);
  native.datamap.setFloat('ratio', 1.5, map);
  native.datamap.setBoolean('enabled', true, map);
  native.datamap.setNull('empty', map);
  assert.deepEqual(JSON.parse(native.datamap.toJson(map)), {
    framework: 'OpenHarmony',
    answer: 42,
    ratio: 1.5,
    enabled: true,
    empty: null,
  });
  const nested = native.datamap.create();
  const nestedValue = native.datamap.create();
  native.datamap.setString('layer', 'native', nestedValue);
  native.datamap.setData('nested', nestedValue, nested);
  assert.deepEqual(JSON.parse(native.datamap.toJson(nested)), {
    nested: { layer: 'native' },
  });

  const arrayItem = native.datamap.create();
  native.datamap.setString('arrayKey', 'arrayValue', arrayItem);
  const array = native.dataarray.create();
  native.dataarray.appendString('item', array);
  native.dataarray.appendInteger(3, array);
  native.dataarray.appendFloat(2.25, array);
  native.dataarray.appendBoolean(false, array);
  native.dataarray.appendNull(array);
  native.dataarray.appendData(arrayItem, array);
  assert.deepEqual(JSON.parse(native.dataarray.toJson(array)), [
    'item', 3, 2.25, false, null,
    { arrayKey: 'arrayValue' },
  ]);

  const span = native.extension.createOpenTelemetrySpan(
    '0011223344556677',
    '',
    '8899aabbccddeeff',
    1700000000,
    0,
    1700000001,
    0,
    'port-span',
    nested,
    'instrumentation-test',
  );
  const spanJson = JSON.parse(native.span.spanToJSON(span));
  assert.equal(spanJson.span_id, '0011223344556677');
  assert.equal(spanJson.trace_id, '8899aabbccddeeff');
  assert.equal(spanJson.parent_span_id, '');
  assert.equal(spanJson.name, 'port-span');
  assert.equal(spanJson.closed, false);
  native.span.addSpanError(span, 'PortError', 'OpenHarmony test error', array);
  const erroredSpan = JSON.parse(native.span.spanToJSON(span));
  assert.equal(erroredSpan.error.name, 'PortError');
  assert.equal(erroredSpan.error.message, 'OpenHarmony test error');
  native.span.closeSpan(span);
}

function verifyAgentBoot(run, packageDir, agentVersion, projectDir) {
  const tempRoot = mkdtempSync(join(tmpdir(), 'appsignal-port-'));
  try {
    const appDir = join(tempRoot, 'app');
    const logDir = join(tempRoot, 'log');
    const workDir = join(tempRoot, 'work');
    mkdirSync(appDir, { recursive: true });
    mkdirSync(logDir, { recursive: true });
    mkdirSync(workDir, { recursive: true });
    const scriptPath = join(tempRoot, 'boot-agent.cjs');
    writeFileSync(scriptPath, `
      const assert = require('node:assert/strict');
      const wrapper = require(process.argv[2]);
      assert.equal(wrapper.isLoaded, true, 'extension wrapper did not load the native addon');
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      (async () => {
        let report;
        try {
          wrapper.extension.start();
          const deadline = Date.now() + 10000;
          while (Date.now() < deadline) {
            try {
              report = JSON.parse(wrapper.extension.diagnoseRaw());
              if (
                report.agent?.boot?.started?.result === true &&
                report.extension?.config?.valid?.result === true
              ) {
                break;
              }
            } catch {}
            await wait(100);
          }
          assert.equal(report?.extension?.config?.valid?.result, true, 'extension config invalid');
          assert.equal(report?.agent?.boot?.started?.result, true, 'agent did not boot');
          assert.equal(report?.agent?.logger?.started?.result, true, 'agent logger did not start');
          assert.equal(report?.agent?.lock_path?.created?.result, true, 'agent lock path unavailable');
        } finally {
          try { wrapper.extension.stop(); } catch {}
        }
        console.log(JSON.stringify({
          extensionConfig: report.extension.config.valid.result,
          agentBoot: report.agent.boot.started.result,
          agentLogger: report.agent.logger.started.result,
          agentLock: report.agent.lock_path.created.result,
        }));
        process.exit(0);
      })().catch((error) => {
        console.error(error);
        process.exit(1);
      });
    `);
    const wrapperPath = join(packageDir, 'dist', 'extension_wrapper.js');
    const output = run(process.execPath, [scriptPath, wrapperPath], {
      cwd: projectDir,
      capture: true,
      timeout: 30000,
      env: {
        _APPSIGNAL_ACTIVE: 'true',
        _APPSIGNAL_PUSH_API_KEY: 'port-test-key',
        _APPSIGNAL_APP_NAME: 'openharmony-port-test',
        _APPSIGNAL_APP_ENV: 'test',
        _APPSIGNAL_APP_PATH: appDir,
        _APPSIGNAL_LOG_PATH: logDir,
        _APPSIGNAL_AGENT_PATH: join(packageDir, 'ext'),
        _APPSIGNAL_WORKING_DIRECTORY_PATH: workDir,
        _APPSIGNAL_AGENT_VERSION: agentVersion,
        _APPSIGNAL_ENABLE_HOST_METRICS: 'false',
        _APPSIGNAL_ENABLE_MINUTELY_PROBES: 'false',
        _APPSIGNAL_ENABLE_STATSD: 'false',
        _APPSIGNAL_ENABLE_NGINX_METRICS: 'false',
        _APPSIGNAL_SEND_ENVIRONMENT_METADATA: 'false',
        _APPSIGNAL_LOG: 'stdout',
      },
    });
    const summary = JSON.parse(output.stdout.trim().split('\n').at(-1));
    assert.deepEqual(summary, {
      extensionConfig: true,
      agentBoot: true,
      agentLogger: true,
      agentLock: true,
    });
  } finally {
    rmSync(tempRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

export default async function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const appsignal = requirePackage(upstream);
  const { Extension } = requirePackage(`${upstream}/dist/extension.js`);
  const { AGENT_VERSION } = requirePackage(`${upstream}/scripts/extension/support/constants.js`);
  const extensionLoaded = Extension.isLoaded;

  if (mode === 'overrides' && process.platform === 'openharmony') {
    verifyPackagedFiles(packageDir, AGENT_VERSION);
  }
  if (process.platform === 'openharmony' || ['darwin', 'linux', 'freebsd'].includes(process.platform)) {
    assert.equal(extensionLoaded, true, 'AppSignal native extension failed to load');
  }

  let nativeVerified = false;
  let agentBootVerified = false;
  if (extensionLoaded) {
    const native = requirePackage(join(packageDir, 'build', 'Release', 'extension.node'));
    verifyNativeAddon(native);
    nativeVerified = true;
    const extension = new Extension();
    assert.equal(typeof extension.runningInContainer(), 'boolean');
    verifyAgentBoot(run, packageDir, AGENT_VERSION, projectDir);
    agentBootVerified = true;
  }

  const diagnoseBin = join(packageDir, pkg.bin['appsignal-diagnose']);
  const diagnoseOutput = run(process.execPath, [diagnoseBin, '--no-send-report'], {
    cwd: projectDir,
    capture: true,
    timeout: 30000,
    input: '',
    env: {
      APPSIGNAL_ACTIVE: 'false',
      APPSIGNAL_PUSH_API_ENDPOINT: 'http://127.0.0.1:1',
    },
  }).stdout;
  assert.ok(diagnoseOutput.includes(`Agent version: '${AGENT_VERSION}'`), 'diagnose CLI did not report agent version');
  assert.ok(
    diagnoseOutput.includes(`Extension loaded: ${extensionLoaded}`),
    'diagnose CLI did not report extension load state',
  );
  assert.ok(
    diagnoseOutput.includes(`Operating System: '${process.platform}'`),
    'diagnose CLI did not report the running operating system',
  );

  assert.equal(typeof appsignal.Appsignal, 'function');
  assert.equal(typeof appsignal.setTag, 'function');
  assert.equal(typeof appsignal.setError, 'function');
  const client = new appsignal.Appsignal({
    name: 'port-test-app',
    pushApiKey: 'port-test-key',
    active: false,
  });
  assert.equal(client.isActive, false);
  assert.equal(typeof client.metrics().setGauge, 'function');
  assert.equal(typeof client.metrics().incrementCounter, 'function');
  assert.equal(typeof client.metrics().addDistributionValue, 'function');

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      extensionLoaded,
      nativeAddon: nativeVerified,
      agentBoot: agentBootVerified,
      diagnoseCli: true,
      publicApi: true,
      agentVersion: AGENT_VERSION,
    },
    assets: [],
  };
}
