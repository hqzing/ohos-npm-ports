// @test-platforms: openharmony
// @test-platform-reason: Upstream publishes only a Windows arm64 N-API binary and marks the package win32-only; this port replaces it with a source-built OpenHarmony arm64 binding, so functional verification targets OpenHarmony.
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

const upstream = '@oxfmt/win32-arm64';
const portPackage = '@ohos-npm-ports/oxfmt-win32-arm64';
const nativeBinary = 'oxfmt.openharmony-arm64.node';
const legacyBinary = 'oxfmt.win32-arm64.node';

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

function cliScript() {
  return [
    'const { format, runCli } = require(process.env.OXFMT_PACKAGE_ROOT);',
    'if (typeof format !== "function" || typeof runCli !== "function") throw new Error("missing native exports");',
    'const calls = { init: 0, file: [], embedded: [], tailwind: [] };',
    'const callbacks = [',
    '  async (numThreads) => { calls.init += 1; if (!Number.isInteger(numThreads) || numThreads < 1) throw new Error("bad thread count"); return []; },',
    '  async (_options, parserName, code) => { calls.embedded.push(parserName); return code; },',
    '  async (_options, parserName, fileName, code) => {',
    '    calls.file.push([parserName, fileName]);',
    '    if (parserName === "json" || parserName === "json-stringify") return JSON.stringify(JSON.parse(code), null, 2) + "\\n";',
    '    return code;',
    '  },',
    '  async (_filepath, _options, classes) => { calls.tailwind.push([...classes]); return classes.map((value) => value.split(/\\s+/).sort().join(" ")); },',
    '];',
    'const args = JSON.parse(process.env.OXFMT_ARGS);',
    '(async () => {',
    '  const result = await runCli(args, ...callbacks);',
    '  process.stdout.write("\\n__OXFMT_RESULT__" + JSON.stringify({ result, calls }) + "\\n");',
    '})().catch((error) => { console.error(error); process.exit(1); });',
  ].join('\n');
}

function runCliChild(run, packageRoot, args, options) {
  const result = run(process.execPath, ['-e', cliScript()], {
    capture: true,
    timeout: 30000,
    ...options,
    env: {
      ...(options?.env ?? {}),
      OXFMT_PACKAGE_ROOT: packageRoot,
      OXFMT_ARGS: JSON.stringify(args),
    },
  });
  const marker = '\n__OXFMT_RESULT__';
  const index = result.stdout.lastIndexOf(marker);
  assert.notEqual(index, -1, `missing CLI result marker: ${result.stdout}`);
  const payload = JSON.parse(result.stdout.slice(index + marker.length).trim());
  return { ...payload, stdout: result.stdout.slice(0, index), stderr: result.stderr, code: result.code };
}

