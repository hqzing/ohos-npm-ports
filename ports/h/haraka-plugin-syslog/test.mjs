import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = 'haraka-plugin-syslog';
const portPackage = '@ohos-npm-ports/haraka-plugin-syslog';
const prebuildRelative = join('prebuilds', 'openharmony-arm64', 'haraka-plugin-syslog.node');

async function waitFor(predicate, message, attempts = 300, interval = 10) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (predicate()) return;
    await new Promise((done) => setTimeout(done, interval));
  }
  throw new Error(message);
}

function closeServer(server) {
  return new Promise((done) => server.close(done));
}

export default async function test({
  importPackage,
  requirePackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);
  const packageRequire = createRequire(manifestPath);

  // The package is ESM, but Haraka's plugin loader and the upstream package
  // tests load it through both require() and import().
  const plugin = await importPackage(upstream);
  const required = requirePackage(upstream);
  assert.equal(required.syslog, plugin.syslog);
  for (const name of ['register', 'init_syslog', 'get_transport', 'get_facility', 'load_syslog_ini', 'syslog']) {
    assert.equal(typeof plugin[name], 'function', `missing plugin export ${name}`);
  }
  await assert.rejects(importPackage(`${upstream}/config/syslog.ini`), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });

  const transport = await import(pathToFileURL(join(packageRoot, 'lib', 'transport.js')).href);
  const posix = transport.loadNative();

  if (process.platform === 'openharmony') {
    assert.ok(posix, 'native syslog addon must load on OpenHarmony');
  }

  if (mode === 'overrides' && process.platform === 'openharmony') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds'),
      'published manifest must include prebuilds');
    assert.equal(pkg.scripts?.install, 'node-gyp-build || echo native syslog not built, use transport=udp or tcp');
    const prebuildPath = join(packageRoot, prebuildRelative);
    assert.ok(existsSync(prebuildPath), 'OpenHarmony prebuild is missing from the installed package');
    const stat = lstatSync(prebuildPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony prebuild is empty');
    assert.equal(stat.mode & 0o111, 0, 'native addon must not be executable');
    const header = readFileSync(prebuildPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony prebuild must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony prebuild must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony prebuild must target AArch64');
    const resolvedPrebuild = packageRequire('node-gyp-build').resolve(packageRoot);
    assert.equal(resolve(resolvedPrebuild), resolve(prebuildPath),
      `node-gyp-build resolved unexpected path: ${resolvedPrebuild}`);
    assert.equal(packageRequire(prebuildPath), posix, 'loader must select the installed OpenHarmony prebuild');
    assert.ok(!existsSync(join(packageRoot, 'build')), 'installed port package must not contain a local build directory');
  }

  let nativeTransportChecked = false;
  if (posix) {
    for (const name of ['openlog', 'syslog', 'closelog']) {
      assert.equal(typeof posix[name], 'function', `missing native export ${name}`);
    }
    assert.equal(posix.level.LOG_EMERG, 0);
    assert.equal(posix.level.LOG_DEBUG, 7);
    assert.equal(posix.facility.LOG_MAIL, 16);
    assert.equal(posix.facility.LOG_LOCAL7, 184);
    assert.equal(posix.option.LOG_PID, 1);
    assert.equal(posix.option.LOG_ODELAY, 4);
    assert.throws(() => posix.syslog('x', 'y'), TypeError);
    assert.throws(() => posix.openlog('x'), TypeError);

    // Verify NativeTransport wiring without depending on syslogd delivery.
    const calls = [];
    const originals = { openlog: posix.openlog, syslog: posix.syslog, closelog: posix.closelog };
    try {
      posix.openlog = (...args) => calls.push(['openlog', ...args]);
      posix.syslog = (...args) => calls.push(['syslog', ...args]);
      posix.closelog = () => calls.push(['closelog']);
      const native = new transport.NativeTransport({
        ident: 'mailer',
        facility: 'LOCAL7',
        pid: true,
        options: ['odelay', 'cons'],
      });
      native.log('WARNING', 'native message');
      native.close();
      assert.deepEqual(calls, [
        ['openlog', 'mailer', posix.option.LOG_PID | posix.option.LOG_ODELAY | posix.option.LOG_CONS, posix.facility.LOG_LOCAL7],
        ['syslog', posix.level.LOG_WARNING, 'native message'],
        ['closelog'],
      ]);
    } finally {
      posix.openlog = originals.openlog;
      posix.syslog = originals.syslog;
      posix.closelog = originals.closelog;
    }

    // Exercise the real addon writer queue as well as the mocked argument path.
    posix.openlog('haraka-port-test', posix.option.LOG_PID, posix.facility.LOG_MAIL);
    posix.syslog(posix.level.LOG_INFO, 'OpenHarmony syslog native addon check');
    posix.closelog();
    nativeTransportChecked = true;
  }

  const makePlugin = (general, network = {}) => {
    const state = {
      hooks: {},
      errors: [],
      config: {
        get: () => ({ general: general ? { ...general } : undefined, network: { ...network } }),
      },
      logerror(message) {
        this.errors.push(String(message));
      },
      register_hook(name, fn) {
        (this.hooks[name] ??= []).push(fn);
      },
      register: plugin.register,
      init_syslog: plugin.init_syslog,
      get_transport: plugin.get_transport,
      get_facility: plugin.get_facility,
      load_syslog_ini: plugin.load_syslog_ini,
      syslog: plugin.syslog,
    };
    return state;
  };

  const empty = makePlugin();
  empty.config.get = () => ({});
  empty.load_syslog_ini();
  assert.deepEqual(empty.cfg.general, {});
  assert.deepEqual(empty.cfg.network, {});

  const transportPlugin = makePlugin({});
  for (const [value, want] of [
    [undefined, 'local'],
    ['UDP', 'udp'],
    [' tcp ', 'tcp'],
    ['syslog', 'local'],
  ]) {
    transportPlugin.cfg = { general: { transport: value }, network: {} };
    assert.equal(transportPlugin.get_transport(), want);
  }

  transportPlugin.cfg = { general: { facility: 'authpriv' }, network: {} };
  assert.equal(transportPlugin.get_facility('udp'), 'AUTHPRIV');
  transportPlugin.cfg = { general: { facility: 'launchd' }, network: {} };
  assert.equal(transportPlugin.get_facility('tcp'), 'MAIL');
  assert.match(transportPlugin.errors.at(-1), /facility=LAUNCHD is not a syslog facility, using MAIL/);
  if (posix) {
    transportPlugin.cfg = { general: { facility: 'cron' }, network: {} };
    assert.equal(transportPlugin.get_facility('local'), 'CRON');
    transportPlugin.cfg = { general: { facility: 'bogus' }, network: {} };
    assert.equal(transportPlugin.get_facility('local'), 'MAIL');
  }

  const localPlugin = makePlugin({
    name: 'mailer',
    facility: 'local0',
    pid: true,
    odelay: true,
    transport: 'local',
  });
  localPlugin.register();
  assert.ok(localPlugin.hooks.log.includes('syslog'));
  if (posix) {
    assert.ok(localPlugin.transport instanceof transport.NativeTransport);
    localPlugin.transport.close();
  } else {
    assert.equal(localPlugin.transport, undefined);
    assert.match(localPlugin.errors[0], /native syslog addon is not built/);
  }

  const badPort = makePlugin({ name: 'haraka', facility: 'MAIL', transport: 'udp' }, { port: 70000 });
  badPort.register();
  assert.equal(badPort.transport, undefined);
  assert.match(badPort.errors[0], /not a port from 1 to 65535/);
  badPort.syslog(() => {}, {}, { level: 'INFO', data: 'no transport' });

  // Hook severity mapping, control-character sanitization, and always_ok.
  const logged = [];
  const hookPlugin = makePlugin({ name: 'haraka', facility: 'MAIL', transport: 'udp' }, { port: 9 });
  hookPlugin.cfg = { general: { always_ok: false }, network: {} };
  hookPlugin.transport = {
    log: (...args) => logged.push(args),
    close: () => {},
  };
  const levelMap = {
    INFO: 'INFO',
    NOTICE: 'NOTICE',
    WARN: 'WARNING',
    ERROR: 'ERR',
    CRIT: 'CRIT',
    ALERT: 'ALERT',
    EMERG: 'EMERG',
    DATA: 'DEBUG',
    PROTOCOL: 'DEBUG',
    DEBUG: 'DEBUG',
    SOMETHINGELSE: 'DEBUG',
  };
  for (const [level, expected] of Object.entries(levelMap)) {
    let action;
    hookPlugin.syslog((code) => {
      action = code;
    }, {}, { level, data: 'payload' });
    assert.deepEqual(logged.at(-1), [expected, 'payload']);
    assert.equal(action, undefined);
  }
  hookPlugin.syslog(() => {}, {}, { data: 'no level' });
  assert.deepEqual(logged.at(-1), ['DEBUG', 'no level']);
  hookPlugin.syslog(() => {}, {}, { level: 'warn', data: 'lc' });
  assert.deepEqual(logged.at(-1), ['WARNING', 'lc']);
  hookPlugin.syslog(() => {}, {}, { level: 'INFO', data: 'safe\nattacker\rline\x00\x07end' });
  assert.deepEqual(logged.at(-1), ['INFO', 'safe attacker line  end']);
  hookPlugin.syslog(() => {}, {}, { level: 'INFO', data: 'col1\tcol2' });
  assert.deepEqual(logged.at(-1), ['INFO', 'col1\tcol2']);
  hookPlugin.syslog(() => {}, {}, { level: 'INFO', data: null });
  assert.deepEqual(logged.at(-1), ['INFO', '']);
  hookPlugin.cfg.general.always_ok = true;
  let alwaysOk;
  hookPlugin.syslog((code) => {
    alwaysOk = code;
  }, {}, { level: 'INFO', data: 'ok' });
  assert.notEqual(alwaysOk, undefined);

  // RFC 5424 and BSD RFC 3164 formatting.
  const when = new Date(2026, 0, 5, 9, 4, 3, 21);
  const host = os.hostname().replace(/[^\x21-\x7e]/g, '_');
  const rfc5424 = new transport.NetworkTransport('udp', { ident: 'haraka', facility: 'MAIL', pid: true });
  rfc5424.close();
  assert.equal(
    rfc5424.format_message('WARNING', 'hello', when),
    `<20>1 ${when.toISOString()} ${host} haraka ${process.pid} - - hello`,
  );
  const rfc5424NoPid = new transport.NetworkTransport('udp', { ident: 'my haraka', facility: 'LOCAL7' });
  rfc5424NoPid.close();
  assert.equal(
    rfc5424NoPid.format_message('EMERG', 'x', when),
    `<184>1 ${when.toISOString()} ${host} my_haraka - - - x`,
  );
  const rfc3164 = new transport.NetworkTransport('udp', {
    ident: 'haraka',
    facility: 'MAIL',
    pid: true,
    format: 'rfc3164',
  });
  rfc3164.close();
  assert.equal(
    rfc3164.format_message('INFO', 'hello', when),
    `<22>Jan  5 09:04:03 ${host} haraka[${process.pid}]: hello`,
  );
  assert.match(rfc5424.format_message('NOPE', 'x', when), /^<23>1 /);

  // UDP transport: real plugin hook to a local RFC 5426 receiver.
  const udpReceived = [];
  const udpServer = dgram.createSocket('udp4');
  udpServer.on('message', (message) => udpReceived.push(message.toString()));
  await new Promise((done, fail) => {
    udpServer.once('error', fail);
    udpServer.bind(0, '127.0.0.1', done);
  });
  const udpPort = udpServer.address().port;
  const udpPlugin = makePlugin(
    { name: 'haraka', facility: 'MAIL', transport: 'udp' },
    { host: '127.0.0.1', port: udpPort },
  );
  udpPlugin.register();
  try {
    udpPlugin.syslog(() => {}, {}, { level: 'ERROR', data: 'over udp' });
    await waitFor(() => udpReceived.length > 0, 'UDP syslog message was not received');
    assert.match(udpReceived[0], /^<19>1 \S+ \S+ haraka - - - over udp$/);
    const truncated = transport.createTransport('udp', {
      ident: 'h',
      facility: 'MAIL',
      host: '127.0.0.1',
      port: udpPort,
    });
    truncated.log('INFO', 'é'.repeat(10000));
    await waitFor(() => udpReceived.length > 1, 'truncated UDP syslog message was not received');
    truncated.close();
    assert.ok(Buffer.byteLength(udpReceived[1]) <= 8192);
    assert.ok(!udpReceived[1].includes('\ufffd'));
  } finally {
    udpPlugin.transport?.close();
    await closeServer(udpServer);
  }

  // TCP transport: real plugin hook to a local octet-counted RFC 6587 receiver.
  const sockets = [];
  let tcpData = '';
  const tcpServer = net.createServer((socket) => {
    sockets.push(socket);
    socket.on('data', (chunk) => {
      tcpData += chunk;
    });
  });
  await new Promise((done, fail) => {
    tcpServer.once('error', fail);
    tcpServer.listen(0, '127.0.0.1', done);
  });
  const tcpPort = tcpServer.address().port;
  const tcpPlugin = makePlugin(
    { name: 'haraka', facility: 'MAIL', transport: 'tcp' },
    { host: '127.0.0.1', port: tcpPort },
  );
  tcpPlugin.register();
  try {
    tcpPlugin.syslog(() => {}, {}, { level: 'INFO', data: 'first' });
    await waitFor(() => tcpData.includes('first'), 'TCP syslog first message was not received');
    tcpPlugin.syslog(() => {}, {}, { level: 'WARNING', data: 'sécond' });
    await waitFor(() => tcpData.includes('sécond'), 'TCP syslog second message was not received');
    const frames = [];
    let rest = Buffer.from(tcpData);
    while (rest.length) {
      const space = rest.indexOf(0x20);
      assert.notEqual(space, -1, 'TCP frame is missing its octet count');
      const length = Number(rest.subarray(0, space).toString());
      assert.ok(Number.isInteger(length) && length > 0, 'TCP frame has an invalid octet count');
      frames.push(rest.subarray(space + 1, space + 1 + length).toString());
      rest = rest.subarray(space + 1 + length);
    }
    assert.equal(frames.length, 2);
    assert.match(frames[0], / - - first$/);
    assert.match(frames[1], / - - sécond$/);
  } finally {
    tcpPlugin.transport?.close();
    for (const socket of sockets) socket.destroy();
    await closeServer(tcpServer);
  }

  return {
    result: {
      native: Boolean(posix),
      nativeTransport: nativeTransportChecked,
      pluginExports: true,
      hookMapping: true,
      udp: true,
      tcp: true,
      formats: true,
    },
    assets: [],
  };
}
