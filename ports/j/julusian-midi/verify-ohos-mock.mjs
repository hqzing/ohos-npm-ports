import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const packageDir = resolve(process.argv[2]);
const logFile = resolve(process.argv[3]);
process.env.OHMIDI_MOCK_LOG = logFile;
writeFileSync(logFile, '');

const require = createRequire(import.meta.url);
const midi = require(join(packageDir, 'dist', 'midi.js'));

assert.deepEqual(midi.Input.getPortNames(), ['Mock MIDI:Mock Input']);
assert.deepEqual(midi.Output.getPortNames(), ['Mock MIDI:Mock Output']);

const input = new midi.Input();
assert.equal(input.getPortCount(), 1);
assert.equal(input.getPortName(0), 'Mock MIDI:Mock Input');
assert.equal(input.getPortName(5), '');

const output = new midi.Output();
assert.equal(output.getPortCount(), 1);
assert.equal(output.getPortName(0), 'Mock MIDI:Mock Output');

const received = [];
const noteOns = [];
const sysexMessages = [];
input.on('message', (deltaTime, message) => {
  received.push({ deltaTime, message });
});
input.on('noteon', (note, velocity, info) => {
  noteOns.push({ note, velocity, info });
});
input.on('sysex', (bytes) => {
  sysexMessages.push([...bytes]);
});
input.ignoreTypes(false, false, false);
input.openPort(0);
assert.equal(input.isPortOpen(), true);

const deadline = Date.now() + 3000;
while (Date.now() < deadline && (received.length < 4 || sysexMessages.length < 1)) {
  await new Promise((resolveWait) => setTimeout(resolveWait, 10));
}
assert.equal(received.length, 4, `unexpected received messages: ${JSON.stringify(received)}`);
assert.deepEqual(received[0].message, [0x90, 60, 100]);
assert.equal(received[0].deltaTime, 0);
assert.deepEqual(received[1].message, [0xf8]);
assert.deepEqual(received[2].message, [0xf0, 0x7d, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0xf7]);
assert.deepEqual(received[3].message, [0xfe]);
for (const entry of received) {
  assert.ok(entry.deltaTime >= 0, `negative delta time: ${entry.deltaTime}`);
}
assert.equal(noteOns.length, 1);
assert.equal(noteOns[0].note, 60);
assert.equal(noteOns[0].velocity, 100);
assert.equal(noteOns[0].info.channel, 0);
assert.deepEqual(sysexMessages, [[0xf0, 0x7d, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07, 0xf7]]);
input.closePort();
assert.equal(input.isPortOpen(), false);
input.destroy();

output.openPort(0);
assert.equal(output.isPortOpen(), true);
output.sendMessage([0x90, 60, 127]);
output.sendMessage([0xc0, 5]);
output.sendMessage([0xf8]);
output.sendMessage([0xf0, 0x7d, 0x01, 0xf7]);
output.sendMessage([0xf0, 1, 2, 3, 4, 5, 6, 7, 8, 0xf7]);
output.sendMessage([0xf0, 1, 2, 3]);
output.sendMessage([4, 5, 0xf7]);
output.sendMessage([0x80, 60, 0, 0xb0, 7, 100]);
output.closePort();
assert.equal(output.isPortOpen(), false);
output.destroy();

const events = readFileSync(logFile, 'utf8')
  .trim()
  .split('\n')
  .map((line) => {
    const [, length, word0, word1] = line.split(' ');
    return [Number(length), Number(word0) >>> 0, Number(word1) >>> 0];
  });
assert.deepEqual(events, [
  [1, 0x20903c7f, 0],
  [1, 0x20c00500, 0],
  [1, 0x10f80000, 0],
  [2, 0x30027d01, 0],
  [2, 0x30160102, 0x03040506],
  [2, 0x30320708, 0],
  [2, 0x30130102, 0x03000000],
  [2, 0x30320405, 0],
  [1, 0x20803c00, 0],
  [1, 0x20b00764, 0],
]);
