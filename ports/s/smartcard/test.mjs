// @test-platforms: openharmony
// @test-platform-reason: The port ships a source-built OpenHarmony arm64 N-API addon with bundled pcsc-lite libraries and marks the package os/cpu as openharmony/arm64; desktop consumers keep the upstream source build, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'smartcard';
const portPackage = '@ohos-npm-ports/smartcard';
const bundledFiles = [
  'build/Release/smartcard_napi.node',
  'build/Release/libpcsclite_real.so.1',
];

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} must be ELF`);
  assert.equal(header[4], 2, `${file} must be 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, message, timeout = 3000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(10);
  }
  throw new Error(message);
}

function makeMockCard(protocol = 1) {
  return {
    protocol,
    connected: true,
    atr: Buffer.from([0x3b, 0x8f]),
    transmitCalls: [],
    controlCalls: [],
    statusCalls: 0,
    disconnectCalls: [],
    reconnectCalls: [],
    async transmit(command, options) {
      this.transmitCalls.push({ command: Buffer.from(command), options });
      return Buffer.from([0x90, 0x00]);
    },
    async control(code, data) {
      this.controlCalls.push({ code, data: data ? Buffer.from(data) : data });
      return Buffer.from([0x01, 0x02]);
    },
    getStatus() {
      this.statusCalls += 1;
      return { state: 0x20, protocol: this.protocol, atr: this.atr };
    },
    disconnect(disposition) {
      this.disconnectCalls.push(disposition);
      this.connected = false;
    },
    async reconnect(shareMode, protocol, initialization) {
      this.reconnectCalls.push({ shareMode, protocol, initialization });
      this.protocol = protocol ?? this.protocol;
      return this.protocol;
    },
  };
}

