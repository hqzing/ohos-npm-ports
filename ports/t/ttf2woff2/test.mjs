import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'ttf2woff2';
const portPackage = '@ohos-npm-ports/ttf2woff2';
const fixtureTtfBase64 =
  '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';
const expectedWoff2Base64 =
  'd09GMgABAAAAAAQwAAsAAAAACSgAAAPiAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHEIGVgCDaAqFAIQUATYCJAMoCxYABCAFhCIHgQcb3gdRVG+aZD8K3LUwNvHjVSlVOLi8nd/3rnuNINqP3+wT/SKKWSS7VDHPYpVWISQ67abazAViA7UYtM6Za0Uji8SWLpu71pOrapLK08x+/ffx9PwHBvB5jpku0opn+wsA66LI4KKZ7g2kyjJoQnF3eHTMdyyva1Ke/fRqAp0luahD7b2jwKJARgXikSq7gKVkV/TUhkaoWhK34zAozcqrVMBk/OPHmG0BMmWOzD13p80LGomp6TcGpWI9B8xl5NgFKIhHra47mDS1C6PzexscBFQKIVsrADE59M6psBKZXAGOSh10rSUq5D8TUOUA+ASZFiucFyTISJCToCBBSYKKBDUJGtIZWtCBCUCPP/gH9EOeTFBdLh3tHEOeNV7km6bNXXz2aeTZvhfR56nnLs2JXHQsTCSo+Hl+71kQiTnnxy9Tp690tLApi8HicTDSxC6OxhGL3XucEYmxuH2JHvP3svxxh+M4cFRluqyfWRKxsmyjdA0JIcZkNanl4PfGsTY6hiBkKUoQhLJ/X8y5z7Q6HRP2i8UW19Zn1tVmNdTl1DcsBpGTaW0JPsqXxwWKW9zPs3N5URp3dE9GrMX0QTsHvxqts3/o275Y2JqXM/tY87Pb+o85s4xfzXm1DPS31W8B3fVSO6/4eouXGtPb3Ea6qCTNIrTqRrqpxPmMYZqak1somjKUkiiHW9JNdPMUb+7adcZEJVspymrFrKHD2h2v05IxDo9FjZphrWc0zeQoDXuaShh6rGS00NMmcF27znJTReYhbLNT1ltjPEA/WlufsJPBgidDZjd9c9zEXfp1q3bUjs0qs9YwqXTj4S7Q8Bf5yy/eAbiqFsBJW2JVG/eF9dyffmnf0+UUgv+tVw/X/rf0n0JDUIxPNzLM+i+k/c9bS+6MB8ZkbgHOceOtugrmBToPMCArhTt8JZUw4v3antCOriRTa3NtnhpHgFhQZ1HqraHS2o3OTuXLe+NcGFG0whiCkBnyGbkxx4kF9TxKUx6iMuY7Olf83K63JcpVDwrpEgqRYSiHAy5cVifjxiHWVRQSi/IL6/t0wBDELgK9onu9qE/IxYRIooRRUGzvWQ8GAkjUMPJBD8lXCNGqCwqktrn5HhQEKg8kRCfFv0UMg2RhAS64r0ktMQ7CJlntTFQkX+EYYoc+NE7chYC8093WE+kmyIoRxBoukmBIkKh9ngMK0BQi0tr7+UAeRD5lRkJTrQC3k8bq809gDF7HFn+OW3aRRR5FlFFFHU200UWvfKm5PNAkq0QJu1kXxmgyz8uNoYwfgBLhyrAqK8RiHBDWTDJCcgCaMAyiCWgmkyohEAMAAA==';
const ttf = Buffer.from(fixtureTtfBase64, 'base64');
const expectedWoff2 = Buffer.from(expectedWoff2Base64, 'base64');

export default async function test({ projectDir, requirePackage, importPackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    const prebuild = join(packageDir, 'prebuilds', 'openharmony-arm64', 'addon.node');
    assert.ok(existsSync(prebuild), `missing OpenHarmony prebuild: ${prebuild}`);
    const stat = lstatSync(prebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony prebuild must not be empty');
    const header = readFileSync(prebuild).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2);
    assert.equal(header[5], 1);
    assert.equal(header.readUInt16LE(18), 183);
    assert.equal(pkg.scripts?.install, 'node install/try-build.js');
    assert.match(
      readFileSync(join(packageDir, 'install', 'try-build.js'), 'utf8'),
      /process\.platform === 'openharmony'/,
    );
    if (process.platform === 'openharmony') {
      assert.ok(
        !existsSync(join(packageDir, 'builderror.log')),
        'install hook must skip node-gyp on OpenHarmony',
      );
    }
  }

  const ttf2woff2 = (await importPackage(upstream)).default;
  assert.equal(typeof ttf2woff2, 'function');
  const output = ttf2woff2(ttf);
  assert.ok(Buffer.isBuffer(output), 'conversion must return a Buffer');
  assert.equal(output.length, 1072);
  assert.ok(output.equals(expectedWoff2), 'converted WOFF2 differs from the expected fixture');

  assert.throws(
    () => ttf2woff2(Buffer.alloc(512, 0xff)),
    /E_CONVERT_ERROR/,
    'invalid font input must be rejected',
  );

  const binPath = join(packageDir, 'bin', 'ttf2woff2.js');
  const cli = spawnSync(process.execPath, [binPath], {
    cwd: projectDir,
    env: process.env,
    input: ttf,
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(cli.status, 0, cli.stderr?.toString() || 'CLI failed');
  assert.ok(cli.stdout.equals(expectedWoff2), 'CLI output differs from the expected WOFF2 fixture');

  const wasmScript = `
    import { createRequire } from 'node:module';
    import { pathToFileURL } from 'node:url';
    const require = createRequire(process.cwd() + '/package.json');
    const mod = await import(pathToFileURL(require.resolve('ttf2woff2')).href);
    const input = Buffer.from(process.env.TTF2WOFF2_FIXTURE, 'base64');
    process.stdout.write(mod.default(input).toString('base64'));
  `;
  const wasm = spawnSync(process.execPath, ['--input-type=module', '-e', wasmScript], {
    cwd: projectDir,
    env: {
      ...process.env,
      TTF2WOFF2_VERSION: 'wasm',
      TTF2WOFF2_FIXTURE: fixtureTtfBase64,
    },
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(wasm.status, 0, wasm.stderr || 'WASM fallback failed');
  assert.equal(wasm.stdout, expectedWoff2Base64, 'WASM fallback output differs from the expected fixture');

  if (process.platform === 'openharmony') {
    const prebuild = join(packageDir, 'prebuilds', 'openharmony-arm64', 'addon.node');
    const binding = requirePackage(prebuild);
    assert.equal(typeof binding.convert, 'function');
    assert.match(Function.prototype.toString.call(binding.convert), /\[native code\]/);
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      sharedObjects.includes(prebuild.replaceAll('\\', '/')),
      `OpenHarmony prebuild was not loaded: ${sharedObjects.join(', ')}`,
    );
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      outputBytes: output.length,
      outputMatches: true,
      invalidInputRejected: true,
      cliMatches: true,
      wasmMatches: true,
    },
    assets: [],
  };
}
