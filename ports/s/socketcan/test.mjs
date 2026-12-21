// @test-platforms: openharmony,linux
// @test-platform-reason: Upstream socketcan targets Linux only; this port adds source-built OpenHarmony AArch64 prebuilds while preserving Linux node-gyp builds, so functional runtime verification covers Linux and OpenHarmony.
import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = 'socketcan';
const portPackage = '@ohos-npm-ports/socketcan';

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = readFileSync(file).subarray(0, 20);
  assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', `${file} must be an ELF file`);
  assert.equal(header[4], 2, `${file} must be 64-bit`);
  assert.equal(header[5], 1, `${file} must be little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

function makeChannel() {
  const sent = [];
  const listeners = [];
  const channel = {
    addListener(event, callback, instance) {
      assert.equal(event, 'onMessage');
      assert.equal(typeof callback, 'function');
      listeners.push({ callback, instance });
      return this;
    },
    send(frame) {
      sent.push(frame);
      return frame;
    },
  };
  return {
    sent,
    dispatch(frame) {
      assert.equal(listeners.length, 1, 'database service must register one onMessage listener');
      const { callback, instance } = listeners[0];
      callback.call(instance, frame);
    },
    channel,
  };
}

function testNativeSignals(signalsAddon) {
  assert.equal(typeof signalsAddon.decodeSignal, 'function');
  assert.equal(typeof signalsAddon.encodeSignal, 'function');

  assert.deepEqual(signalsAddon.decodeSignal(Buffer.from([0x12, 0x34]), 0, 16, true, false), [13330, 0]);
  assert.deepEqual(signalsAddon.decodeSignal(Buffer.from([0x12, 0x34]), 0, 16, false, false), [4660, 0]);

  const signed = Buffer.alloc(8);
  signalsAddon.encodeSignal(signed, 0, 8, true, 1, -2);
  assert.equal(signed[0], 0xfe);
  assert.deepEqual(signalsAddon.decodeSignal(signed, 0, 8, true, 1), [-2, 0]);

  const float32 = Buffer.alloc(8);
  signalsAddon.encodeSignal(float32, 0, 32, true, 2, -12.5);
  assert.equal(float32.subarray(0, 4).toString('hex'), '000048c1');
  assert.deepEqual(signalsAddon.decodeSignal(float32, 0, 32, true, 2), [-12.5, 0]);

  const float64 = Buffer.alloc(8);
  signalsAddon.encodeSignal(float64, 0, 64, true, 3, Math.PI);
  assert.equal(float64.subarray(0, 8).toString('hex'), '182d4454fb210940');
  assert.deepEqual(signalsAddon.decodeSignal(float64, 0, 64, true, 3), [Math.PI, 0]);

  const uint64 = Buffer.alloc(8);
  signalsAddon.encodeSignal(uint64, 0, 64, true, 0, 0x89abcdef, 0x01234567);
  assert.equal(uint64.toString('hex'), 'efcdab8967452301');
  assert.deepEqual(signalsAddon.decodeSignal(uint64, 0, 64, true, 0), [2309737967, 19088743]);

  assert.throws(
    () => signalsAddon.decodeSignal('not-a-buffer', 0, 8, true, 0),
    /Invalid argument/,
  );
}

export default function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/socketcan.js');

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.os) && pkg.os.includes('openharmony'));
    assert.ok(pkg.os.includes('linux'));
    assert.equal(pkg.scripts?.install, 'node install.js');
    assert.equal(pkg.scripts?.prepare, undefined);
    assert.equal(pkg.packageManager, undefined);
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes('install.js'));
    assert.ok(pkg.files.includes('prebuilds'));
    assert.ok(!pkg.files.includes('build'));
    const installSource = readFileSync(join(packageDir, 'install.js'), 'utf8');
    assert.match(installSource, /process\.platform === 'openharmony'/);
    assert.match(installSource, /node-gyp\/bin\/node-gyp\.js/);
  }

  const openHarmonyPrebuild = process.platform === 'openharmony' && mode === 'overrides';
  const addonDirectory = process.platform === 'openharmony'
    ? join(packageDir, 'prebuilds', 'openharmony-arm64')
    : join(packageDir, 'build', 'Release');
  const expectedCan = join(addonDirectory, 'can.node');
  const expectedSignals = join(addonDirectory, 'can_signals.node');

  if (openHarmonyPrebuild) {
    assert.throws(() => lstatSync(join(packageDir, 'build')), /ENOENT/);
    assertAarch64Elf(expectedCan);
    assertAarch64Elf(expectedSignals);
  }

  const socketcan = requirePackage(upstream);
  assert.equal(typeof socketcan.createRawChannel, 'function');
  assert.equal(typeof socketcan.createRawChannelWithOptions, 'function');
  assert.equal(typeof socketcan.DatabaseService, 'function');
  assert.equal(typeof socketcan.Signal, 'function');
  assert.equal(typeof socketcan.Message, 'function');
  assert.equal(typeof socketcan.parseNetworkDescription, 'function');
  assert.equal(typeof socketcan.kcd.parseKcdFile, 'function');
  assert.deepEqual(socketcan.SignalType, {
    UNSIGNED: 0,
    SIGNED: 1,
    FLOAT32: 2,
    FLOAT64: 3,
  });

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedAddons = Object.keys(projectRequire.cache)
    .map((file) => file.replaceAll('\\', '/'))
    .filter((file) => file.endsWith('/can.node') || file.endsWith('/can_signals.node'))
    .sort();
  const normalizedCan = expectedCan.replaceAll('\\', '/');
  const normalizedSignals = expectedSignals.replaceAll('\\', '/');
  assert.ok(loadedAddons.includes(normalizedCan), `loader did not load ${normalizedCan}`);
  assert.ok(loadedAddons.includes(normalizedSignals), `loader did not load ${normalizedSignals}`);

  const nativeCan = requirePackage(expectedCan);
  assert.equal(typeof nativeCan.RawChannel, 'function');
  const nativeSignals = requirePackage(expectedSignals);
  testNativeSignals(nativeSignals);

  assert.throws(
    () => socketcan.createRawChannel('missing-can-interface-for-test'),
    /Error while creating channel/,
  );
  assert.throws(
    () => socketcan.createRawChannelWithOptions('missing-can-interface-for-test', {}),
    /Error while creating channel/,
  );
  assert.throws(
    () => socketcan.createRawChannel(123),
    /First argument must be a string/,
  );

  const network = socketcan.parseNetworkDescription(
    join(packageDir, 'samples', 'can_definition_sample.kcd'),
  );
  assert.deepEqual(Object.keys(network.buses).sort(), ['Comfort', 'Instrumentation', 'Motor']);
  assert.equal(network.buses.Motor.messages.length, 7);
  assert.equal(network.buses.Instrumentation.messages.length, 6);
  assert.equal(network.buses.Comfort.messages.length, 12);
  assert.equal(network.nodes['5'].name, 'CruiseControl');
  assert.ok(network.nodes['5'].buses.Motor.produces.includes(0x37f));

  const motorChannel = makeChannel();
  const motor = new socketcan.DatabaseService(motorChannel.channel, network.buses.Motor);
  const cruise = motor.messages.CruiseControlStatus;
  const speed = cruise.signals.SpeedKm;
  let speedUpdates = 0;
  let speedChanges = 0;
  speed.onUpdate(() => {
    speedUpdates += 1;
  });
  speed.onChange(() => {
    speedChanges += 1;
  });
  cruise.signals.CCEnabled.update(1);
  cruise.signals.CCActivated.update(0);
  speed.update(-20);
  assert.equal(speedUpdates, 1);
  assert.equal(speedChanges, 1);
  motor.send('CruiseControlStatus');
  assert.equal(motorChannel.sent.length, 1);
  const cruiseFrame = motorChannel.sent[0];
  assert.equal(cruiseFrame.id, 0x37f);
  assert.equal(cruiseFrame.ext, false);
  assert.equal(cruiseFrame.rtr, false);
  assert.equal(cruiseFrame.data.subarray(0, 2).toString('hex'), 'b103');
  motorChannel.dispatch(cruiseFrame);
  assert.equal(speed.value, -20);
  assert.equal(cruise.signals.CCEnabled.value, 1);
  assert.equal(speedUpdates, 2);
  assert.equal(speedChanges, 1);
  motorChannel.dispatch({ id: 0x37f, ext: false, rtr: true, data: Buffer.alloc(0) });
  assert.equal(speedUpdates, 2);
  motorChannel.dispatch({ id: 0x123, ext: false, rtr: false, data: Buffer.alloc(8) });
  assert.equal(speedUpdates, 2);
  assert.throws(() => motor.send('MissingMessage'), /not defined/);

  const abs = motor.messages.ABS;
  abs.signals.SpeedKm.update(100);
  abs.signals.OutsideTemp.update(-10);
  abs.signals.Info0.update(7);
  abs.signals.Info2.update(0x42);
  abs.signals.Info3.update(0x99);
  motor.send('ABS.1');
  const absFrame = motorChannel.sent[1];
  assert.equal(absFrame.id, 0x0b2);
  assert.equal(absFrame.data[2] & 0x03, 1);
  motorChannel.dispatch(absFrame);
  assert.equal(abs.signals.SpeedKm.value, 100);
  assert.equal(abs.signals.OutsideTemp.value, -10);
  assert.equal(abs.signals.Info0.value, 7);
  assert.equal(abs.signals.Info2.value, 0x42);
  assert.equal(abs.signals.Info3.value, 0x99);

  const comfortChannel = makeChannel();
  const comfort = new socketcan.DatabaseService(comfortChannel.channel, network.buses.Comfort);
  const dateTime = comfort.messages.DateTime;
  dateTime.signals.Day.update(7);
  dateTime.signals.Month.update(12);
  dateTime.signals.Year.update(26);
  dateTime.signals.Weekday.update(3);
  dateTime.signals.Hour.update(14);
  dateTime.signals.Minute.update(30);
  dateTime.signals.Second.update(45);
  comfort.send('DateTime');
  const dateTimeFrame = comfortChannel.sent[0];
  assert.equal(dateTimeFrame.id, 0xda7e);
  assert.equal(dateTimeFrame.ext, true);
  comfortChannel.dispatch(dateTimeFrame);
  for (const [name, value] of [
    ['Day', 7],
    ['Month', 12],
    ['Year', 26],
    ['Weekday', 3],
    ['Hour', 14],
    ['Minute', 30],
    ['Second', 45],
  ]) {
    assert.equal(dateTime.signals[name].value, value, `extended frame signal ${name} mismatch`);
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      buses: Object.keys(network.buses).length,
      messages: Object.values(network.buses).reduce((total, bus) => total + bus.messages.length, 0),
      nativeSignals: true,
      roundTrip: true,
      multiplexing: true,
      extendedFrame: true,
      openHarmonyPrebuild,
    },
    assets: [],
  };
}
