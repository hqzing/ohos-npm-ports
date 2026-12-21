// @test-platforms: openharmony
// @test-platform-reason: Upstream ships only a macOS arm64 N-API binary and marks the package darwin-only; this port replaces it with a source-built OpenHarmony arm64 binding, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@oxfmt/darwin-arm64';
const portPackage = '@ohos-npm-ports/oxfmt-darwin-arm64';
const nativeBinary = 'oxfmt.openharmony-arm64.node';
const legacyBinary = 'oxfmt.darwin-arm64.node';

function assertAarch64Elf(binaryPath) {
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = Buffer.alloc(20);
  const fd = openSync(binaryPath, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding is not ELF');
  assert.equal(header[4], 2, 'binding is not 64-bit ELF');
  assert.equal(header[5], 1, 'binding is not little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding is not AArch64 ELF');
  assert.ok(
    readFileSync(binaryPath).includes(Buffer.from('napi_register_module_v1')),
    'binding does not register an N-API module',
  );
}

export default async function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageDir = dirname(manifestPath);
  const binaryPath = join(packageDir, nativeBinary);

  if (mode === 'overrides') {
    assert.equal(pkg.main, nativeBinary);
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.license, 'MIT');
    assert.equal(pkg.type, 'commonjs');
    assert.ok(Array.isArray(pkg.files), 'published files must be an array');
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.ok(!pkg.files.includes(legacyBinary), 'macOS Mach-O binary must not be published');
    assert.equal(existsSync(join(packageDir, legacyBinary)), false, 'macOS Mach-O binary must not be installed');
    assertAarch64Elf(binaryPath);
  }

  const addon = requirePackage(upstream);
  assert.equal(typeof addon.format, 'function');
  assert.equal(typeof addon.runCli, 'function');
  assert.equal(addon.Severity.Error, 'Error');
  assert.equal(addon.Severity.Warning, 'Warning');
  assert.equal(addon.Severity.Advice, 'Advice');

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loadedBindings = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => realpathSync(file));
    assert.ok(
      loadedBindings.includes(realpathSync(binaryPath)),
      `OpenHarmony binding was not loaded: ${loadedBindings.join(', ')}`,
    );
  }

  const noPlugins = async () => [];
  const failEmbedded = async () => {
    throw new Error('unexpected embedded formatter callback');
  };
  const failFile = async () => {
    throw new Error('unexpected file formatter callback');
  };
  const passthroughTailwind = async (_filepath, _options, classes) => classes;

  // Native TypeScript and JavaScript formatting through the addon API.
  const typed = await addon.format('example.ts', 'const x:number=42', {}, noPlugins, failEmbedded, failFile, passthroughTailwind);
  assert.equal(typed.code, 'const x: number = 42;\n');
  assert.deepEqual(typed.errors, []);

  const options = {
    quoteProps: 'as-needed',
    printWidth: 120,
    semi: false,
    experimentalSortPackageJson: false,
    experimentalSortImports: { partitionByComment: false },
  };
  const configured = await addon.format('example.ts', "const x={'y':1}", options, noPlugins, failEmbedded, failFile, passthroughTailwind);
  assert.equal(configured.code, 'const x = { y: 1 }\n');
  assert.deepEqual(configured.errors, []);

  const jsx = await addon.format('component.tsx', 'const x=<div a={1}/>', {}, noPlugins, failEmbedded, failFile, passthroughTailwind);
  assert.equal(jsx.code, 'const x = <div a={1} />;\n');
  assert.deepEqual(jsx.errors, []);

  const wrapped = await addon.format('wrap.mjs', 'function f(){return 1}', { printWidth: 20 }, noPlugins, failEmbedded, failFile, passthroughTailwind);
  assert.equal(wrapped.code, 'function f() {\n  return 1;\n}\n');
  assert.deepEqual(wrapped.errors, []);

  // Configuration and parser errors are reported without throwing.
  const invalidOption = await addon.format('example.ts', 'const x=1', { semi: 'invalid' }, noPlugins, failEmbedded, failFile, passthroughTailwind);
  assert.equal(invalidOption.code, 'const x=1');
  assert.equal(invalidOption.errors.length, 1);
  assert.match(invalidOption.errors[0].message, /Failed to parse configuration/);

  const syntaxError = await addon.format('broken.ts', 'const =', {}, noPlugins, failEmbedded, failFile, passthroughTailwind);
  assert.equal(syntaxError.code, 'const =');
  assert.ok(syntaxError.errors.length > 0, 'invalid syntax must return a diagnostic');
  assert.match(syntaxError.errors[0].message, /Unexpected token/);

  // Non-JS files are delegated to the JavaScript file formatter callback.
  const fileCalls = [];
  const jsonFileFormatter = async (_options, parserName, fileName, code) => {
    fileCalls.push({ parserName, fileName });
    if (parserName === 'json-stringify' || parserName === 'json') {
      return `${JSON.stringify(JSON.parse(code), null, 2)}\n`;
    }
    throw new Error(`unexpected parser ${parserName}`);
  };
  const packageSource = JSON.stringify({ version: '1.0.0', name: 'my-package' });
  const sortedPackage = await addon.format('package.json', packageSource, {}, noPlugins, failEmbedded, jsonFileFormatter, passthroughTailwind);
  assert.equal(sortedPackage.code, '{\n  "name": "my-package",\n  "version": "1.0.0"\n}\n');
  assert.deepEqual(sortedPackage.errors, []);
  const unsortedPackage = await addon.format('package.json', packageSource, { experimentalSortPackageJson: false }, noPlugins, failEmbedded, jsonFileFormatter, passthroughTailwind);
  assert.equal(unsortedPackage.code, '{\n  "version": "1.0.0",\n  "name": "my-package"\n}\n');
  assert.deepEqual(unsortedPackage.errors, []);
  assert.deepEqual(fileCalls.map((call) => call.parserName), ['json-stringify', 'json-stringify']);
  assert.deepEqual(fileCalls.map((call) => call.fileName), ['package.json', 'package.json']);

  let vueCall;
  const vueFileFormatter = async (_options, parserName, fileName, code) => {
    vueCall = { parserName, fileName, code };
    return `<formatted>${code}</formatted>`;
  };
  const vue = await addon.format(
    'Component.vue',
    '<template><div>Vue</div></template>',
    {},
    noPlugins,
    failEmbedded,
    vueFileFormatter,
    passthroughTailwind,
  );
  assert.equal(vue.code, '<formatted><template><div>Vue</div></template></formatted>');
  assert.deepEqual(vue.errors, []);
  assert.deepEqual(vueCall, {
    parserName: 'vue',
    fileName: 'Component.vue',
    code: '<template><div>Vue</div></template>',
  });

  // Embedded template languages use the embedded formatter callback.
  let embeddedCall;
  const embeddedFormatter = async (_options, parserName, code) => {
    embeddedCall = { parserName, code };
    return `EMB:${code}`;
  };
  const embedded = await addon.format(
    'embedded.mjs',
    'const css = css`a{color:red}`;',
    {},
    noPlugins,
    embeddedFormatter,
    failFile,
    passthroughTailwind,
  );
  assert.equal(embedded.code, 'const css = css`\n  EMB:a{color:red}\n`;\n');
  assert.deepEqual(embedded.errors, []);
  assert.deepEqual(embeddedCall, { parserName: 'css', code: 'a{color:red}' });

  // Tailwind class sorting uses the JS callback and writes the sorted result back.
  let tailwindCall;
  const tailwindFormatter = async (filepath, callbackOptions, classes) => {
    tailwindCall = { filepath, classes, enabled: callbackOptions._tailwindPluginEnabled };
    return classes.map((value) => `TW:${value}`);
  };
  const tailwind = await addon.format(
    'tailwind.tsx',
    'const x = <div className="z-10 p-2" />;',
    { experimentalTailwindcss: { config: 'tailwind.config.js' } },
    noPlugins,
    failEmbedded,
    failFile,
    tailwindFormatter,
  );
  assert.equal(tailwind.code, 'const x = <div className="TW:z-10 p-2" />;\n');
  assert.deepEqual(tailwind.errors, []);
  assert.deepEqual(tailwindCall, { filepath: 'tailwind.tsx', classes: ['z-10 p-2'], enabled: true });

  // CLI binding reports its version and formats a real project file in place.
  const cliVersion = await addon.runCli(['--version'], noPlugins, failEmbedded, failFile, passthroughTailwind);
  assert.deepEqual(cliVersion, ['cli', 0]);

  const workDir = mkdtempSync(join(tmpdir(), 'oxfmt-port-'));
  try {
    const sourceFile = join(workDir, 'sample.ts');
    writeFileSync(sourceFile, 'const value:number=42');
    const cliScript = `
      const addon = require(process.env.OXFMT_PORT_PACKAGE_DIR);
      const callbacks = [
        async () => [],
        async () => { throw new Error('unexpected embedded formatter callback'); },
        async () => { throw new Error('unexpected file formatter callback'); },
        async (_filepath, _options, classes) => classes,
      ];
      addon.runCli(['--write', 'sample.ts'], ...callbacks)
        .then((result) => console.log(JSON.stringify(result)))
        .catch((error) => { console.error(error); process.exit(1); });
    `;
    const child = run(process.execPath, ['-e', cliScript], {
      cwd: workDir,
      capture: true,
      timeout: 60000,
      env: { OXFMT_PORT_PACKAGE_DIR: packageDir },
    });
    assert.deepEqual(JSON.parse(child.stdout.trim()), ['cli', 0]);
    assert.equal(readFileSync(sourceFile, 'utf8'), 'const value: number = 42;\n');
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      binding: nativeBinary,
      exports: Object.keys(addon).length,
      typescript: true,
      javascript: true,
      jsx: true,
      options: true,
      diagnostics: true,
      fileFormatter: true,
      embeddedFormatter: true,
      tailwindClasses: true,
      packageJsonSort: true,
      cli: true,
    },
    assets: [],
  };
}
