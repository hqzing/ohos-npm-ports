import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = 'onnxruntime-node';
const portPackage = '@ohos-npm-ports/onnxruntime-node';
// Graph: C = MatMul(Add(X, Y), W), opset 13, IR version 8.
const MODEL_BASE64 =
  'CAgSGm9ubnhydW50aW1lLW5vZGUtcG9ydC10ZXN0GgExOpUBChMKAVgKAVkSAVMaA2FkZCIDQWRkChkKAVMKAVcSAUMaBm1hdG11bCIGTWF0TXVsEg9wb3J0X3Rlc3RfZ3JhcGhaEwoBWBIOCgwIARIICgIIAgoCCANaEwoBWRIOCgwIARIICgIIAgoCCANaEwoBVxIOCgwIARIICgIIAwoCCAJiEwoBQxIOCgwIARIICgIIAgoCCAJCBAoAEA0=';

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} is not ELF`);
  assert.equal(header[4], 2, `${file} is not 64-bit`);
  assert.equal(header[5], 1, `${file} is not little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${file} is not AArch64`);
}

function assertOutput(output) {
  assert.equal(output.type, 'float32');
  assert.deepEqual(output.dims, [2, 2]);
  assert.deepEqual([...output.data], [44, 55, 110, 121]);
}

async function runModel(ort, createSession) {
  const session = await createSession();
  try {
    assert.deepEqual(session.inputNames, ['X', 'Y', 'W']);
    assert.deepEqual(session.outputNames, ['C']);
    assert.deepEqual(session.inputMetadata.map((entry) => ({ name: entry.name, shape: entry.shape, type: entry.type })), [
      { name: 'X', shape: [2, 3], type: 'float32' },
      { name: 'Y', shape: [2, 3], type: 'float32' },
      { name: 'W', shape: [3, 2], type: 'float32' },
    ]);
    assert.deepEqual(session.outputMetadata.map((entry) => ({ name: entry.name, shape: entry.shape, type: entry.type })), [
      { name: 'C', shape: [2, 2], type: 'float32' },
    ]);

    const feeds = {
      X: new ort.Tensor('float32', Float32Array.from([1, 2, 3, 4, 5, 6]), [2, 3]),
      Y: new ort.Tensor('float32', Float32Array.from([10, 20, 30, 40, 50, 60]), [2, 3]),
      W: new ort.Tensor('float32', Float32Array.from([1, 0, 0, 1, 1, 1]), [3, 2]),
    };
    const first = await session.run(feeds, ['C']);
    assert.deepEqual(Object.keys(first), ['C']);
    assertOutput(first.C);
    const second = await session.run(feeds);
    assertOutput(second.C);
    assert.equal(typeof session.endProfiling, 'function');
    return second.C.data;
  } finally {
    await session.release();
  }
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const packageJsonPath = resolvePackage('onnxruntime-node/package.json');
  const packageRoot = dirname(packageJsonPath);
  const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.ok(pkg.os.includes('openharmony'), 'OpenHarmony must be declared in package os');
    assert.ok(Array.isArray(pkg.files), 'published files list is missing');
    for (const entry of ['bin/', 'dist/', 'lib/', 'script/', 'README.md']) {
      assert.ok(pkg.files.includes(entry), `published files missing ${entry}`);
    }
    if (process.platform === 'openharmony') {
      const nativeDir = join(packageRoot, 'bin', 'napi-v6', 'openharmony', 'arm64');
      const binding = join(nativeDir, 'onnxruntime_binding.node');
      const library = join(nativeDir, 'libonnxruntime.so.1');
      assert.ok(existsSync(binding) && existsSync(library), 'OpenHarmony native files are missing');
      assertAarch64Elf(binding);
      assertAarch64Elf(library);
      assert.ok(readFileSync(library).includes(Buffer.from('OrtGetApiBase')), 'ONNX Runtime entry point is missing');
    }
  }

  const ort = requirePackage('onnxruntime-node');
  assert.equal(typeof ort.Tensor, 'function');
  assert.equal(typeof ort.InferenceSession, 'function');
  assert.equal(typeof ort.listSupportedBackends, 'function');
  assert.equal(ort.env.versions.node, version);
  const backends = ort.listSupportedBackends();
  assert.ok(Array.isArray(backends), 'listSupportedBackends must return an array');
  assert.ok(backends.some((backend) => backend.name === 'cpu' && backend.bundled === true), 'bundled CPU backend missing');
  assert.throws(() => new ort.Tensor('float32', new Float32Array([1, 2, 3]), [2, 2]), /dims|size|length/i);

  const modelBytes = Buffer.from(MODEL_BASE64, 'base64');
  assert.equal(modelBytes.length, 191);
  const bufferOutput = await runModel(ort, () =>
    ort.InferenceSession.create(new Uint8Array(modelBytes), {
      intraOpNumThreads: 1,
      interOpNumThreads: 1,
      graphOptimizationLevel: 'all',
    }),
  );

  const tempDir = mkdtempSync(join(tmpdir(), 'onnxruntime-node-port-'));
  try {
    const modelPath = join(tempDir, 'model.onnx');
    writeFileSync(modelPath, modelBytes);
    const fileOutput = await runModel(ort, () => ort.InferenceSession.create(modelPath, { intraOpNumThreads: 1 }));
    assert.deepEqual([...fileOutput], [...bufferOutput]);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  await assert.rejects(
    () => ort.InferenceSession.create(new Uint8Array([0, 1, 2, 3])),
    'an invalid model must be rejected',
  );

  return {
    result: {
      backendNames: backends.map((backend) => backend.name),
      inputNames: ['X', 'Y', 'W'],
      outputNames: ['C'],
      output: [44, 55, 110, 121],
      bufferAndFileMatch: true,
      invalidModelRejected: true,
    },
    assets: [],
  };
}
