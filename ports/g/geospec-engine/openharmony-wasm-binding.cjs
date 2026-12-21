'use strict';

// OpenHarmony arm64 has no upstream N-API addon, so the advertised /node entry
// is backed by the package's bundled single-threaded mixed-WASM engine. This
// adapter keeps the native binding surface synchronous for dist/node.mjs while
// desktop platforms continue to load their upstream native addons.
const fs = require('node:fs');
const path = require('node:path');
const { ProtocolError } = require('../host-types.mjs');

const wasmDirectory = path.join(__dirname, '../bindings/mixed-wasm');
const createModuleSync = require(path.join(wasmDirectory, 'geospec_engine_native.sync.cjs'));
const wasmModule = createModuleSync({
  wasmBinary: fs.readFileSync(path.join(wasmDirectory, 'geospec_engine_native.wasm')),
});

const decoder = new TextDecoder('utf-8', { fatal: true });
const candidateControlPrefix = new TextEncoder().encode('{"_tauNativeExactClusterCandidateV1":');
const trappedModules = new WeakSet();

function isPrivateCandidateControl(bytes) {
  return (
    bytes.length >= candidateControlPrefix.length &&
    candidateControlPrefix.every((byte, index) => bytes[index] === byte)
  );
}

function refuseTrapped() {
  if (trappedModules.has(module)) {
    throw new ProtocolError(
      'backend-failure',
      'Compiled GeoSpec WASM module trapped in an earlier call and cannot be reused; load a new module.',
    );
  }
}

function callModule(call) {
  refuseTrapped();
  try {
    return call();
  } catch (error) {
    if (error instanceof WebAssembly.RuntimeError) {
      trappedModules.add(module);
      throw new ProtocolError('backend-failure', `Compiled GeoSpec WASM module trapped: ${error.message}.`, {
        cause: error,
      });
    }
    throw error;
  }
}

function heap() {
  const buffer = wasmModule.wasmMemory?.buffer;
  return buffer === undefined || buffer === wasmModule.HEAPU8.buffer ? wasmModule.HEAPU8 : new Uint8Array(buffer);
}

function ordinaryBytes(value) {
  if (!(value instanceof Uint8Array) || !(value.buffer instanceof ArrayBuffer)) {
    throw new ProtocolError('invalid-request', 'Host input must use an ordinary ArrayBuffer.');
  }
  return value;
}

function ordinaryResources(value) {
  if (!Array.isArray(value)) {
    throw new ProtocolError('invalid-request', 'Host resources must be an array of ordinary ArrayBuffer views.');
  }
  return value.map((resource) => ordinaryBytes(resource));
}

function releaseInput(pointer, length) {
  if (pointer !== 0 && !trappedModules.has(module)) {
    callModule(() => wasmModule._geospec_engine_native_input_free(pointer, length));
  }
}

function allocate(bytes) {
  const pointer = callModule(() => wasmModule._geospec_engine_native_input_alloc(bytes.byteLength)) >>> 0;
  if (bytes.byteLength !== 0 && pointer === 0) {
    throw new ProtocolError('limit-exceeded', 'Compiled GeoSpec WASM module could not register input bytes.');
  }
  try {
    heap().set(bytes, pointer);
  } catch (error) {
    releaseInput(pointer, bytes.byteLength);
    throw error;
  }
  return pointer;
}

function copyResultBytes(result, length, pointer) {
  const byteLength = length(result) >>> 0;
  const address = pointer(result) >>> 0;
  if (byteLength === 0) {
    return new Uint8Array(0);
  }
  const view = heap();
  if (address === 0 || address > view.byteLength || byteLength > view.byteLength - address) {
    throw new ProtocolError('invalid-request', 'Compiled GeoSpec WASM module returned an inconsistent byte range.');
  }
  return Uint8Array.from(view.subarray(address, address + byteLength));
}

