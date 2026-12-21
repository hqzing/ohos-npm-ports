import assert from 'node:assert/strict';
import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const packageDir = resolve(process.argv[2]);
const prebuild = join(packageDir, 'prebuilds', 'midi-openharmony-arm64', 'node-napi-v7.node');

function assertRegularFile(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  return stat;
}

const addonStat = assertRegularFile(prebuild);
assert.equal(addonStat.mode & 0o111, 0, 'the native addon must not be executable');
const header = Buffer.alloc(20);
const descriptor = openSync(prebuild, 'r');
try {
  readSync(descriptor, header, 0, header.length, 0);
} finally {
  closeSync(descriptor);
}
assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
assert.equal(header[4], 2);
assert.equal(header[5], 1);
assert.equal(header.readUInt16LE(18), 183);

const addon = readFileSync(prebuild);
for (const marker of [
  'napi_register_module_v1',
  'libohmidi.so',
  'OH_MIDIClient_Create',
  'OH_MIDIDevice_OpenInputPort',
  'OH_MIDIDevice_OpenOutputPort',
  'OH_MIDIDevice_Send',
]) {
  assert.ok(addon.includes(Buffer.from(marker)), `OHOS addon is missing marker: ${marker}`);
}
for (const forbidden of ['libasound.so', 'snd_seq_open']) {
  assert.ok(!addon.includes(Buffer.from(forbidden)), `OHOS addon must not reference ${forbidden}`);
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
  assertRegularFile(join(packageDir, 'prebuilds', `midi-${platform}`, 'node-napi-v7.node'));
}
assertRegularFile(join(packageDir, 'src-cpp', 'ohos-midi.cpp'));
assertRegularFile(join(packageDir, 'src-cpp', 'ohos-midi.h'));

const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
assert.equal(pkg.main, 'dist/midi.js');
assert.equal(pkg.types, 'dist/midi.d.ts');
assert.equal(pkg.scripts?.install, 'pkg-prebuilds-verify ./binding-options.js || node-gyp rebuild');
for (const script of ['prepare', 'prepack', 'lint', 'lint:raw', 'lint-fix', 'build', 'build:ts', 'rebuild', 'test', 'test:smoke', 'license-validate']) {
  assert.ok(!(script in (pkg.scripts ?? {})), `script ${script} must be removed`);
}
assert.ok(!('packageManager' in pkg), 'packageManager must be removed');
for (const entry of [
  'binding.gyp',
  'binding-options.js',
  'load-native.js',
  'src-cpp/',
  'dist/',
  'vendor/rtmidi/RtMidi.cpp',
  'vendor/rtmidi/RtMidi.h',
  'prebuilds/',
]) {
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes(entry), `files must keep ${entry}`);
}

const bindingGyp = readFileSync(join(packageDir, 'binding.gyp'), 'utf8');
assert.ok(bindingGyp.includes('OS=="openharmony"'));
assert.ok(bindingGyp.includes('RTMIDI_API_OHOS'));
assert.ok(bindingGyp.includes('src-cpp/ohos-midi.cpp'));
const loadNative = readFileSync(join(packageDir, 'load-native.js'), 'utf8');
assert.ok(loadNative.includes('pkg-prebuilds'));
assert.ok(loadNative.includes('binding-options.js'));
const bindingOptions = readFileSync(join(packageDir, 'binding-options.js'), 'utf8');
assert.match(bindingOptions, /name:\s*'midi'/);
assert.match(bindingOptions, /napi_versions:\s*\[7\]/);

const require = createRequire(import.meta.url);
const loadBinding = require(join(packageDir, 'node_modules', 'pkg-prebuilds'));
const options = require(join(packageDir, 'binding-options.js'));
assert.equal(loadBinding.resolve(packageDir, options, false, true), prebuild);

const midi = require(join(packageDir, 'dist', 'midi.js'));
assert.equal(typeof midi.Input, 'function');
assert.equal(typeof midi.Output, 'function');
assert.deepEqual(midi.Input.getPortNames(), []);
assert.deepEqual(midi.Output.getPortNames(), []);
const input = new midi.Input();
const output = new midi.Output();
assert.ok(Number.isInteger(input.getPortCount()));
assert.ok(Number.isInteger(output.getPortCount()));
assert.equal(input.isPortOpen(), false);
assert.equal(output.isPortOpen(), false);
assert.throws(() => input.openPort(999), /Invalid MIDI port number/);
assert.throws(() => output.openPort(999), /Invalid MIDI port number/);
input.closePort();
output.closePort();
input.destroy();
output.destroy();

const lazy = require(join(packageDir, 'dist', 'lazy.js'));
assert.equal(lazy.Constants.Notes.MIDDLE_C, 60);
assert.equal(lazy.Constants.Messages.NOTE_ON, 0x90);
assert.equal(typeof lazy.verifyLibraryLoaded, 'function');

assert.ok(existsSync(join(packageDir, 'dist', 'midi.js')));
