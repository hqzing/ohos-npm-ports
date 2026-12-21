import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@mirascript/napi';
const portPackage = '@ohos-npm-ports/mirascript-napi';
const nativeBinary = 'mirascript.openharmony-arm64.node';

function assertAarch64Elf(binaryPath) {
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  const header = readFileSync(binaryPath).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be 64-bit');
  assert.equal(header[5], 1, 'binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
}

export default async function test({
  projectDir,
  requirePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json');
  assert.ok(existsSync(manifestPath), `missing installed manifest: ${manifestPath}`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'dist/index.js');
    assert.equal(pkg.types, 'dist/index.d.ts');
    assert.equal(pkg.exports, './dist/index.js');
    assert.ok(Array.isArray(pkg.files), 'published manifest must declare files');
    for (const file of ['dist/index.js', 'dist/index.d.ts', `dist/${nativeBinary}`]) {
      assert.ok(pkg.files.includes(file), `published manifest must include ${file}`);
    }
    const binaryPath = join(packageRoot, 'dist', nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assertAarch64Elf(binaryPath);
    const loader = readFileSync(join(packageRoot, 'dist', 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(loader.includes(`require('./${nativeBinary}')`), 'loader must select the packaged OpenHarmony binding');
    const optional = Object.entries(pkg.optionalDependencies ?? {});
    assert.ok(optional.length > 0, 'upstream platform optionalDependencies must be preserved');
    for (const [name, range] of optional) {
      assert.equal(range, version, `optionalDependencies["${name}"] must keep the upstream version`);
    }
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api.compile, 'function', 'missing compile export');
  assert.equal(typeof api.compileSync, 'function', 'missing compileSync export');
  assert.equal(typeof api.JsCompileResult, 'function', 'missing JsCompileResult export');
  assert.equal(api.__napiBindingTarget, 'native');
  assert.match(
    Function.prototype.toString.call(api.compileSync),
    /\[native code\]/,
    'compileSync must be provided by the native addon',
  );

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loadedBindings = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loadedBindings.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony loader did not select the packaged binding: ${loadedBindings.join(', ')}`,
    );
  }

  const validSource = 'let answer = 40; // comment\nfn add(a, b) { a + b }\nadd(answer, 2)';
  const syncResult = api.compileSync(validSource, {});
  assert.ok(syncResult instanceof api.JsCompileResult, 'compileSync must return JsCompileResult');
  assert.ok(syncResult.chunk instanceof Uint8Array, 'compiled chunk must be a Uint8Array');
  assert.ok(syncResult.diagnostics instanceof Uint32Array, 'diagnostics must be a Uint32Array');
  assert.equal(syncResult.diagnostics.length, 0, 'valid script must have no diagnostics');
  assert.ok(syncResult.chunk.length > 8, 'compiled chunk must contain bytecode');
  const chunk = Buffer.from(syncResult.chunk);
  assert.equal(chunk.readUInt32LE(0), chunk.length - 4, 'bytecode header length must match the chunk');

  const repeated = api.compileSync(validSource, {});
  assert.deepEqual(Buffer.from(repeated.chunk), chunk, 'compileSync must be deterministic');
  const byteArray = api.compileSync(new Uint8Array(Buffer.from(validSource)), {});
  assert.equal(byteArray.diagnostics.length, 0);
  assert.deepEqual(Buffer.from(byteArray.chunk), chunk, 'Uint8Array input must produce identical bytecode');

  const unicodeSource = 'let s = "你好, Mira";\ns';
  const unicodeResult = api.compileSync(unicodeSource, {});
  assert.equal(unicodeResult.diagnostics.length, 0, 'unicode script must compile cleanly');
  assert.ok(unicodeResult.chunk.length > 0);

  const loopResult = api.compileSync(
    'let mut total = 0; for value in 1..10 { total += value; } total',
    {},
  );
  assert.equal(loopResult.diagnostics.length, 0, 'loop script must compile cleanly');
  assert.ok(loopResult.chunk.length > 0);

  const syntaxResult = api.compileSync('1+', {});
  assert.equal(syntaxResult.chunk ?? null, null, 'invalid script must not emit bytecode');
  assert.ok(syntaxResult.diagnostics instanceof Uint32Array);
  assert.ok(syntaxResult.diagnostics.length >= 5, 'invalid script must report diagnostics');
  assert.equal(syntaxResult.diagnostics.length % 5, 0, 'diagnostics must be encoded in groups of five');
  const syntaxCodes = [...syntaxResult.diagnostics].filter((_, index) => index % 5 === 4);
  assert.ok(syntaxCodes.every((code) => Number.isInteger(code) && code >= 1000 && code < 3000));

  const overflowResult = api.compileSync('1.2e999', {});
  assert.equal(overflowResult.chunk ?? null, null);
  const overflowCodes = [...overflowResult.diagnostics].filter((_, index) => index % 5 === 4);
  assert.ok(overflowCodes.includes(1013), 'numeric overflow must report its diagnostic code');

  const invalidText = 'let s = "中文";\r\n"🌍中" + a.01';
  const utf8 = api.compileSync(invalidText, { diagnostic_position_encoding: 'Utf8' });
  const utf16 = api.compileSync(invalidText, { diagnostic_position_encoding: 'Utf16' });
  const utf32 = api.compileSync(invalidText, { diagnostic_position_encoding: 'Utf32' });
  for (const result of [utf8, utf16, utf32]) {
    assert.equal(result.chunk ?? null, null);
    assert.ok(result.diagnostics.length >= 5);
  }
  assert.notDeepEqual([...utf8.diagnostics], [...utf16.diagnostics]);
  assert.notDeepEqual([...utf16.diagnostics], [...utf32.diagnostics]);

  const asyncResult = await api.compile(validSource, {});
  assert.ok(asyncResult instanceof api.JsCompileResult, 'compile must return JsCompileResult');
  assert.equal(asyncResult.diagnostics.length, 0);
  assert.deepEqual(Buffer.from(asyncResult.chunk), chunk, 'async and sync compilation must match');
  const asyncInvalid = await api.compile('1+', {});
  assert.equal(asyncInvalid.chunk ?? null, null);
  assert.deepEqual([...asyncInvalid.diagnostics], [...syntaxResult.diagnostics]);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeBinding: true,
      compileSync: true,
      asyncCompile: true,
      bytecodeBytes: chunk.length,
      bytecodeHeader: chunk.readUInt32LE(0),
      diagnosticsCodes: syntaxCodes,
      encodingAware: true,
      unicode: true,
      loop: true,
    },
    assets: [],
  };
}
