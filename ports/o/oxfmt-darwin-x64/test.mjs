// @test-platforms: openharmony
// @test-platform-reason: Upstream publishes only a macOS x64 N-API addon and marks the package darwin/x64; this port replaces it with a source-built OpenHarmony arm64 binding, so functional verification targets OpenHarmony.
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

const upstream = '@oxfmt/darwin-x64';
const portPackage = '@ohos-npm-ports/oxfmt-darwin-x64';
const nativeBinary = 'oxfmt.openharmony-arm64.node';
const legacyBinary = 'oxfmt.darwin-x64.node';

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

function callbacks({ formatFile = (options, parserName, fileName, code) => code } = {}) {
  const calls = { init: 0, embedded: [], files: [] };
  const list = [
    async (numThreads) => {
      calls.init = numThreads;
      return [];
    },
    async (options, parserName, code) => {
      calls.embedded.push({ parserName, code });
      return code;
    },
    async (options, parserName, fileName, code) => {
      calls.files.push({ parserName, fileName, code });
      return formatFile(options, parserName, fileName, code);
    },
    async (filepath, options, classes) => classes,
  ];
  return { list, calls };
}

function runCli(run, projectDir, packageDir, args) {
  const script = [
    'const addon = require(process.env.OXFMT_PACKAGE_DIR);',
    'const callbacks = [async () => [], async (o, p, c) => c, async (o, p, f, c) => c, async (f, o, c) => c];',
    'addon.runCli(JSON.parse(process.env.OXFMT_ARGS), ...callbacks).then(([mode, code]) => {',
    "  console.log('__RESULT__' + JSON.stringify({ mode, code }));",
    '}).catch((error) => { console.error(error); process.exit(1); });',
  ].join('\n');
  const result = run(process.execPath, ['-e', script], {
    cwd: projectDir,
    capture: true,
    timeout: 30000,
    env: { OXFMT_PACKAGE_DIR: packageDir, OXFMT_ARGS: JSON.stringify(args) },
  });
  const line = result.stdout.split(/\r?\n/).find((entry) => entry.startsWith('__RESULT__'));
  assert.ok(line, `missing CLI result: ${result.stdout}${result.stderr}`);
  return JSON.parse(line.slice('__RESULT__'.length));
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
    assert.equal(pkg.type, 'commonjs');
    assert.ok(Array.isArray(pkg.files), 'published files must be an array');
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.ok(pkg.files.includes('LICENSE'), 'published files must include LICENSE');
    assert.ok(!pkg.files.includes(legacyBinary), 'macOS x64 binary must not be published');
    assert.equal(existsSync(join(packageDir, legacyBinary)), false, 'macOS x64 binary must not be installed');
    assertAarch64Elf(binaryPath);
  }

  const addon = requirePackage(upstream);
  assert.equal(typeof addon.format, 'function');
  assert.equal(typeof addon.runCli, 'function');

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file === binaryPath || file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
  }

  const format = async (fileName, sourceText, options = {}, callbackOptions) => {
    const prepared = callbacks(callbackOptions);
    const result = await addon.format(fileName, sourceText, options, ...prepared.list);
    return { ...result, calls: prepared.calls };
  };

  let result = await format('a.ts', 'const x:number=42');
  assert.equal(result.code, 'const x: number = 42;\n');
  assert.deepEqual(result.errors, []);
  assert.equal(result.calls.init, 1);
  assert.deepEqual(result.calls.files, []);

  result = await format(
    'a.json',
    '{"key":           "value"}',
    {},
    {
      formatFile: (options, parserName, fileName, code) =>
        `${JSON.stringify(JSON.parse(code))}\n`,
    },
  );
  assert.equal(result.code, '{"key":"value"}\n');
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.calls.files, [
    { parserName: 'json', fileName: 'a.json', code: '{"key":           "value"}' },
  ]);

  result = await format('Component.vue', '<template><div>Vue</div></template>', {}, {
    formatFile: (options, parserName, fileName, code) =>
      `${parserName}:${fileName}:${code}`,
  });
  assert.equal(result.code, 'vue:Component.vue:<template><div>Vue</div></template>');
  assert.deepEqual(result.errors, []);
  assert.equal(result.calls.files.length, 1);

  result = await format('a.ts', "const x={'y':1}", {
    quoteProps: 'as-needed',
    printWidth: 120,
    semi: false,
    experimentalSortPackageJson: false,
    experimentalSortImports: { partitionByComment: false },
  });
  assert.equal(result.code, 'const x = { y: 1 }\n');
  assert.deepEqual(result.errors, []);

  result = await format('a.ts', "const x={'y':1}", { semi: 'invalid' });
  assert.equal(result.errors.length, 1);
  assert.equal(result.code, "const x={'y':1}");

  const formatPackageJson = (options, parserName, fileName, code) =>
    `${JSON.stringify(JSON.parse(code), null, 2)}\n`;
  const pkgJSON = JSON.stringify({ version: '1.0.0', name: 'my-package' });
  result = await format('package.json', pkgJSON, {}, { formatFile: formatPackageJson });
  assert.equal(result.code, '{\n  "name": "my-package",\n  "version": "1.0.0"\n}\n');
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.calls.files, [
    {
      parserName: 'json-stringify',
      fileName: 'package.json',
      code: '{"name":"my-package","version":"1.0.0"}',
    },
  ]);
  result = await format(
    'package.json',
    pkgJSON,
    { experimentalSortPackageJson: false },
    { formatFile: formatPackageJson },
  );
  assert.equal(result.code, '{\n  "version": "1.0.0",\n  "name": "my-package"\n}\n');
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.calls.files, [
    {
      parserName: 'json-stringify',
      fileName: 'package.json',
      code: pkgJSON,
    },
  ]);

  const unsortedImports = [
    'import { foo } from "./foo";',
    'import { util } from "~/utils/util";',
    'import { store } from "~/stores/store";',
    '',
  ].join('\n');
  result = await format('a.ts', unsortedImports, {
    experimentalSortImports: {
      customGroups: [
        { elementNamePattern: ['~/stores/'], groupName: 'stores' },
        { elementNamePattern: ['~/utils/'], groupName: 'utils' },
      ],
      groups: ['stores', 'utils', 'sibling'],
    },
  });
  assert.equal(
    result.code,
    [
      'import { store } from "~/stores/store";',
      '',
      'import { util } from "~/utils/util";',
      '',
      'import { foo } from "./foo";',
      '',
    ].join('\n'),
  );
  assert.deepEqual(result.errors, []);

  result = await format('broken.ts', 'const = ;');
  assert.ok(result.errors.length > 0, 'invalid syntax must report parse errors');
  assert.equal(result.code, 'const = ;');

  const directory = mkdtempSync(join(tmpdir(), 'oxfmt-port-'));
  try {
    const file = join(directory, 'sample.ts');
    writeFileSync(file, 'const answer:number=42');
    let cli = runCli(run, projectDir, packageDir, [file]);
    assert.equal(cli.mode, 'cli');
    assert.equal(cli.code, 0);
    assert.equal(readFileSync(file, 'utf8'), 'const answer: number = 42;\n');

    cli = runCli(run, projectDir, packageDir, ['--check', file]);
    assert.equal(cli.mode, 'cli');
    assert.equal(cli.code, 0);

    writeFileSync(file, 'const answer:number=42');
    cli = runCli(run, projectDir, packageDir, ['--check', file]);
    assert.equal(cli.mode, 'cli');
    assert.equal(cli.code, 1);

    const config = join(directory, '.oxfmtrc.json');
    writeFileSync(config, JSON.stringify({ semi: false }));
    writeFileSync(file, 'const answer:number=42;');
    cli = runCli(run, projectDir, packageDir, ['--config', config, file]);
    assert.equal(cli.mode, 'cli');
    assert.equal(cli.code, 0);
    assert.equal(readFileSync(file, 'utf8'), 'const answer: number = 42\n');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      binding: nativeBinary,
      format: true,
      options: true,
      sortPackageJson: true,
      sortImports: true,
      parseErrors: true,
      cli: true,
    },
    assets: [],
  };
}