function readResult(result) {
  if (result === 0) {
    throw new ProtocolError('invalid-request', 'Compiled GeoSpec WASM module returned no result.');
  }
  try {
    return callModule(() => {
      if (wasmModule._geospec_engine_native_result_is_error(result) !== 0) {
        const code = copyResultBytes(
          result,
          (handle) => wasmModule._geospec_engine_native_result_code_length(handle),
          (handle) => wasmModule._geospec_engine_native_result_code_pointer(handle),
        );
        const message = copyResultBytes(
          result,
          (handle) => wasmModule._geospec_engine_native_result_message_length(handle),
          (handle) => wasmModule._geospec_engine_native_result_message_pointer(handle),
        );
        throw new ProtocolError(decoder.decode(code), decoder.decode(message));
      }
      return copyResultBytes(
        result,
        (handle) => wasmModule._geospec_engine_native_result_length(handle),
        (handle) => wasmModule._geospec_engine_native_result_pointer(handle),
      );
    });
  } finally {
    if (!trappedModules.has(module)) {
      callModule(() => wasmModule._geospec_engine_native_result_drop(result));
    }
  }
}

function withInput(input, operation) {
  const bytes = ordinaryBytes(input);
  refuseTrapped();
  const pointer = allocate(bytes);
  try {
    return readResult(callModule(() => operation(pointer, bytes.byteLength)));
  } finally {
    releaseInput(pointer, bytes.byteLength);
  }
}

class Engine {
  constructor(cacheOptions, executionPermits, limits) {
    if (cacheOptions !== undefined && cacheOptions !== null) {
      throw new ProtocolError(
        'unsupported-capability',
        'Persistent GeoSpec caches are unavailable in the OpenHarmony WASM-backed Node engine.',
      );
    }
    if (
      executionPermits !== undefined &&
      (!Number.isSafeInteger(executionPermits) || executionPermits < 1)
    ) {
      throw new ProtocolError('invalid-request', 'Execution permits must be a positive integer including the caller.');
    }
    refuseTrapped();
    this.engine = 0;
    if (limits !== undefined) {
      const create = wasmModule._geospec_engine_native_engine_new_with_limits;
      if (typeof create !== 'function') {
        throw new ProtocolError('unsupported-capability', 'Compiled GeoSpec WASM module does not accept engine limits.');
      }
      const encoded = new TextEncoder().encode(JSON.stringify(limits));
      const handle = withInput(encoded, (pointer, length) =>
        create(executionPermits === undefined ? 1 : executionPermits, pointer, length),
      );
      if (handle.byteLength !== 4) {
        throw new ProtocolError('invalid-request', 'Compiled GeoSpec WASM module returned a malformed engine handle.');
      }
      this.engine = new DataView(handle.buffer, handle.byteOffset, 4).getUint32(0, true);
    } else {
      this.engine = callModule(() => wasmModule._geospec_engine_native_engine_new()) >>> 0;
    }
    if (this.engine === 0) {
      throw new ProtocolError('invalid-request', 'Compiled GeoSpec WASM module could not create an engine.');
    }
  }

  close() {
    if (this.engine !== 0) {
      if (!trappedModules.has(module)) {
        const engine = this.engine;
        callModule(() => wasmModule._geospec_engine_native_engine_drop(engine));
      }
      this.engine = 0;
    }
  }

  ingestMesh(request, mesh) {
    const meshBytes = ordinaryBytes(mesh);
    const engine = this.handle();
    return withInput(request, (requestPointer, requestLength) => {
      const meshPointer = allocate(meshBytes);
      return callModule(() =>
        wasmModule._geospec_engine_native_ingest_mesh(
          engine,
          requestPointer,
          requestLength,
          meshPointer,
          meshBytes.byteLength,
        ),
      );
    });
  }

