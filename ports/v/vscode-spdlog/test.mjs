// @test-platforms: openharmony
// @test-platform-reason: The port publishes a source-built OpenHarmony arm64 native addon; no desktop prebuilds are bundled, so functional verification runs on the target platform while desktop consumers continue using upstream.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@vscode/spdlog';
const portPackage = '@ohos-npm-ports/vscode-spdlog';

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage('@vscode/spdlog/package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (process.platform === 'openharmony') {
    const packageDir = dirname(manifestPath);
    const addon = join(packageDir, 'build', 'Release', 'spdlog.node');
    assert.ok(existsSync(addon), 'missing packaged OpenHarmony arm64 addon');
    const header = readFileSync(addon).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', 'addon must be ELF');
    assert.equal(header[4], 2, 'addon must be 64-bit');
    assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
    assert.notEqual(pkg.gypfile, true, 'install-time node-gyp rebuild must be disabled');
    for (const hook of ['preinstall', 'install', 'postinstall']) {
      assert.equal(pkg.scripts?.[hook], undefined, `unexpected ${hook} script`);
    }
  }

  const spdlog = requirePackage(upstream);
  if (process.platform === 'openharmony') {
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.some((file) => file.endsWith('/build/Release/spdlog.node')),
      `bindings loader did not select packaged OpenHarmony addon: ${sharedObjects.join(', ')}`,
    );
  }

  assert.equal(spdlog.version, 11200);
  for (const name of ['Logger', 'setLevel', 'setFlushOn', 'createRotatingLogger', 'createAsyncRotatingLogger']) {
    assert.equal(typeof spdlog[name], 'function', `missing export: ${name}`);
  }

  const tempDirectory = mkdtempSync(join(tmpdir(), 'vscode-spdlog-port-'));
  try {
    const stdoutLogger = new spdlog.Logger('stdout_async', 'port-stdout-probe', '', 0, 0);
    stdoutLogger.setLevel(6);
    stdoutLogger.critical('suppressed probe');
    assert.equal(stdoutLogger.getLevel(), 6);
    stdoutLogger.drop();

    const syncFile = join(tempDirectory, 'sync.log');
    const syncLogger = await spdlog.createRotatingLogger('sync', syncFile, 1024 * 1024, 3);
    assert.ok(existsSync(syncFile), 'rotating logger factory must create the log file');
    syncLogger.setPattern('%v');
    syncLogger.info('hello from OpenHarmony');
    syncLogger.flush();
    syncLogger.drop();
    assert.equal(readFileSync(syncFile, 'utf8'), 'hello from OpenHarmony\n');

    const levelLogger = await spdlog.createRotatingLogger('levels', join(tempDirectory, 'levels.log'), 1024 * 1024, 2);
    for (const level of [0, 1, 2, 3, 4, 5, 6]) {
      levelLogger.setLevel(level);
      assert.equal(levelLogger.getLevel(), level);
    }
    assert.throws(() => levelLogger.setLevel(7), /Invalid level/);
    assert.throws(() => levelLogger.setLevel(-1), /Invalid level/);
    assert.throws(() => levelLogger.info(42), /Provide a message to log/);
    levelLogger.drop();

    const severityFile = join(tempDirectory, 'severity.log');
    const severityLogger = await spdlog.createAsyncRotatingLogger('severity', severityFile, 1024 * 1024, 2);
    severityLogger.setLevel(0);
    severityLogger.setPattern('%+');
    severityLogger.trace('trace message');
    severityLogger.debug('debug message');
    severityLogger.info('info message');
    severityLogger.warn('warn message');
    severityLogger.error('error message');
    severityLogger.critical('critical message');
    severityLogger.flush();
    severityLogger.drop();
    const severityLines = readFileSync(severityFile, 'utf8').trimEnd().split('\n');
    for (const [method, label] of [
      ['trace', 'trace'],
      ['debug', 'debug'],
      ['info', 'info'],
      ['warn', 'warning'],
      ['error', 'error'],
      ['critical', 'critical'],
    ]) {
      assert.ok(
        severityLines.some((line) => line.endsWith(`[severity] [${label}] ${method} message`)),
        `missing ${method} log line`,
      );
    }

    const flushFile = join(tempDirectory, 'flush.log');
    spdlog.setFlushOn(3);
    const flushLogger = await spdlog.createRotatingLogger('flushon', flushFile, 1024 * 1024, 2);
    flushLogger.warn('flushed warning');
    assert.ok(readFileSync(flushFile, 'utf8').endsWith('[flushon] [warning] flushed warning\n'));
    flushLogger.drop();

    const patternFile = join(tempDirectory, 'pattern.log');
    const patternLogger = await spdlog.createRotatingLogger('pattern', patternFile, 1024 * 1024, 2);
    patternLogger.setPattern('%v');
    patternLogger.info('raw pattern output');
    patternLogger.flush();
    patternLogger.drop();
    assert.equal(readFileSync(patternFile, 'utf8'), 'raw pattern output\n');

    const clearFile = join(tempDirectory, 'clear.log');
    const clearLogger = await spdlog.createRotatingLogger('clear', clearFile, 1024 * 1024, 2);
    clearLogger.setPattern('%+');
    clearLogger.clearFormatters();
    clearLogger.info('Cleared: ');
    clearLogger.info('concatenated');
    clearLogger.flush();
    clearLogger.drop();
    assert.equal(readFileSync(clearFile, 'utf8'), 'Cleared: concatenated');

    const unicodeFile = join(tempDirectory, 'abcdø', 'test.log');
    const unicodeLogger = await spdlog.createAsyncRotatingLogger('unicode', unicodeFile, 1024 * 1024, 2);
    unicodeLogger.setPattern('%v');
    unicodeLogger.info('unicode path');
    unicodeLogger.flush();
    unicodeLogger.drop();
    assert.equal(readFileSync(unicodeFile, 'utf8'), 'unicode path\n');

    const rotateFile = join(tempDirectory, 'rotate.log');
    const rotateLogger = await spdlog.createRotatingLogger('rotate', rotateFile, 128, 2);
    rotateLogger.setPattern('%v');
    for (let index = 0; index < 200; index += 1) {
      rotateLogger.info(`rotation-message-${String(index).padStart(3, '0')}`);
    }
    rotateLogger.flush();
    rotateLogger.drop();
    const rotatedFiles = readdirSync(tempDirectory).filter((name) => name.startsWith('rotate') && name.endsWith('.log'));
    assert.ok(rotatedFiles.length >= 2, `expected rotated log files, got ${rotatedFiles.join(', ')}`);
    assert.ok(rotatedFiles.length <= 3, `too many rotated log files: ${rotatedFiles.join(', ')}`);

    spdlog.setLevel(2);
    spdlog.setFlushOn(0);

    return {
      result: {
        version: spdlog.version,
        nativeAddon: process.platform === 'openharmony' ? 'build/Release/spdlog.node' : 'upstream',
        syncRotating: true,
        asyncRotating: true,
        severityLevels: 6,
        setFlushOn: true,
        pattern: true,
        clearFormatters: true,
        unicodePath: true,
        rotatedFiles: rotatedFiles.length,
      },
      assets: [],
    };
  } finally {
    rmSync(tempDirectory, { recursive: true, force: true });
  }
}
