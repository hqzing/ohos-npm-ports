import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@ai-coustics/aic-sdk';
const portPackage = '@ohos-npm-ports/ai-coustics-aic-sdk';
const nativeBinary = 'aic-sdk.openharmony-arm64.node';

function assertAarch64Elf(binaryPath) {
  const header = readFileSync(binaryPath).subarray(0, 20);
  assert.equal(header[0], 0x7f, 'binding is not ELF');
  assert.equal(header[1], 0x45, 'binding is not ELF');
  assert.equal(header[2], 0x4c, 'binding is not ELF');
  assert.equal(header[3], 0x46, 'binding is not ELF');
  assert.equal(header[4], 2, 'binding is not 64-bit ELF');
  assert.equal(header[5], 1, 'binding is not little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding is not AArch64 ELF');
}

export default async function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const root = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.ok(
      Array.isArray(pkg.files) && pkg.files.includes(nativeBinary),
      'published manifest must include the OpenHarmony binding',
    );
    const binaryPath = join(root, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assertAarch64Elf(binaryPath);
  }

  const sdk = requirePackage(upstream);
  const projectRequire = createRequire(join(projectDir, 'package.json'));
  if (mode === 'overrides' && process.platform === 'openharmony') {
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.includes(join(root, nativeBinary)),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  assert.match(sdk.getVersion(), /^\d+\.\d+\.\d+/);
  const compatibleModelVersion = sdk.getCompatibleModelVersion();
  assert.ok(Number.isInteger(compatibleModelVersion) && compatibleModelVersion > 0);
  for (const name of [
    'Analyzer',
    'Enhancer',
    'EnhancerAsync',
    'EnergyVadContext',
    'EnhancerContext',
    'Model',
    'Vad',
    'VadAsync',
    'VadContext',
    '_setSdkId',
  ]) {
    assert.equal(typeof sdk[name], 'function', `missing public export ${name}`);
  }
  assert.equal(sdk.EnhancerParameter.Bypass, 0);
  assert.equal(sdk.EnhancerParameter.EnhancementLevel, 1);
  assert.equal(sdk.VadParameter.SpeechHoldDuration, 0);
  assert.equal(sdk.VadParameter.Sensitivity, 1);
  assert.equal(sdk.VadParameter.MinimumSpeechDuration, 2);
  assert.equal(sdk.experimental.Backend.Cpu, 0);
  assert.equal(sdk.experimental.Backend.Cuda, 1);
  assert.equal(sdk.experimental.HandoverDetectorParameter.Threshold, 0);
  assert.equal(typeof sdk.EnhancerAsync.prototype.withConfig, 'function');
  assert.equal(typeof sdk.experimental.BatchEnhancer.prototype.createStream, 'function');

  const modelDir = mkdtempSync(join(tmpdir(), 'aic-sdk-consumer-'));
  let vadModel;
  let enhModel;
  const result = {
    sdkVersion: sdk.getVersion(),
    compatibleModelVersion,
    sampleRate: 0,
    blockSize: 0,
    invalidModelRejected: false,
    invalidLicenseRejected: false,
    disposeEnforced: false,
  };
  try {
    const vadPath = await sdk.Model.download('vad-ms-2.1-xxs-16khz', modelDir);
    assert.ok(vadPath.endsWith('.aicmodel'));
    assert.ok(existsSync(vadPath));
    vadModel = sdk.Model.fromFile(vadPath);
    assert.ok(vadModel.getId().startsWith('vad-ms-2.1-xxs-16khz'));
    const sampleRate = vadModel.getOptimalSampleRate();
    assert.ok(sampleRate >= 8000);
    const blockSize = vadModel.getOptimalBlockSize(sampleRate);
    assert.ok(blockSize > 0);
    assert.ok(vadModel.getOptimalBlockSize(48000) > blockSize);
    assert.throws(() => new sdk.Vad(vadModel, 'not-a-valid-license'), /License key format is invalid/);

    const enhPath = await sdk.Model.download('quail-vf-2.3-s-16khz', modelDir);
    assert.ok(existsSync(enhPath));
    enhModel = sdk.Model.fromFile(enhPath);
    assert.ok(enhModel.getId().startsWith('quail-vf-2.3-s-16khz'));
    assert.throws(() => new sdk.Enhancer(enhModel, 'not-a-valid-license'), /License key format is invalid/);
    assert.throws(() => new sdk.Vad(enhModel, 'not-a-valid-license'), /model type is not supported/i);

    const invalidPath = join(modelDir, 'invalid.aicmodel');
    writeFileSync(invalidPath, 'not a model');
    assert.throws(() => sdk.Model.fromFile(invalidPath), /invalid or corrupted/i);
    assert.throws(() => sdk.Model.fromFile(join(modelDir, 'missing.aicmodel')), /cannot be opened/i);

    vadModel.dispose();
    assert.throws(() => vadModel.getId(), /Model has been disposed/);
    assert.doesNotThrow(() => vadModel.dispose());
    enhModel.dispose();
    assert.throws(() => enhModel.getOptimalSampleRate(), /Model has been disposed/);

    result.sampleRate = sampleRate;
    result.blockSize = blockSize;
    result.invalidModelRejected = true;
    result.invalidLicenseRejected = true;
    result.disposeEnforced = true;
  } finally {
    enhModel?.dispose();
    vadModel?.dispose();
    rmSync(modelDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  return { result, assets: [] };
}
