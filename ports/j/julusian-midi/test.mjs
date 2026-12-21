import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@julusian/midi';
const portPackage = '@ohos-npm-ports/julusian-midi';

function assertRegularFile(file, executable = true) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  if (!executable) {
    assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  }
  return stat;
}

function assertAarch64Elf(file) {
  assertRegularFile(file, false);
  const header = Buffer.alloc(20);
  const descriptor = openSync(file, 'r');
  try {
    readSync(descriptor, header, 0, header.length, 0);
  } finally {
    closeSync(descriptor);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2);
  assert.equal(header[5], 1);
  assert.equal(header.readUInt16LE(18), 183);
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  importPackage,
  resolvePackage,
}) {
  const pkgPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(pkgPath);
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'dist/midi.js');
  assert.equal(pkg.types, 'dist/midi.d.ts');

  if (mode === 'overrides') {
    assert.equal(pkg.scripts?.install, 'pkg-prebuilds-verify ./binding-options.js || node-gyp rebuild');
    for (const script of ['prepare', 'prepack', 'lint', 'lint:raw', 'lint-fix', 'build', 'build:ts', 'rebuild', 'test', 'test:smoke', 'license-validate']) {
      assert.ok(!(script in (pkg.scripts ?? {})), `script ${script} must be removed`);
    }
    assert.ok(!('packageManager' in pkg), 'packageManager must be removed');
    assert.ok(pkg.files.includes('prebuilds/'));
    assert.ok(pkg.files.includes('src-cpp/'));
    for (const entry of ['src-cpp/ohos-midi.cpp', 'src-cpp/ohos-midi.h']) {
      assertRegularFile(join(packageRoot, entry));
    }
    const bindingGyp = readFileSync(join(packageRoot, 'binding.gyp'), 'utf8');
    assert.ok(bindingGyp.includes('OS=="openharmony"'));
    assert.ok(bindingGyp.includes('RTMIDI_API_OHOS'));
    assert.ok(bindingGyp.includes('src-cpp/ohos-midi.cpp'));
    assert.ok(!existsSync(join(packageRoot, 'build')));
    assert.ok(!existsSync(join(packageRoot, 'node_modules')));

    const addonFile = join(packageRoot, 'prebuilds', 'midi-openharmony-arm64', 'node-napi-v7.node');
    assertAarch64Elf(addonFile);
    const addon = readFileSync(addonFile);
    for (const marker of [
      'napi_register_module_v1',
      'libohmidi.so',
      'OH_MIDIClient_Create',
      'OH_MIDIDevice_OpenInputPort',
      'OH_MIDIDevice_OpenOutputPort',
      'OH_MIDIDevice_Send',
    ]) {
      assert.ok(addon.includes(Buffer.from(marker)), `OpenHarmony addon is missing marker: ${marker}`);
    }
    for (const forbidden of ['libasound.so', 'snd_seq_open']) {
      assert.ok(!addon.includes(Buffer.from(forbidden)), `OpenHarmony addon must not reference ${forbidden}`);
    }
    for (const platform of [
      'darwin-arm64',
      'darwin-x64',
      'linux-arm',
      'linux-arm64',
      'linux-x64',
      'linux-x64-musl',
      'win32-arm64',
      'win32-ia32',
      'win32-x64',
    ]) {
      assertRegularFile(join(packageRoot, 'prebuilds', `midi-${platform}`, 'node-napi-v7.node'));
    }
  }

  const lazy = requirePackage(`${upstream}/lazy`);
  assert.equal(typeof lazy.Input, 'function');
  assert.equal(typeof lazy.Output, 'function');
  assert.equal(typeof lazy.verifyLibraryLoaded, 'function');
  const { Constants } = lazy;
  assert.equal(Constants.Notes.MIDDLE_C, 60);
  assert.equal(Constants.Notes.C5, 60);
  assert.equal(Constants.Messages.NOTE_ON, 0x90);
  assert.equal(Constants.Messages.NOTE_OFF, 0x80);
  assert.equal(Constants.Messages.cc.VOLUME, 7);
  assert.equal(Constants.Instruments.ACOUSTIC_GRAND_PIANO, 0);
  assert.equal(Constants.Drums.BASS_DRUM, 36);

  const { MidiMessageParser } = requirePackage(join(packageRoot, 'dist', 'message-parser.js'));
  const parser = new MidiMessageParser();
  const parserEvents = [];
  for (const name of ['sysex', 'noteon', 'noteoff', 'cc']) {
    parser.on(name, (...args) => parserEvents.push([name, ...args]));
  }
  const feed = (...bytes) => parser.handleMessage(0, Buffer.from(bytes));
  feed();
  assert.equal(parserEvents.length, 0);
  parser.handleMessage(1.5, Buffer.from([0x92, 0x40, 0x7f]));
  assert.deepEqual(parserEvents.at(-1), ['noteon', 0x40, 0x7f, { channel: 2, deltaTime: 1.5 }]);
  feed(0x81, 0x30, 0x00);
  assert.deepEqual(parserEvents.at(-1), ['noteoff', 0x30, 0x00, { channel: 1, deltaTime: 0 }]);
  feed(0xb0, 0x07, 0x64);
  assert.deepEqual(parserEvents.at(-1), ['cc', 0x07, 0x64, { channel: 0, deltaTime: 0 }]);
  feed(0xf0, 0x7d, 0x01, 0x02, 0xf7);
  assert.deepEqual(parserEvents.at(-1), ['sysex', Buffer.from([0xf0, 0x7d, 0x01, 0x02, 0xf7])]);
  feed(0xf0, 0x01, 0x02);
  feed(0x03, 0x04);
  feed(0x05, 0xf7);
  assert.deepEqual(parserEvents.at(-1), ['sysex', Buffer.from([0xf0, 0x01, 0x02, 0x03, 0x04, 0x05, 0xf7])]);
  feed(0xf0, 0x01, 0x02);
  feed(0xf8);
  feed(0x03, 0x04);
  feed(0xfe);
  feed(0x05, 0xf7);
  assert.deepEqual(parserEvents.at(-1), ['sysex', Buffer.from([0xf0, 0x01, 0x02, 0x03, 0x04, 0x05, 0xf7])]);
  const beforeAbort = parserEvents.length;
  feed(0xf0, 0x01, 0x02);
  feed(0x90, 0x40, 0x7f);
  feed(0x03, 0xf7);
  assert.equal(parserEvents.slice(beforeAbort).filter(([name]) => name === 'sysex').length, 0);
  assert.equal(parserEvents.slice(beforeAbort).filter(([name]) => name === 'noteon').length, 1);

  const loadNative = requirePackage(join(packageRoot, 'load-native.js'));
  assert.equal(typeof loadNative, 'function');

  let native = null;
  let nativeFailure = null;
  try {
    native = loadNative();
    const probeInput = new native.Input(() => {});
    probeInput.closePort();
    probeInput.destroy();
    const probeOutput = new native.Output();
    probeOutput.closePort();
    probeOutput.destroy();
  } catch (error) {
    native = null;
    nativeFailure = error;
  }

  if (native === null) {
    // The upstream Linux prebuild links the optional ALSA library and needs a
    // sequencer device. Minimal CI images can provide neither, so verify the
    // documented /lazy fallback and the expected native initialization failure.
    assert.equal(
      process.platform,
      'linux',
      `native binding failed to initialize on ${process.platform}: ${nativeFailure?.stack ?? nativeFailure}`,
    );
    const failureMessage = String(nativeFailure?.message ?? nativeFailure);
    assert.match(
      failureMessage,
      /libasound\.so|cannot open shared object|Error loading shared library|Failed to initialise RtMidi/,
      `unexpected Linux native binding failure: ${failureMessage}`,
    );

    let midi = null;
    let requireFailure = null;
    try {
      midi = requirePackage(upstream);
    } catch (error) {
      requireFailure = error;
    }
    if (requireFailure !== null) {
      assert.match(
        String(requireFailure?.message ?? requireFailure),
        /libasound\.so|cannot open shared object|Error loading shared library/,
        `unexpected Linux package load failure: ${requireFailure?.message ?? requireFailure}`,
      );
    } else {
      assert.equal(typeof midi.Input, 'function');
      assert.equal(typeof midi.Output, 'function');
      assert.equal(typeof midi.verifyLibraryLoaded, 'function');
      midi.verifyLibraryLoaded();
      assert.throws(() => new midi.Input(), /Failed to initialise RtMidi/);
      assert.throws(() => new midi.Output(), /Failed to initialise RtMidi/);
    }

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        parserEvents: parserEvents.length,
        checks: {
          lazyEntry: true,
          messageParser: true,
          nativeBinding: false,
          inputApi: false,
          outputApi: false,
          streams: false,
        },
      },
      assets: [],
    };
  }

  lazy.verifyLibraryLoaded();
  const midi = requirePackage(upstream);
  assert.equal(typeof midi.Input, 'function');
  assert.equal(typeof midi.Output, 'function');
  assert.equal(typeof midi.createReadStream, 'function');
  assert.equal(typeof midi.createWriteStream, 'function');
  assert.equal(typeof midi.verifyLibraryLoaded, 'function');
  midi.verifyLibraryLoaded();
  const esm = await importPackage(upstream);
  const esmInput = esm.Input ?? esm.default?.Input;
  const esmOutput = esm.Output ?? esm.default?.Output;
  assert.equal(typeof esmInput, 'function');
  assert.equal(typeof esmOutput, 'function');

  assert.equal(typeof native.Input, 'function');
  assert.equal(typeof native.Output, 'function');
  assert.equal(typeof native.getInputPortNames, 'function');
  assert.equal(typeof native.getOutputPortNames, 'function');
  assert.throws(() => new native.Input(), /Expected a callback/);
  assert.throws(() => new native.Input(42), /Expected a callback/);
  const nativeInput = new native.Input(() => {});
  assert.ok(Number.isInteger(nativeInput.getPortCount()));
  assert.equal(nativeInput.isPortOpen(), false);
  nativeInput.closePort();
  nativeInput.destroy();
  const nativeOutput = new native.Output();
  assert.ok(Number.isInteger(nativeOutput.getPortCount()));
  assert.throws(() => nativeOutput.sendMessage(42), /First argument must be a buffer/);
  assert.equal(nativeOutput.isPortOpen(), false);
  nativeOutput.closePort();
  nativeOutput.destroy();
  const inputNames = native.getInputPortNames();
  const outputNames = native.getOutputPortNames();
  assert.ok(Array.isArray(inputNames));
  assert.ok(Array.isArray(outputNames));
  assert.ok(inputNames.every((name) => typeof name === 'string'));
  assert.ok(outputNames.every((name) => typeof name === 'string'));

  const { Input, Output, createReadStream, createWriteStream } = midi;
  assert.ok(Input.getPortNames().every((name) => typeof name === 'string'));
  assert.ok(Output.getPortNames().every((name) => typeof name === 'string'));

  const input = new Input();
  assert.ok(input instanceof EventEmitter);
  const inputPortCount = input.getPortCount();
  assert.ok(Number.isInteger(inputPortCount) && inputPortCount >= 0 && inputPortCount <= 255);
  assert.throws(() => input.getPortName(), /First argument must be an integer/);
  assert.throws(() => input.getPortName('asdf'), /First argument must be an integer/);
  assert.equal(input.getPortName(999), '');
  assert.throws(() => input.setBufferSize(), /Arguments must be integers/);
  assert.throws(() => input.setBufferSize('asdf'), /Arguments must be integers/);
  assert.throws(() => input.setBufferSize(1024, 'asdf'), /Arguments must be integers/);
  input.setBufferSize(1024, 8);
  input.setBufferSize(1024);
  assert.throws(() => input.openPort(), /First argument must be an integer/);
  assert.throws(() => input.openPort('asdf'), /First argument must be an integer/);
  assert.throws(() => input.openPort(999), /Invalid MIDI port number/);
  assert.throws(() => input.openVirtualPort(), /First argument must be a string/);
  assert.throws(() => input.openVirtualPort(999), /First argument must be a string/);
  assert.equal(input.isPortOpen(), false);
  input.ignoreTypes(false, false, false);
  input.closePort();
  input.destroy();
  const inputWithoutNew = (() => {
    try {
      Input();
    } catch (error) {
      return error;
    }
  })();
  assert.match(inputWithoutNew.message, /Class constructor Input cannot be invoked without 'new'/);

  const output = new Output();
  assert.ok(!(output instanceof EventEmitter));
  const outputPortCount = output.getPortCount();
  assert.ok(Number.isInteger(outputPortCount) && outputPortCount >= 0 && outputPortCount <= 255);
  assert.throws(() => output.getPortName(), /First argument must be an integer/);
  assert.throws(() => output.getPortName('asdf'), /First argument must be an integer/);
  assert.equal(output.getPortName(999), '');
  assert.throws(() => output.openPort(), /First argument must be an integer/);
  assert.throws(() => output.openPort('asdf'), /First argument must be an integer/);
  assert.throws(() => output.openPort(999), /Invalid MIDI port number/);
  assert.throws(() => output.openVirtualPort(), /First argument must be a string/);
  assert.throws(() => output.openVirtualPort(999), /First argument must be a string/);
  assert.throws(() => output.send(), /First argument must be an array or Buffer/);
  assert.throws(() => output.sendMessage(), /First argument must be an array or Buffer/);
  assert.throws(() => output.sendMessage('abc'), /First argument must be an array or Buffer/);
  assert.equal(output.isPortOpen(), false);
  output.closePort();
  output.destroy();
  const outputWithoutNew = (() => {
    try {
      Output();
    } catch (error) {
      return error;
    }
  })();
  assert.match(outputWithoutNew.message, /Class constructor Output cannot be invoked without 'new'/);

  const streamInput = new Input();
  const readStream = createReadStream(streamInput);
  assert.equal(typeof readStream.on, 'function');
  readStream.destroy();
  streamInput.closePort();
  streamInput.destroy();
  const streamOutput = new Output();
  const writeStream = createWriteStream(streamOutput);
  assert.equal(typeof writeStream.write, 'function');
  writeStream.destroy();
  streamOutput.closePort();
  streamOutput.destroy();

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loadedAddons = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loadedAddons.includes(join(packageRoot, 'prebuilds', 'midi-openharmony-arm64', 'node-napi-v7.node')),
      `OpenHarmony loader did not select the packaged addon: ${loadedAddons.join(', ')}`,
    );
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      parserEvents: parserEvents.length,
      checks: {
        lazyEntry: true,
        messageParser: true,
        nativeBinding: true,
        inputApi: true,
        outputApi: true,
        streams: true,
      },
    },
    assets: [],
  };
}