export default async function test({ projectDir, mode, version, revision, requirePackage }) {
  const packageRoot = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/lib/index.js');
  assert.equal(pkg.types, 'dist/lib/index.d.ts');

  let serviceAvailable = false;
  let context = null;
  let monitorChecked = false;
  let t0Checked = false;
  let cardWrapperChecked = false;
  let controlCodesChecked = false;
  let errorsChecked = false;
  let devicesEventsChecked = false;
  let devicesFallbackChecked = false;
  let devicesStopChecked = false;
  let devicesServiceErrorChecked = false;
  let bundledLibrariesLoaded = false;
  let addonPath = '';

  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.scripts, undefined, 'install-time scripts must be removed');
    assert.equal(pkg.dependencies?.['node-addon-api'], undefined, 'build-only dependency must be removed');
    assert.deepEqual(pkg.files, ['dist/lib', 'build/Release', 'README.md', 'LICENSE']);
    assert.equal(existsSync(join(packageRoot, 'binding.gyp')), false);
    assert.equal(existsSync(join(packageRoot, 'src')), false);
    assert.equal(existsSync(join(packageRoot, 'node_modules')), false);
    for (const file of bundledFiles) {
      assert.ok(existsSync(join(packageRoot, file)), `${file} is missing from the installed package`);
      assertAarch64Elf(join(packageRoot, file));
    }
    assert.ok(
      existsSync(join(packageRoot, 'build', 'Release', 'libpcsclite_real.so.1')),
      'missing bundled libpcsclite_real.so.1',
    );
    addonPath = join(packageRoot, 'build', 'Release', 'smartcard_napi.node');
  }

  const smartcard = requirePackage(upstream);
  for (const name of ['Context', 'Reader', 'Card', 'ReaderMonitor', 'Devices', 'CardWrapper']) {
    assert.equal(typeof smartcard[name], 'function', `missing export ${name}`);
  }
  for (const name of [
    'transmitWithAutoResponse',
    'buildGetResponseCommand',
    'correctLeInCommand',
    'wrapCard',
    'SCARD_CTL_CODE',
    'parseFeatures',
    'createPCSCError',
    'toPCSCError',
  ]) {
    assert.equal(typeof smartcard[name], 'function', `missing export ${name}`);
  }

  assert.equal(smartcard.SCARD_SHARE_EXCLUSIVE, 1);
  assert.equal(smartcard.SCARD_SHARE_SHARED, 2);
  assert.equal(smartcard.SCARD_SHARE_DIRECT, 3);
  assert.equal(smartcard.SCARD_PROTOCOL_T0, 1);
  assert.equal(smartcard.SCARD_PROTOCOL_T1, 2);
  assert.equal(smartcard.SCARD_PROTOCOL_RAW, 4);
  assert.equal(smartcard.SCARD_PROTOCOL_UNDEFINED, 0);
  assert.equal(smartcard.SCARD_LEAVE_CARD, 0);
  assert.equal(smartcard.SCARD_RESET_CARD, 1);
  assert.equal(smartcard.SCARD_UNPOWER_CARD, 2);
  assert.equal(smartcard.SCARD_EJECT_CARD, 3);
  assert.equal(smartcard.SCARD_STATE_PRESENT, 0x20);

  if (mode === 'overrides') {
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.includes(addonPath.replaceAll('\\', '/')),
      `packaged addon was not loaded: ${sharedObjects.join(', ')}`,
    );
    assert.ok(
      sharedObjects.some((file) => file.endsWith('/build/Release/libpcsclite_real.so.1')),
      `bundled pcsc-lite delegate was not loaded: ${sharedObjects.join(', ')}`,
    );
    bundledLibrariesLoaded = true;
  }

  // Native Context behavior when the PC/SC daemon is absent or running.
  try {
    context = new smartcard.Context();
    serviceAvailable = true;
  } catch (error) {
    assert.ok(error instanceof smartcard.ServiceNotRunningError, 'Context must throw ServiceNotRunningError without pcscd');
    assert.equal(error.name, 'ServiceNotRunningError');
    assert.equal(error.code, 0x8010001d);
    assert.match(error.message, /PC\/SC service not running/);
  }
  if (context) {
    assert.equal(context.isValid, true);
    const readers = context.listReaders();
    assert.ok(Array.isArray(readers), 'listReaders must return an array');
    const states = await context.waitForChange([], 20);
    assert.deepEqual(states, [], 'waitForChange with no readers and a short timeout must return []');
    context.close();
    assert.equal(context.isValid, false);
    assert.throws(
      () => context.listReaders(),
      (error) => error instanceof smartcard.PCSCError && error.code === 0x80100003,
    );
  }

  // Native ReaderMonitor performs real thread-safe event delivery.
  const monitor = new smartcard.ReaderMonitor();
  assert.equal(monitor.isRunning, false);
  const monitorEvents = [];
  let monitorResolve;
  const monitorEvent = new Promise((resolve) => {
    monitorResolve = resolve;
  });
  monitor.start((event) => {
    monitorEvents.push(event);
    monitorResolve(event);
  });
  assert.equal(monitor.isRunning, true);
  assert.throws(() => monitor.start(() => {}), /Monitor is already running/);
  if (!serviceAvailable) {
    const firstEvent = await Promise.race([monitorEvent, delay(3000).then(() => null)]);
    assert.ok(firstEvent, 'ReaderMonitor must emit an error event when pcscd is unavailable');
    assert.equal(firstEvent.type, 'error');
    assert.equal(firstEvent.code, 0x8010001d);
    assert.match(firstEvent.reader, /PC\/SC service not running/);
  } else {
    await delay(50);
  }
  monitor.stop();
  assert.equal(monitor.isRunning, false);
  monitorChecked = true;

  // T=0 protocol helpers.
  assert.deepEqual([...smartcard.buildGetResponseCommand(0x1c)], [0x00, 0xc0, 0x00, 0x00, 0x1c]);
  assert.deepEqual(
    [...smartcard.correctLeInCommand(Buffer.from([0x00, 0xa4, 0x04, 0x00]), 0x0e)],
    [0x00, 0xa4, 0x04, 0x00, 0x0e],
  );
  assert.deepEqual(
    [...smartcard.correctLeInCommand(Buffer.from([0x00, 0xa4, 0x04, 0x00, 0x04]), 0x10)],
    [0x00, 0xa4, 0x04, 0x00, 0x10],
  );
  assert.deepEqual(
    [...smartcard.correctLeInCommand(Buffer.from([0x00, 0xa4, 0x04, 0x00, 0x02, 0xaa, 0xbb]), 0x08)],
    [0x00, 0xa4, 0x04, 0x00, 0x02, 0xaa, 0xbb, 0x08],
  );
  assert.deepEqual(
    [...smartcard.correctLeInCommand(Buffer.from([0x00, 0xa4, 0x04, 0x00, 0x02, 0xaa, 0xbb, 0x00]), 0x09)],
    [0x00, 0xa4, 0x04, 0x00, 0x02, 0xaa, 0xbb, 0x09],
  );
  const malformed = Buffer.from([0x00, 0xa4, 0x04, 0x00, 0x00, 0x00, 0x01, 0x00]);
  assert.deepEqual([...smartcard.correctLeInCommand(malformed, 0x20)], [...malformed]);

  const rawCard = {
    calls: [],
    async transmit(command, options) {
      this.calls.push({ command: Buffer.from(command), options });
      return Buffer.from([0x90, 0x00]);
    },
  };
  const rawResponse = await smartcard.transmitWithAutoResponse(rawCard, [0x00, 0xa4, 0x04, 0x00], {});
  assert.deepEqual([...rawResponse], [0x90, 0x00]);
  assert.equal(rawCard.calls.length, 1);
  assert.deepEqual([...rawCard.calls[0].command], [0x00, 0xa4, 0x04, 0x00]);

  const chainCard = {
    calls: [],
    async transmit(command, options) {
      this.calls.push({ command: Buffer.from(command), options });
      if (this.calls.length === 1) return Buffer.from([0xaa, 0xbb, 0x61, 0x02]);
      return Buffer.from([0xcc, 0xdd, 0x90, 0x00]);
    },
  };
  const chainResponse = await smartcard.transmitWithAutoResponse(
    chainCard,
    [0x00, 0xa4, 0x04, 0x00, 0x0e],
    { autoGetResponse: true },
  );
  assert.deepEqual([...chainResponse], [0xaa, 0xbb, 0xcc, 0xdd, 0x90, 0x00]);
  assert.equal(chainCard.calls.length, 2);
  assert.deepEqual([...chainCard.calls[1].command], [0x00, 0xc0, 0x00, 0x00, 0x02]);
  assert.equal(chainCard.calls[1].options.autoGetResponse, true);

  const leCard = {
    calls: [],
    async transmit(command, options) {
      this.calls.push({ command: Buffer.from(command), options });
      if (this.calls.length === 1) return Buffer.from([0x6c, 0x10]);
      return Buffer.from([0xab, 0x90, 0x00]);
    },
  };
  const leResponse = await smartcard.transmitWithAutoResponse(
    leCard,
    [0x00, 0xb0, 0x00, 0x00, 0x04],
    { autoGetResponse: true },
  );
  assert.deepEqual([...leResponse], [0xab, 0x90, 0x00]);
  assert.equal(leCard.calls.length, 2);
  assert.deepEqual([...leCard.calls[1].command], [0x00, 0xb0, 0x00, 0x00, 0x10]);

  const loopingCard = {
    calls: 0,
    async transmit() {
      this.calls += 1;
      return Buffer.from([0x61, 0x00]);
    },
  };
  await assert.rejects(
    smartcard.transmitWithAutoResponse(loopingCard, [0x00, 0xa4, 0x04, 0x00], { autoGetResponse: true }),
    /no progress/,
  );
  assert.ok(loopingCard.calls > 1, 'looping card should be retried before failing');
  t0Checked = true;

  // Card wrapper delegates and retries unresponsive reconnects.
  const nativeCard = makeMockCard(smartcard.SCARD_PROTOCOL_T0);
  const wrapped = smartcard.wrapCard(nativeCard);
  assert.equal(wrapped.protocol, smartcard.SCARD_PROTOCOL_T0);
  assert.equal(wrapped.connected, true);
  assert.deepEqual([...wrapped.atr], [0x3b, 0x8f]);
  const wrappedResponse = await wrapped.transmit([0x00, 0xa4, 0x04, 0x00]);
  assert.deepEqual([...wrappedResponse], [0x90, 0x00]);
  assert.equal(nativeCard.transmitCalls.length, 1);
  assert.deepEqual([...await wrapped.control(0x42000d48, [0x01])], [0x01, 0x02]);
  assert.equal(nativeCard.controlCalls.length, 1);
  assert.equal(wrapped.getStatus().protocol, smartcard.SCARD_PROTOCOL_T0);
  assert.equal(nativeCard.statusCalls, 1);
  assert.equal(await wrapped.reconnect(2, 3, 1), smartcard.SCARD_PROTOCOL_T0 | smartcard.SCARD_PROTOCOL_T1);
  wrapped.disconnect(1);
  assert.equal(nativeCard.disconnectCalls.at(-1), 1);
  assert.equal(wrapped.connected, false);

  const fallbackCard = makeMockCard(smartcard.SCARD_PROTOCOL_T0);
  let reconnectAttempt = 0;
  fallbackCard.reconnect = async function reconnect(shareMode, protocol, initialization) {
    reconnectAttempt += 1;
    this.reconnectCalls.push({ shareMode, protocol, initialization });
    if (reconnectAttempt === 1) {
      throw new smartcard.PCSCError('Card is unresponsive', 0x80100066);
    }
    this.protocol = protocol;
    return protocol;
  };
  const fallbackWrapped = smartcard.wrapCard(fallbackCard);
  assert.equal(
    await fallbackWrapped.reconnect(2, 3, 1),
    smartcard.SCARD_PROTOCOL_T0,
    'unresponsive reconnect must retry with the active protocol',
  );
  assert.deepEqual(
    fallbackCard.reconnectCalls.map((call) => call.protocol),
    [3, smartcard.SCARD_PROTOCOL_T0],
  );
  cardWrapperChecked = true;

  // Control code generation and TLV feature parsing.
  assert.equal(smartcard.SCARD_CTL_CODE(3400), 0x42000d48);
  assert.equal(smartcard.CM_IOCTL_GET_FEATURE_REQUEST, 0x42000d48);
  const features = smartcard.parseFeatures(Buffer.from([
    smartcard.FEATURE_VERIFY_PIN_DIRECT, 4, 0x42, 0x00, 0x0d, 0x48,
    smartcard.FEATURE_MODIFY_PIN_DIRECT, 4, 0x42, 0x00, 0x0d, 0x50,
    smartcard.FEATURE_ABORT, 2, 0xaa, 0xbb,
    smartcard.FEATURE_GET_KEY, 4, 0x42,
  ]));
  assert.equal(features.get(smartcard.FEATURE_VERIFY_PIN_DIRECT), 0x42000d48);
  assert.equal(features.get(smartcard.FEATURE_MODIFY_PIN_DIRECT), 0x42000d50);
  assert.equal(features.has(smartcard.FEATURE_ABORT), false);
  assert.equal(features.has(smartcard.FEATURE_GET_KEY), false);
  controlCodesChecked = true;

  // Typed error mapping.
  const cases = [
    [0x80100069, 'CardRemovedError'],
    [0x8010000a, 'TimeoutError'],
    [0x8010002e, 'NoReadersError'],
    [0x8010001d, 'ServiceNotRunningError'],
    [0x8010001e, 'ServiceNotRunningError'],
    [0x8010000b, 'SharingViolationError'],
  ];
  for (const [code, name] of cases) {
    const error = smartcard.createPCSCError('message', code);
    assert.equal(error.name, name);
    assert.equal(error.code, code);
    assert.ok(error instanceof smartcard.PCSCError);
  }
  const generic = smartcard.createPCSCError('generic', 0x80100003);
  assert.equal(generic.name, 'PCSCError');
  const upgraded = smartcard.toPCSCError(Object.assign(new Error('removed'), { code: 0x80100069 }));
  assert.ok(upgraded instanceof smartcard.CardRemovedError);
  const untouched = new Error('plain');
  assert.equal(smartcard.toPCSCError(untouched), untouched);
  errorsChecked = true;

  // Devices high-level event flow with injected native-compatible doubles.
  class MockContext {
    static instances = [];
    constructor() {
      this.valid = true;
      this.readers = [];
      this.closeCount = 0;
      MockContext.instances.push(this);
    }
    get isValid() {
      return this.valid;
    }
    listReaders() {
      if (!this.valid) throw new smartcard.PCSCError('Invalid handle', 0x80100003);
      return this.readers;
    }
    close() {
      this.valid = false;
      this.closeCount += 1;
    }
  }
  class MockMonitor {
    static instances = [];
    constructor() {
      this.running = false;
      this.callback = null;
      this.stopCount = 0;
      MockMonitor.instances.push(this);
    }
    get isRunning() {
      return this.running;
    }
    start(callback) {
      if (this.running) throw new Error('Monitor is already running');
      this.callback = callback;
      this.running = true;
    }
    stop() {
      this.running = false;
      this.stopCount += 1;
    }
    emit(event) {
      this.callback?.(event);
    }
  }
  class MockReader {
    constructor(name, nativeCard) {
      this.name = name;
      this.state = smartcard.SCARD_STATE_PRESENT;
      this.atr = Buffer.from([0x3b, 0x8f]);
      this.nativeCard = nativeCard;
      this.connectCalls = [];
      this.connectErrors = [];
    }
    async connect(shareMode, protocol) {
      this.connectCalls.push([shareMode, protocol]);
      if (this.connectErrors.length > 0) throw this.connectErrors.shift();
      return this.nativeCard;
    }
  }

  const devices = new smartcard.Devices({
    Context: MockContext,
    ReaderMonitor: MockMonitor,
    SCARD_STATE_PRESENT: smartcard.SCARD_STATE_PRESENT,
    SCARD_SHARE_SHARED: smartcard.SCARD_SHARE_SHARED,
    SCARD_PROTOCOL_T0: smartcard.SCARD_PROTOCOL_T0,
    SCARD_PROTOCOL_T1: smartcard.SCARD_PROTOCOL_T1,
  });
  const deviceEvents = [];
  for (const eventName of ['reader-attached', 'reader-detached', 'card-inserted', 'card-removed', 'error']) {
    devices.on(eventName, (payload) => deviceEvents.push({ eventName, payload }));
  }
  devices.start();
  const devicesContext = MockContext.instances.at(-1);
  const devicesMonitor = MockMonitor.instances.at(-1);
  assert.equal(devicesMonitor.running, true);
  assert.ok(devicesContext instanceof MockContext);

  const nativeCardA = makeMockCard(smartcard.SCARD_PROTOCOL_T0);
  const readerA = new MockReader('Reader A', nativeCardA);
  devicesContext.readers = [readerA];
  devicesMonitor.emit({
    type: 'reader-attached',
    reader: readerA.name,
    state: smartcard.SCARD_STATE_PRESENT,
    atr: readerA.atr,
  });
  await waitFor(() => deviceEvents.some((entry) => entry.eventName === 'card-inserted'), 'card-inserted event missing');
  const inserted = deviceEvents.find((entry) => entry.eventName === 'card-inserted').payload;
  assert.ok(inserted.card instanceof smartcard.CardWrapper);
  assert.equal(inserted.reader.name, readerA.name);
  assert.deepEqual(readerA.connectCalls, [[2, 3]]);
  assert.equal(devices.getCard(readerA.name), inserted.card);
  assert.equal(devices.getCards().size, 1);
  assert.equal(devices.listReaders().length, 1);

  devicesMonitor.emit({ type: 'card-removed', reader: readerA.name, state: 0x10, atr: null });
  await waitFor(() => deviceEvents.some((entry) => entry.eventName === 'card-removed'), 'card-removed event missing');
  assert.equal(devices.getCard(readerA.name), null);
  assert.equal(devices.getCards().size, 0);
  assert.equal(nativeCardA.disconnectCalls.length, 1);

  devicesMonitor.emit({ type: 'reader-detached', reader: readerA.name, state: 0, atr: null });
  await waitFor(() => deviceEvents.some((entry) => entry.eventName === 'reader-detached'), 'reader-detached event missing');

  const nativeCardB = makeMockCard(smartcard.SCARD_PROTOCOL_T0);
  const readerB = new MockReader('Reader B', nativeCardB);
  readerB.connectErrors.push(new smartcard.PCSCError('Card is unresponsive', 0x80100066));
  devicesContext.readers = [readerB];
  devicesMonitor.emit({
    type: 'reader-attached',
    reader: readerB.name,
    state: smartcard.SCARD_STATE_PRESENT,
    atr: readerB.atr,
  });
  await waitFor(
    () => deviceEvents.filter((entry) => entry.eventName === 'card-inserted').length === 2,
    'fallback card-inserted event missing',
  );
  assert.deepEqual(readerB.connectCalls, [
    [2, 3],
    [2, smartcard.SCARD_PROTOCOL_T0],
  ]);

  devicesMonitor.emit({ type: 'error', reader: 'No readers available', state: 0, atr: null, code: 0x8010002e });
  await waitFor(
    () => deviceEvents.some((entry) => entry.eventName === 'error' && entry.payload instanceof smartcard.NoReadersError),
    'monitor error event missing',
  );
  devices.stop();
  assert.equal(devicesMonitor.stopCount, 1);
  assert.equal(devicesContext.closeCount, 1);
  assert.equal(devices.getCards().size, 0);
  assert.equal(nativeCardB.disconnectCalls.length, 1);
  devicesEventsChecked = true;
  devicesFallbackChecked = true;
  devicesStopChecked = true;

  class FailingContext {
    constructor() {
      throw new smartcard.ServiceNotRunningError();
    }
  }
  const failingDevices = new smartcard.Devices({
    Context: FailingContext,
    ReaderMonitor: MockMonitor,
  });
  assert.throws(() => failingDevices.start(), (error) => error instanceof smartcard.ServiceNotRunningError);
  const failingWithListener = new smartcard.Devices({
    Context: FailingContext,
    ReaderMonitor: MockMonitor,
  });
  const serviceErrors = [];
  failingWithListener.on('error', (error) => serviceErrors.push(error));
  failingWithListener.start();
  assert.equal(serviceErrors.length, 0, 'start with ServiceNotRunningError and an error listener must wait for recovery');
  failingWithListener.stop();
  devicesServiceErrorChecked = true;

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      addonLoaded: bundledLibrariesLoaded,
      bundledLibrariesLoaded,
      serviceAvailable,
      contextChecked: true,
      monitorChecked,
      t0Checked,
      cardWrapperChecked,
      controlCodesChecked,
      errorsChecked,
      devicesEventsChecked,
      devicesFallbackChecked,
      devicesStopChecked,
      devicesServiceErrorChecked,
    },
    assets: [],
  };
}