  ingestSubject(request, primary, resources) {
    const primaryBytes = ordinaryBytes(primary);
    const resourceBytes = ordinaryResources(resources);
    const engine = this.handle();
    return withInput(request, (requestPointer, requestLength) => {
      const transferred = [];
      let table = 0;
      let tableLength = 0;
      let entered = false;
      try {
        transferred.push({ pointer: allocate(primaryBytes), length: primaryBytes.byteLength });
        for (const bytes of resourceBytes) {
          transferred.push({ pointer: allocate(bytes), length: bytes.byteLength });
        }
        tableLength = resourceBytes.length * 8;
        table = callModule(() => wasmModule._geospec_engine_native_input_alloc(tableLength)) >>> 0;
        if (tableLength !== 0 && table === 0) {
          throw new ProtocolError(
            'limit-exceeded',
            'Compiled GeoSpec WASM module could not allocate the resource table.',
          );
        }
        const view = new DataView(heap().buffer);
        for (let index = 1; index < transferred.length; index += 1) {
          const resource = transferred[index];
          const offset = table + (index - 1) * 8;
          view.setUint32(offset, resource.pointer, true);
          view.setUint32(offset + 4, resource.length, true);
        }
        const primaryInput = transferred[0];
        entered = true;
        return callModule(() =>
          wasmModule._geospec_engine_native_ingest_subject(
            engine,
            requestPointer,
            requestLength,
            primaryInput.pointer,
            primaryInput.length,
            table,
            resourceBytes.length,
          ),
        );
      } finally {
        releaseInput(table, tableLength);
        if (!entered) {
          for (const input of transferred) {
            releaseInput(input.pointer, input.length);
          }
        }
      }
    });
  }

  subjectHandle(request) {
    const engine = this.handle();
    return withInput(request, (pointer, length) =>
      wasmModule._geospec_engine_native_subject_handle(engine, pointer, length),
    );
  }

  releaseSubject(request) {
    const engine = this.handle();
    return withInput(request, (pointer, length) =>
      wasmModule._geospec_engine_native_release_subject(engine, pointer, length),
    );
  }

  processRequest(request) {
    const engine = this.handle();
    return withInput(request, (pointer, length) =>
      isPrivateCandidateControl(request) &&
      typeof wasmModule._geospec_engine_native_exact_cluster_candidate_control === 'function'
        ? wasmModule._geospec_engine_native_exact_cluster_candidate_control(engine, pointer, length)
        : wasmModule._geospec_engine_native_process_request(engine, pointer, length),
    );
  }

  canonicalPlan(request) {
    const engine = this.handle();
    return withInput(request, (pointer, length) =>
      wasmModule._geospec_engine_native_canonical_plan(engine, pointer, length),
    );
  }

  evaluatePlan(plan) {
    const engine = this.handle();
    return withInput(plan, (pointer, length) =>
      wasmModule._geospec_engine_native_evaluate_plan(engine, pointer, length),
    );
  }

  evaluateClaim(request) {
    const engine = this.handle();
    return withInput(request, (pointer, length) =>
      wasmModule._geospec_engine_native_evaluate_claim(engine, pointer, length),
    );
  }

  observations() {
    const engine = this.handle();
    const result = callModule(() => wasmModule._geospec_engine_native_observations(engine));
    return Buffer.from(readResult(result));
  }

  flushCache() {
    this.handle();
    return Buffer.from('{"enabled":false,"sealed":true}');
  }

  clearOverlapCache() {
    this.handle();
    return false;
  }

  cacheProducerIdentity() {
    this.handle();
    return Buffer.from(
      JSON.stringify({
        brep: 'openharmony-wasm',
        core: 'openharmony-wasm',
        csg: 'openharmony-wasm',
        schema: 'geospec-producer-build-v2',
        verified: false,
      }),
    );
  }

  handle() {
    if (this.engine === 0) {
      throw new ProtocolError('invalid-request', 'GeoSpec native engine is closed.');
    }
    return this.engine;
  }
}

function canonicalize(input) {
  return Buffer.from(
    withInput(ordinaryBytes(input), (pointer, length) =>
      wasmModule._geospec_engine_native_canonicalize(pointer, length),
    ),
  );
}

module.exports = { Engine, canonicalize };
