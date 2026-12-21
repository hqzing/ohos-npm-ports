"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.binding = void 0;
const fs = require('fs');
const path = require('path');
const wasm_exec_1 = require('./wasm-exec');

const wasmPath = path.join(__dirname, '..', '..', 'binding', 'wasm', 'zaber-motion-core.wasm');

function encodeBase64(buffer) {
  return Buffer.from(buffer).toString('base64');
}

function decodeBase64(chars) {
  return Uint8Array.from(Buffer.from(chars, 'base64'));
}

function loadWasmBinding() {
  if (typeof globalThis.__zmlRequest !== 'function') {
    if (globalThis.Go == null) {
      (0, wasm_exec_1.wasmExec)();
    }
    globalThis.__zmlStarted = () => { };
    const go = new globalThis.Go();
    const module = new WebAssembly.Module(fs.readFileSync(wasmPath));
    const instance = new WebAssembly.Instance(module, go.importObject);
    go.run(instance).catch((error) => {
      console.error(`Zaber Motion Library WASM runtime failed: ${error}`);
    });
    if (typeof globalThis.__zmlRequest !== 'function') {
      throw new Error(`Failed to initialize Zaber Motion Library WASM bindings at "${wasmPath}"`);
    }
  }
  return {
    setEventHandler: (eventHandler) => {
      globalThis.__zmlSetEventHandler((eventString) => eventHandler(decodeBase64(eventString)));
    },
    setEventsEnabled: () => { },
    callAsync: (data, resolve) => {
      globalThis.__zmlRequest(encodeBase64(data), (responseString) => resolve(decodeBase64(responseString)));
    },
    callSync: (data) => decodeBase64(globalThis.__zmlRequest(encodeBase64(data))),
  };
}

exports.binding = loadWasmBinding();
