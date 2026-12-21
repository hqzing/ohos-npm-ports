// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream version 0.1.4 declares optional native packages only for Linux and macOS; it has no Windows binding.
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

const upstream = 'oxlint-fix-unused-vars';
const portPackage = '@ohos-npm-ports/oxlint-fix-unused-vars';
const nativeBinary = 'oxlint-fix-unused-vars.openharmony-arm64.node';

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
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
    readFileSync(file).includes(Buffer.from('napi_register_module_v1')),
    'binding does not register an N-API module',
  );
}

export default async function test({ projectDir, requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'index.js');
    assert.equal(pkg.types, 'index.d.ts');
    assert.ok(Array.isArray(pkg.files), 'published files must be declared');
    for (const file of ['index.js', 'index.d.ts', nativeBinary]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    const optional = Object.entries(pkg.optionalDependencies ?? {});
    assert.equal(optional.length, 4, 'upstream desktop optionalDependencies must be preserved');
    for (const [name, range] of optional) {
      assert.ok(name.startsWith(`${upstream}-`), `unexpected optionalDependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must keep the upstream version`);
    }
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assertAarch64Elf(binaryPath);
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(loader.includes(`require('./${nativeBinary}')`), 'loader must probe the packaged binding');
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api.removeUnusedVars, 'function', 'missing removeUnusedVars export');

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loadedBindings = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(
      loadedBindings.some((file) => {
        try {
          return realpathSync(file) === realpathSync(binaryPath);
        } catch {
          return false;
        }
      }),
      `OpenHarmony loader did not select the packaged binding: ${loadedBindings.join(', ')}`,
    );
  }

  const workRoot = mkdtempSync(join(tmpdir(), 'oxlint-fix-unused-vars-port-'));
  try {
    const fixture = (source, extension = 'ts') => {
      const root = mkdtempSync(join(workRoot, 'case-'));
      const path = join(root, `source.${extension}`);
      writeFileSync(path, source);
      return { root, path };
    };
    const dryRun = (source, options = {}, extension = 'ts') => {
      const { root, path } = fixture(source, extension);
      const result = api.removeUnusedVars({ root, path: [path], threads: 1, ...options });
      assert.deepEqual(result.errors, []);
      return result.results[0];
    };

    const basic = dryRun(
      'const used = 1\nconst unused = 2\nfunction called() { return used }\ncalled()\n',
    );
    assert.equal(basic.updated, 'const used = 1\nfunction called() { return used }\ncalled()\n');
    assert.equal(basic.removals, undefined);

    const multi = dryRun(
      "const used = 1, unused = 2\nfunction f(value, extra) { return value }\ntry {} catch (error) { console.log(used) }\nf(used)\n",
    );
    assert.equal(
      multi.updated,
      "const used = 1\nfunction f(value) { return value }\ntry {} catch { console.log(used) }\nf(used)\n",
    );

    const imports = dryRun("import unused from './dependency.js'\nconsole.log('ready')\n");
    assert.equal(imports, undefined, 'imports must be left alone');

    const declarations = dryRun(`type UnusedType = string
interface UnusedInterface { unusedField: string }
enum UnusedEnum { UnusedValue = 'unused' }
class UnusedClass {}
console.log('test')
`);
    assert.equal(declarations.updated, "console.log('test')\n");

    const withRemovals = dryRun('const unused = 1\n', { includeRemovals: true });
    assert.equal(withRemovals.removals.length, 1);
    assert.equal(withRemovals.removals[0].name, 'unused');

    const ignoredRoot = fixture('const unused = 1\n').root;
    const ignored = api.removeUnusedVars({
      root: ignoredRoot,
      path: ['**/*.{js,ts}'],
      ignorePatterns: ['**/*.ts'],
    });
    assert.equal(ignored.results.length, 0);
    assert.match(ignored.errors[0].message, /root.*path.*ignorePatterns/);

    const underscore = dryRun("const _unused = 1\nconsole.log('x')\n", {
      noUnusedVarsConfig: {},
    });
    assert.equal(underscore.updated, "console.log('x')\n");

    const configured = dryRun("const ignored = 1\nconst removed = 2\nconsole.log('x')\n", {
      noUnusedVarsConfig: { varsIgnorePattern: '^ignored$' },
    });
    assert.equal(configured.updated, "const ignored = 1\nconsole.log('x')\n");

    const declarationFile = fixture('declare const value: string\n', 'd.mts');
    const skipped = api.removeUnusedVars({
      root: declarationFile.root,
      path: [declarationFile.path],
    });
    assert.deepEqual(skipped, { results: [], errors: [] });

    const writeFixture = fixture("const unused = 1\nconsole.log('kept')\n");
    const written = api.removeUnusedVars({
      root: writeFixture.root,
      path: [writeFixture.path],
      write: true,
      threads: 1,
    });
    assert.deepEqual(written.errors, []);
    assert.equal(written.results.length, 1);
    assert.equal(written.results[0].updated, undefined);
    assert.equal(readFileSync(writeFixture.path, 'utf8'), "console.log('kept')\n");

    const passesFixture = fixture("type A = string\ntype B = A\nconsole.log('ready')\n");
    const passes = api.removeUnusedVars({
      root: passesFixture.root,
      path: [passesFixture.path],
      write: { enabled: true, passes: 5 },
      includeRemovals: true,
      threads: 1,
    });
    assert.deepEqual(passes.errors, []);
    assert.deepEqual(passes.results.map((result) => result.pass), [1, 2]);
    assert.deepEqual(
      passes.results.map((result) => result.removals[0].name),
      ['B', 'A'],
    );
    assert.equal(readFileSync(passesFixture.path, 'utf8'), "console.log('ready')\n");

    assert.throws(
      () => api.removeUnusedVars({ root: 'relative', path: [], threads: 0 }),
      /root must be absolute|threads must be at least 1/,
    );

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        api: 'removeUnusedVars',
        nativeBinding: true,
        transformations: {
          basic: true,
          multiDeclarator: true,
          trailingParameter: true,
          catchBinding: true,
          importsPreserved: true,
          typeDeclarationsRemoved: true,
          includeRemovals: true,
          ignorePatternsError: true,
          objectConfig: true,
          configIgnorePattern: true,
          declarationFilesSkipped: true,
        },
        write: {
          atomic: true,
          passes: passes.results.length,
          finalSource: "console.log('ready')\n",
        },
        invalidOptionsRejected: true,
      },
      assets: [],
    };
  } finally {
    rmSync(workRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
