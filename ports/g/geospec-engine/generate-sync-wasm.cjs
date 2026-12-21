'use strict';

// Convert the upstream Emscripten ES module into a Node-only CommonJS factory
// whose initialization is fully synchronous. The published /node entry is a
// synchronous API, so the OpenHarmony fallback must instantiate the bundled
// WebAssembly module during require() instead of through an async import.
const { readFileSync, writeFileSync } = require('node:fs');

const [input, output] = process.argv.slice(2);
if (!input || !output) {
  throw new Error('Usage: node generate-sync-wasm.cjs <upstream-glue.mjs> <output.sync.cjs>');
}

let source = readFileSync(input, 'utf8');
const replacements = [
  [
    'async function Module(moduleArg={}){',
    'function Module(moduleArg={}){',
  ],
  [
    'if(ENVIRONMENT_IS_NODE){const{createRequire}=await import("node:module");var require=createRequire(import.meta.url)}',
    'if(ENVIRONMENT_IS_NODE){}',
  ],
  [
    'var _scriptName=import.meta.url;',
    'var _scriptName=require("node:url").pathToFileURL(__filename).href;',
  ],
  [
    'return new URL("geospec_engine_native.wasm",import.meta.url).href',
    'return new URL("geospec_engine_native.wasm",require("node:url").pathToFileURL(__filename).href).href',
  ],
  [
    'async function createWasm(){function receiveInstance(instance){wasmExports=instance.exports;assignWasmExports(wasmExports);updateMemoryViews();return wasmExports}function receiveInstantiationResult(result){return receiveInstance(result["instance"])}var info=getWasmImports();wasmBinaryFile??=findWasmBinary();var result=await instantiateAsync(wasmBinary,wasmBinaryFile,info);var exports=receiveInstantiationResult(result);return exports}',
    'function createWasm(){function receiveInstance(instance){wasmExports=instance.exports;assignWasmExports(wasmExports);updateMemoryViews();return wasmExports}var info=getWasmImports();wasmBinaryFile??=findWasmBinary();var binary=getBinarySync(wasmBinaryFile);var instance=new WebAssembly.Instance(new WebAssembly.Module(binary),info);return receiveInstance(instance)}',
  ],
  [
    'wasmExports=await createWasm();await run();',
    'wasmExports=createWasm();run();',
  ],
  [
    'export default Module;',
    'module.exports=Module;',
  ],
];

for (const [from, to] of replacements) {
  const matches = source.split(from).length - 1;
  if (matches !== 1) {
    throw new Error(`Expected exactly one occurrence of upstream glue fragment, found ${matches}: ${from.slice(0, 80)}`);
  }
  source = source.replace(from, to);
}
if (source.includes('await import(') || /(^|[^A-Za-z])await\s+createWasm/.test(source)) {
  throw new Error('Synchronous glue still contains an unsafe top-level await');
}
writeFileSync(output, source);