export default async function test({
  requirePackage,
  resolvePackage,
  run,
  projectDir,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageDir = dirname(manifestPath);
  const binaryPath = join(packageDir, nativeBinary);

  if (mode === 'overrides') {
    assert.equal(pkg.main, nativeBinary);
    assert.equal(pkg.type, 'commonjs');
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.license, 'MIT');
    assert.ok(Array.isArray(pkg.files), 'published files must be an array');
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.ok(pkg.files.includes('LICENSE'), 'published files must include LICENSE');
    assert.ok(!pkg.files.includes(legacyBinary), 'Windows arm64 binary must not be published');
    assert.equal(existsSync(join(packageDir, legacyBinary)), false, 'Windows arm64 binary must not be installed');
    assertAarch64Elf(binaryPath);
  }

  const binding = requirePackage(upstream);
  assert.deepEqual(Object.keys(binding).sort(), ['Severity', 'format', 'runCli']);
  assert.equal(binding.Severity.Error, 'Error');
  assert.equal(binding.Severity.Warning, 'Warning');
  assert.equal(binding.Severity.Advice, 'Advice');
  if (mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loadedBindings = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => realpathSync(file));
    assert.ok(
      loadedBindings.includes(realpathSync(binaryPath)),
      `OpenHarmony binding was not loaded: ${loadedBindings.join(', ')}`,
    );
  }

  const callState = { init: 0, embedded: [], file: [], tailwind: [] };
  const callbacks = [
    async (numThreads) => {
      callState.init += 1;
      assert.equal(numThreads, 1);
      return [];
    },
    async (_options, parserName, code) => {
      callState.embedded.push({ parserName, code });
      return 'div {\n  color: red;\n}\n';
    },
    async (_options, parserName, fileName, code) => {
      callState.file.push({ parserName, fileName });
      if (parserName === 'json' || parserName === 'json-stringify') {
        return `${JSON.stringify(JSON.parse(code), null, 2)}\n`;
      }
      return code;
    },
    async (_filepath, _options, classes) => {
      callState.tailwind.push([...classes]);
      return classes.map((value) => value.split(/\s+/).sort().join(' '));
    },
  ];

  // Native JavaScript/TypeScript formatting through the Rust formatter.
  const defaultResult = await binding.format('sample.ts', 'const x:number=42', {}, ...callbacks);
  assert.deepEqual(defaultResult.errors, []);
  assert.equal(defaultResult.code, 'const x: number = 42;\n');
  assert.equal(callState.init, 1);

  const optionsResult = await binding.format(
    'sample.ts',
    'const value={alpha:1,beta:2}',
    { semi: false, singleQuote: true, printWidth: 120 },
    ...callbacks,
  );
  assert.deepEqual(optionsResult.errors, []);
  assert.equal(optionsResult.code, 'const value = { alpha: 1, beta: 2 }\n');

  const wrapResult = await binding.format(
    'sample.ts',
    'const value = someFunctionName(alpha, beta, gamma, delta);',
    { printWidth: 40 },
    ...callbacks,
  );
  assert.deepEqual(wrapResult.errors, []);
  assert.equal(
    wrapResult.code,
    'const value = someFunctionName(\n  alpha,\n  beta,\n  gamma,\n  delta,\n);\n',
  );

  const tsxResult = await binding.format(
    'Component.tsx',
    'const App=()=> <div className="card">Hello</div>',
    { jsxSingleQuote: true, printWidth: 80 },
    ...callbacks,
  );
  assert.deepEqual(tsxResult.errors, []);
  assert.equal(tsxResult.code, "const App = () => <div className='card'>Hello</div>;\n");

  // Embedded template callback path.
  const embeddedResult = await binding.format(
    'styles.ts',
    'const styles = css`div{color:red}`;',
    {},
    ...callbacks,
  );
  assert.deepEqual(embeddedResult.errors, []);
  assert.equal(callState.embedded.length, 1);
  assert.equal(callState.embedded[0].parserName, 'css');
  assert.equal(callState.embedded[0].code, 'div{color:red}');
  assert.equal(embeddedResult.code, 'const styles = css`\n  div {\n    color: red;\n  }\n`;\n');

  // External file callback path for JSON and package.json sorting.
  callState.file.length = 0;
  const jsonResult = await binding.format('data.json', '{"b":1,"a":2}', {}, ...callbacks);
  assert.deepEqual(jsonResult.errors, []);
  assert.equal(jsonResult.code, '{\n  "b": 1,\n  "a": 2\n}\n');
  assert.deepEqual(callState.file, [{ parserName: 'json', fileName: 'data.json' }]);

  callState.file.length = 0;
  const sortedPackageJson = await binding.format(
    'package.json',
    '{"version":"1.0.0","name":"demo"}',
    {},
    ...callbacks,
  );
  assert.deepEqual(sortedPackageJson.errors, []);
  assert.equal(sortedPackageJson.code, '{\n  "name": "demo",\n  "version": "1.0.0"\n}\n');
  assert.deepEqual(callState.file, [{ parserName: 'json-stringify', fileName: 'package.json' }]);

  const unsortedPackageJson = await binding.format(
    'package.json',
    '{"version":"1.0.0","name":"demo"}',
    { experimentalSortPackageJson: false },
    ...callbacks,
  );
  assert.deepEqual(unsortedPackageJson.errors, []);
  assert.equal(unsortedPackageJson.code, '{\n  "version": "1.0.0",\n  "name": "demo"\n}\n');

  // TOML is handled natively without the external formatter callback.
  callState.file.length = 0;
  const tomlResult = await binding.format('Cargo.toml', '[package]\nname="demo"\nversion="1.0.0"\n', {}, ...callbacks);
  assert.deepEqual(tomlResult.errors, []);
  assert.equal(tomlResult.code, '[package]\nname = "demo"\nversion = "1.0.0"\n');
  assert.deepEqual(callState.file, []);

  // Tailwind class sorting callback path.
  callState.tailwind.length = 0;
  const tailwindResult = await binding.format(
    'App.tsx',
    'const App = () => <div className="z-10 flex" />;',
    { experimentalTailwindcss: {} },
    ...callbacks,
  );
  assert.deepEqual(tailwindResult.errors, []);
  assert.equal(callState.tailwind.length, 1);
  assert.deepEqual(callState.tailwind[0], ['z-10 flex']);
  assert.match(tailwindResult.code, /className="flex z-10"/);

  // Syntax errors and invalid options are reported instead of crashing.
  const syntaxResult = await binding.format('broken.ts', 'const = ;', {}, ...callbacks);
  assert.equal(syntaxResult.code, 'const = ;');
  assert.equal(syntaxResult.errors.length, 1);
  assert.equal(syntaxResult.errors[0].severity, 'Error');
  assert.ok(syntaxResult.errors[0].message.length > 0);
  assert.ok(Array.isArray(syntaxResult.errors[0].labels));

  const invalidOptionResult = await binding.format('sample.ts', 'const x=1', { semi: 'invalid' }, ...callbacks);
  assert.equal(invalidOptionResult.code, 'const x=1');
  assert.equal(invalidOptionResult.errors.length, 1);
  assert.match(invalidOptionResult.errors[0].message, /configuration|semi/i);

  // runCli argument parsing paths.
  const versionRun = runCliChild(run, packageDir, ['--version'], { cwd: projectDir });
  assert.deepEqual(versionRun.result, ['cli', 0]);
  assert.ok(versionRun.stdout.includes(version), `unexpected version output: ${versionRun.stdout}`);
  const helpRun = runCliChild(run, packageDir, ['--help'], { cwd: projectDir });
  assert.deepEqual(helpRun.result, ['cli', 0]);
  assert.match(helpRun.stdout, /Mode Options:/);
  assert.match(helpRun.stdout, /--stdin-filepath/);
  const initRun = runCliChild(run, packageDir, ['--init'], { cwd: projectDir });
  assert.deepEqual(initRun.result, ['init', null]);
  const migrateRun = runCliChild(run, packageDir, ['--migrate', 'prettier'], { cwd: projectDir });
  assert.deepEqual(migrateRun.result, ['migrate:prettier', null]);
  const invalidRun = runCliChild(run, packageDir, ['--definitely-invalid'], { cwd: projectDir });
  assert.deepEqual(invalidRun.result, ['cli', 1]);

  // Stdin mode through a real child process.
  const stdinRun = runCliChild(run, packageDir, ['--stdin-filepath', 'stdin-sample.ts'], {
    cwd: projectDir,
    input: 'const stdinValue={answer:42}',
  });
  assert.deepEqual(stdinRun.result, ['stdin', 0]);
  assert.equal(stdinRun.stdout, 'const stdinValue = { answer: 42 };\n');

  // CLI write, check, and list-different modes against real project files.
  const workDir = mkdtempSync(join(tmpdir(), 'oxfmt-win32-arm64-port-'));
  try {
    const samplePath = join(workDir, 'sample.ts');
    const checkPath = join(workDir, 'check.ts');
    const configPath = join(workDir, 'config.ts');
    const brokenPath = join(workDir, 'broken.ts');
    writeFileSync(samplePath, 'const value={a:1,b:2};\n');
    writeFileSync(checkPath, 'const checked=1;\n');
    writeFileSync(brokenPath, 'const = ;\n');

    const writeRun = runCliChild(run, packageDir, ['sample.ts'], { cwd: workDir });
    assert.deepEqual(writeRun.result, ['cli', 0]);
    assert.equal(readFileSync(samplePath, 'utf8'), 'const value = { a: 1, b: 2 };\n');

    const checkFailRun = runCliChild(run, packageDir, ['--check', 'check.ts'], { cwd: workDir });
    assert.deepEqual(checkFailRun.result, ['cli', 1]);
    assert.match(checkFailRun.stdout, /Format issues found/);
    assert.equal(readFileSync(checkPath, 'utf8'), 'const checked=1;\n');

    const listRun = runCliChild(run, packageDir, ['--list-different', 'check.ts'], { cwd: workDir });
    assert.deepEqual(listRun.result, ['cli', 1]);
    assert.match(listRun.stdout, /check\.ts/);

    const checkPassRun = runCliChild(run, packageDir, ['--check', 'sample.ts'], { cwd: workDir });
    assert.deepEqual(checkPassRun.result, ['cli', 0]);
    assert.match(checkPassRun.stdout, /All matched files use the correct format/);

    const errorRun = runCliChild(run, packageDir, ['broken.ts'], { cwd: workDir });
    assert.deepEqual(errorRun.result, ['cli', 2]);
    assert.equal(readFileSync(brokenPath, 'utf8'), 'const = ;\n');

    writeFileSync(join(workDir, '.oxfmtrc.json'), `${JSON.stringify({ semi: false, singleQuote: true })}\n`);
    writeFileSync(configPath, "const configured={'key':'value'};\n");
    const configRun = runCliChild(run, packageDir, ['config.ts'], { cwd: workDir });
    assert.deepEqual(configRun.result, ['cli', 0]);
    assert.equal(readFileSync(configPath, 'utf8'), "const configured = { key: 'value' }\n");

    writeFileSync(join(workDir, 'data.json'), '{"b":1,"a":2}\n');
    const jsonRun = runCliChild(run, packageDir, ['data.json'], { cwd: workDir });
    assert.deepEqual(jsonRun.result, ['cli', 0]);
    assert.equal(readFileSync(join(workDir, 'data.json'), 'utf8'), '{\n  "b": 1,\n  "a": 2\n}\n');
    assert.ok(jsonRun.calls.file.some(([parserName, fileName]) => parserName === 'json' && fileName === 'data.json'));
  } finally {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      native: true,
      exports: ['Severity', 'format', 'runCli'],
      typescript: true,
      tsx: true,
      options: true,
      embedded: true,
      json: true,
      packageJsonSort: true,
      toml: true,
      tailwind: true,
      errors: true,
      cliArgs: true,
      stdin: true,
      cliWrite: true,
      cliCheck: true,
      cliListDifferent: true,
      config: true,
    },
    assets: [],
  };
}
