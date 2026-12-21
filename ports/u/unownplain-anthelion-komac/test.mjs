import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';

const upstream = "@unownplain/anthelion-komac";
const portPackage = "@ohos-npm-ports/unownplain-anthelion-komac";
const nativeBinary = 'anthelion-komac.openharmony-arm64.node';

function expectYamlError(api, input, schema, code) {
  assert.throws(
    () => (schema === undefined ? api.parseYaml(input) : api.parseYaml(input, schema)),
    (error) => {
      assert.equal(error.name, 'YAMLParseError');
      assert.equal(error.code, code);
      assert.match(error.message, /\S/);
      assert.ok(Array.isArray(error.pos) && error.pos.length === 2);
      assert.ok(Array.isArray(error.linePos) && error.linePos.length === 2);
      assert.equal(typeof error.linePos[0].line, 'number');
      assert.equal(typeof error.linePos[0].col, 'number');
      assert.equal(typeof error.location?.start?.offset, 'number');
      assert.equal(typeof error.location?.end?.column, 'number');
      return true;
    },
  );
}

export default async function test({ projectDir, requirePackage, importPackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.type, 'module');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('index.js') && pkg.files.includes('index.d.ts'));

  const packageDir = dirname(manifestPath);
  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.equal(pkg.scripts, undefined, 'development scripts must not remain in the published package');
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      if (name.startsWith(`${upstream}-`)) assert.equal(range, version, `optionalDependencies["${name}"] drifted`);
    }
    const binaryPath = join(packageDir, nativeBinary);
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0);
    assert.equal(stat.mode & 0o111, 0);
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
    assert.equal(header[4], 2);
    assert.equal(header[5], 1);
    assert.equal(header.readUInt16LE(18), 183);
  }

  const api = await importPackage(upstream);
  const required = requirePackage(upstream);
  for (const name of [
    'Architecture',
    'AuthenticationType',
    'ElevationRequirement',
    'InstallMode',
    'InstalledFileType',
    'InstallerType',
    'Komac',
    'NestedInstallerType',
    'OSArchitecture',
    'Platform',
    'RepairBehavior',
    'ReturnResponse',
    'Scope',
    'UnsupportedArgument',
    'UpgradeBehavior',
    'parseYaml',
    'releaseNotesToPlainText',
  ]) {
    assert.ok(api[name] !== undefined, `missing public export ${name}`);
    assert.equal(required[name], api[name], `CommonJS and ESM export differ for ${name}`);
  }
  assert.equal(api.__napiBindingTarget, 'native');
  assert.equal(required.__napiBindingTarget, 'native');
  assert.equal(api.Architecture.Arm64, 'arm64');
  assert.equal(api.AuthenticationType.MicrosoftEntraId, 'microsoftEntraId');
  assert.equal(api.ElevationRequirement.ElevationRequired, 'elevationRequired');
  assert.equal(api.InstalledFileType.Launch, 'launch');
  assert.equal(api.InstallerType.Msi, 'msi');
  assert.equal(api.InstallMode.SilentWithProgress, 'silentWithProgress');
  assert.equal(api.NestedInstallerType.Portable, 'portable');
  assert.equal(api.OSArchitecture.Arm64, 'arm64');
  assert.equal(api.Platform.Desktop, 'Windows.Desktop');
  assert.equal(api.RepairBehavior.Uninstaller, 'uninstaller');
  assert.equal(api.ReturnResponse.Custom, 'custom');
  assert.equal(api.Scope.Machine, 'machine');
  assert.equal(api.UnsupportedArgument.Location, 'location');
  assert.equal(api.UpgradeBehavior.Install, 'install');

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  assert.deepEqual(
    api.parseYaml('enabled: true\ncount: 3\nname: komac\nitems:\n  - one\n  - 2\nnullable: null\n'),
    { enabled: true, count: 3, name: 'komac', items: ['one', 2], nullable: null },
  );
  assert.deepEqual(
    api.parseYaml('null: null\ntilde: ~\nbool: true\nfloat: 1.0\nleading: 001\nempty:\nitems: [1, true]\n', 'failsafe'),
    { null: 'null', tilde: '~', bool: 'true', float: '1.0', leading: '001', empty: '', items: ['1', 'true'] },
  );
  assert.equal(api.parseYaml('', 'failsafe'), null);
  assert.equal(api.parseYaml('---', 'failsafe'), '');
  assert.deepEqual(
    api.parseYaml('base: &base\n  version: 1.0\ncopy: *base\n', 'failsafe'),
    { base: { version: '1.0' }, copy: { version: '1.0' } },
  );
  expectYamlError(api, 'key: first\nkey: second\n', undefined, 'DUPLICATE_KEY');
  expectYamlError(api, 'key: first\nkey: second\n', 'failsafe', 'DUPLICATE_KEY');
  expectYamlError(api, '---\na: 1\n---\nb: 2\n', undefined, 'MULTIPLE_DOCS');
  expectYamlError(api, '---\na: 1\n---\nb: 2\n', 'failsafe', 'MULTIPLE_DOCS');
  expectYamlError(api, 'copy: *missing\n', 'failsafe', 'BAD_ALIAS');
  assert.throws(() => api.parseYaml('a: 1', 'yaml'), { code: 'InvalidArg', message: /Invalid YAML schema/ });

  const markdown = await api.releaseNotesToPlainText('# Changes\n\n- Fast\n- Reliable\n', 'markdown');
  assert.equal(markdown, 'Changes\n- Fast\n- Reliable');
  const html = await api.releaseNotesToPlainText('<h2>Changes</h2><ul><li>Fast</li><li>Reliable</li></ul>', 'html');
  assert.equal(html, 'Changes\n- Fast\n- Reliable');
  assert.equal(await api.releaseNotesToPlainText('<p> </p>', 'html'), null);
  await assert.rejects(
    () => api.releaseNotesToPlainText('notes', 'rst'),
    { code: 'InvalidArg', message: /Invalid release-note format/ },
  );

  const client = new api.Komac({ downloadConcurrency: 1 });
  for (const name of ['analyzeInstaller', 'analyzeInstallers', 'findPullRequest', 'getGithubReleaseNotes', 'updatePackage']) {
    assert.equal(typeof client[name], 'function', `missing Komac method ${name}`);
  }
  assert.throws(() => new api.Komac({ downloadConcurrency: 0 }), {
    code: 'InvalidArg',
    message: /downloadConcurrency must be greater than zero/,
  });
  assert.throws(() => new api.Komac({ repository: 'not-a-repo' }), {
    code: 'InvalidArg',
    message: /owner\/name/,
  });
  assert.throws(() => new api.Komac({ githubToken: '   ' }), {
    code: 'InvalidArg',
    message: /githubToken must not be empty/,
  });
  new api.Komac({ githubToken: 'test-token', repository: 'owner/repo', forkRepository: 'fork/repo', githubRef: 'main' });

  await assert.rejects(
    () => new api.Komac().getGithubReleaseNotes({ owner: 'owner', repository: 'repo', tag: 'v1' }),
    { code: 'GenericFailure', message: /requires githubToken/ },
  );
  await assert.rejects(
    () => new api.Komac().findPullRequest({ packageIdentifier: 'Microsoft.VisualStudioCode', version: '1.0.0' }),
    { code: 'GenericFailure', message: /requires githubToken/ },
  );
  await assert.rejects(
    () => new api.Komac().findPullRequest({ packageIdentifier: 'invalid!!', version: '1.0.0' }),
    { code: 'InvalidArg', message: /Invalid package identifier/ },
  );
  await assert.rejects(
    () => new api.Komac().analyzeInstaller('   '),
    { code: 'InvalidArg', message: /Installer URLs must not be empty/ },
  );
  await assert.rejects(
    () => new api.Komac().analyzeInstallers([]),
    { code: 'InvalidArg', message: /At least one installer is required/ },
  );
  await assert.rejects(
    () => new api.Komac().updatePackage({
      packageIdentifier: 'Microsoft.VisualStudioCode',
      version: '1.0.0',
      installers: ['https://example.invalid/installer.exe'],
      mode: 'generate',
    }),
    { code: 'GenericFailure', message: /requires githubToken/ },
  );

  const requests = [];
  const server = createServer((request, response) => {
    requests.push({ method: request.method, url: request.url });
    response.statusCode = 404;
    response.setHeader('content-type', 'text/plain');
    response.end('missing');
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  try {
    const { port } = server.address();
    await assert.rejects(
      () => new api.Komac({ downloadConcurrency: 1 }).analyzeInstaller(`http://127.0.0.1:${port}/missing.exe`),
      (error) => {
        assert.equal(error.code, 'GenericFailure');
        assert.match(error.message, /Failed to download installer/);
        assert.match(error.message, /404 Not Found/);
        return true;
      },
    );
    assert.ok(requests.length >= 1, 'analyzeInstaller did not request the local server');
    assert.deepEqual(requests[0], { method: 'GET', url: '/missing.exe' });
  } finally {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeBinding: true,
      exports: 17,
      yaml: { core: true, failsafe: true, aliases: true, errors: 5 },
      releaseNotes: { markdown, html, blank: null },
      komac: { client: true, guarded: 5, localDownload: 404 },
    },
    assets: [],
  };
}
