import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';

const upstream = '@swc/minifier';
const portPackage = '@ohos-npm-ports/swc-minifier';
const nativeBinary = 'minifier.openharmony-arm64.node';

function hostSuffix() {
  if (process.platform === 'darwin') return `darwin-${process.arch}`;
  if (process.platform === 'win32') return `win32-${process.arch}-msvc`;
  if (process.platform === 'linux') {
    const glibc = process.report?.getReport?.()?.header?.glibcVersionRuntime;
    return `linux-${process.arch}-${glibc ? 'gnu' : 'musl'}`;
  }
  return `${process.platform}-${process.arch}`;
}

const LICENSE_SOURCE = `/*!
 * @license MIT
 */
console.log("minifier");`;

const COMPUTE_SOURCE = `
function compute(longName, otherName) {
    const unusedValue = 42;
    const sum = longName + otherName;
    return sum;
}
console.log(compute(3, 4));
`;

export default async function test({ importPackage, requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const root = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.ok(!pkg.publishConfig, 'published manifest must not force provenance');
    assert.ok(!pkg.files || pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    const binaryPath = join(root, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assert.ok(
      readFileSync(binaryPath).subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])),
      'OpenHarmony binding is not an ELF file',
    );
    const loader = readFileSync(join(root, 'binding.js'), 'utf8');
    assert.match(loader, /if \(process\.platform === 'openharmony'\)/);
    assert.ok(loader.includes("require('./minifier.openharmony-arm64.node')"));
  }

  const cjs = requirePackage(upstream);
  const esm = await importPackage(upstream);
  for (const name of ['minify', 'minifySync']) {
    assert.equal(typeof cjs[name], 'function', `missing CJS export ${name}`);
    assert.equal(typeof esm[name], 'function', `missing ESM export ${name}`);
  }

  const binding = requirePackage(`${upstream}/binding.js`);
  for (const name of ['getTargetTriple', 'initCustomTraceSubscriber', 'minify', 'minifySync', 'newMangleNameCache']) {
    assert.equal(typeof binding[name], 'function', `missing binding export ${name}`);
  }
  const targetTriple = binding.getTargetTriple();
  assert.equal(typeof targetTriple, 'string');
  assert.ok(targetTriple.length > 0);
  if (process.platform === 'openharmony' && mode === 'overrides') {
    assert.equal(targetTriple, 'aarch64-unknown-linux-ohos');
  }

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedBindings = Object.keys(projectRequire.cache)
    .filter((file) => file.endsWith('.node'))
    .map((file) => file.replaceAll('\\', '/'));
  let loadedBinding;
  if (process.platform === 'openharmony' && mode === 'overrides') {
    const expected = join(root, nativeBinary).replaceAll('\\', '/');
    assert.ok(loadedBindings.includes(expected), `OpenHarmony loader did not select the packaged binding: ${loadedBindings.join(', ')}`);
    loadedBinding = expected;
  } else {
    const expected = `minifier.${hostSuffix()}.node`;
    loadedBinding = loadedBindings.find((file) => file.endsWith(`/${expected}`));
    assert.ok(loadedBinding, `native binding for ${expected} was not loaded: ${loadedBindings.join(', ')}`);
  }

  const basic = cjs.minifySync('const foo = 1; console.log(foo);', {
    ecma: 2023,
    compress: false,
    mangle: false,
  });
  assert.equal(basic.code, 'const foo=1;console.log(foo);');
  assert.equal(basic.map, undefined);
  assert.deepEqual(await cjs.minify('const foo = 1; console.log(foo);', {
    ecma: 2023,
    compress: false,
    mangle: false,
  }), basic);

  const extracted = cjs.minifySync(LICENSE_SOURCE, {
    compress: false,
    mangle: false,
    extractComments: true,
  });
  assert.equal(extracted.code, 'console.log("minifier");');
  assert.deepEqual(extracted.extractedComments, ['/*!\n * @license MIT\n */']);

  const preserved = cjs.minifySync(LICENSE_SOURCE, {
    compress: false,
    mangle: false,
    format: { comments: 'some' },
    extractComments: 'all',
  });
  assert.ok(preserved.code.includes('@license MIT'));
  assert.deepEqual(preserved.extractedComments, ['/*!\n * @license MIT\n */']);

  const compressedOptions = { compress: true, mangle: true, module: false };
  const compressed = cjs.minifySync(COMPUTE_SOURCE, compressedOptions);
  assert.ok(compressed.code.length < COMPUTE_SOURCE.length);
  assert.ok(!compressed.code.includes('unusedValue'));
  assert.ok(!compressed.code.includes('longName'));
  assert.ok(!compressed.code.includes('otherName'));
  const logged = [];
  new Function('console', compressed.code)({ log: (value) => logged.push(value) });
  assert.deepEqual(logged, [7]);
  assert.deepEqual(await cjs.minify(COMPUTE_SOURCE, compressedOptions), compressed);

  const bufferResult = cjs.minifySync(Buffer.from(COMPUTE_SOURCE), compressedOptions);
  assert.deepEqual(bufferResult, compressed);

  const withMap = cjs.minifySync(COMPUTE_SOURCE, {
    ...compressedOptions,
    sourceMap: true,
  });
  assert.equal(typeof withMap.map, 'string');
  const sourceMap = JSON.parse(withMap.map);
  assert.equal(sourceMap.version, 3);
  assert.ok(Array.isArray(sourceMap.sources));
  assert.ok(sourceMap.sources.length > 0);
  assert.equal(cjs.minifySync(COMPUTE_SOURCE, { ...compressedOptions, sourceMap: true }).map, withMap.map);

  assert.throws(() => cjs.minifySync('function (', {}), /failed to parse input file/);
  assert.throws(() => cjs.minifySync('const x = 1;', { unsupportedOption: true }));

  assert.deepEqual(esm.minifySync('const foo = 1; console.log(foo);', {
    ecma: 2023,
    compress: false,
    mangle: false,
  }), basic);
  assert.deepEqual(await esm.minify(COMPUTE_SOURCE, compressedOptions), compressed);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      targetTriple,
      binding: basename(loadedBinding),
      basicCode: basic.code,
      asyncMatchesSync: true,
      extractedComments: extracted.extractedComments,
      preservedLicense: true,
      compressedLength: compressed.code.length,
      runtimeValue: logged[0],
      bufferInput: true,
      sourceMapVersion: sourceMap.version,
      invalidSyntaxRejected: true,
      esmMatchesCjs: true,
    },
    assets: [],
  };
}
