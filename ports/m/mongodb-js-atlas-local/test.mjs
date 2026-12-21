import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

const upstream = '@mongodb-js/atlas-local';
const portPackage = '@ohos-npm-ports/mongodb-js-atlas-local';
const nativeBinary = 'atlas-local.openharmony-arm64.node';
const optionalPackages = [
  '@mongodb-js/atlas-local-darwin-arm64',
  '@mongodb-js/atlas-local-darwin-x64',
  '@mongodb-js/atlas-local-linux-arm64-gnu',
  '@mongodb-js/atlas-local-linux-x64-gnu',
  '@mongodb-js/atlas-local-win32-x64-msvc',
];

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  importPackage,
}) {
  const packageRoot = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  const portVersion = `${version}-${revision}`;
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? portVersion : version);
  assert.equal(pkg.main, 'index.js');

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files), 'package files must be an array');
    for (const file of ['index.js', 'index.d.ts', nativeBinary]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    assert.equal(Object.keys(pkg.scripts ?? {}).length, 0, 'build-only scripts must be removed');
    assert.equal('packageManager' in pkg, false, 'packageManager pin must be removed');
    const optional = pkg.optionalDependencies ?? {};
    assert.deepEqual(Object.keys(optional).sort(), optionalPackages);
    for (const [name, range] of Object.entries(optional)) {
      assert.equal(range, version, `optionalDependencies["${name}"] must remain ${version}`);
    }

    const nativePath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(nativePath), `missing OpenHarmony binding: ${nativePath}`);
    const stat = lstatSync(nativePath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const contents = readFileSync(nativePath);
    const header = contents.subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
    assert.ok(contents.includes(Buffer.from('.note.ohos.ident')), 'binding must be linked for OpenHarmony');

    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(loader.includes(`require('./${nativeBinary}')`), 'loader must probe the packaged OpenHarmony binding');
  }

  const binding = requirePackage(upstream);
  assert.equal(typeof binding.Client, 'function');
  assert.equal(typeof binding.Client.connect, 'function');
  const expectedExports = ['BindingType', 'Client', 'CreationSourceType', 'MongodbType', 'State', '__napiBindingTarget'];
  assert.deepEqual(Object.keys(binding).sort(), expectedExports);
  assert.equal(binding.__napiBindingTarget, 'native');
  assert.deepEqual(binding.State, {
    Created: 'Created',
    Dead: 'Dead',
    Exited: 'Exited',
    Paused: 'Paused',
    Removing: 'Removing',
    Restarting: 'Restarting',
    Running: 'Running',
  });
  assert.deepEqual(binding.BindingType, {
    Loopback: 'Loopback',
    AnyInterface: 'AnyInterface',
    Specific: 'Specific',
  });
  assert.deepEqual(binding.MongodbType, {
    Community: 'Community',
    Enterprise: 'Enterprise',
  });
  assert.deepEqual(binding.CreationSourceType, {
    AtlasCLI: 'AtlasCLI',
    AtlasLocal: 'AtlasLocal',
    Container: 'Container',
    MCPServer: 'MCPServer',
    Other: 'Other',
  });

  const clientMethods = Object.getOwnPropertyNames(binding.Client.prototype).sort();
  assert.deepEqual(clientMethods, [
    'constructor',
    'createDeployment',
    'deleteDeployment',
    'getConnectionString',
    'getDeployment',
    'getDeploymentId',
    'listDeployments',
  ]);
  for (const method of clientMethods) {
    assert.equal(typeof binding.Client.prototype[method], 'function', `${method} must be a function`);
  }

  const require = createRequire(import.meta.url);
  const loadedAddons = Object.keys(require.cache).filter((file) => file.endsWith('.node'));
  assert.ok(loadedAddons.length > 0, 'the native addon was not loaded through the installed package');
  // The packaged OpenHarmony binding is only selected on OpenHarmony; desktop
  // overrides load the preserved optional platform binding for that platform.
  if (mode === 'overrides' && process.platform === 'openharmony') {
    const expected = realpathSync(join(packageRoot, nativeBinary));
    assert.ok(
      loadedAddons.some((file) => {
        try {
          return realpathSync(file) === expected;
        } catch {
          return false;
        }
      }),
      `loader did not select ${nativeBinary}: ${loadedAddons.join(', ')}`,
    );
  }

  const esm = await importPackage(upstream);
  assert.equal(esm.Client, binding.Client, 'ESM default/named interop must expose the native Client');

  const previousDockerHost = process.env.DOCKER_HOST;
  let validationCases = 0;
  process.env.DOCKER_HOST = 'tcp://127.0.0.1:1';
  try {
    const client = binding.Client.connect();
    assert.ok(client instanceof binding.Client);

    const validationErrors = [
      [
        { embeddingProviderEndpoint: 'https://api.voyageai.com/v1/embeddings' },
        'voyageApiKey is required when embeddingProviderEndpoint is set',
      ],
      [
        { voyageApiKey: '   ', embeddingProviderEndpoint: 'https://api.voyageai.com/v1/embeddings' },
        'voyageApiKey is required when embeddingProviderEndpoint is set',
      ],
      [
        { voyageApiKey: 'test-voyage-api-key', embeddingProviderEndpoint: 'http://api.voyageai.com/v1/embeddings' },
        'embedding_provider_endpoint must be an absolute HTTPS URL',
      ],
      [
        { voyageApiKey: 'test-voyage-api-key', embeddingProviderEndpoint: 'not a url' },
        'embedding_provider_endpoint must be an absolute HTTPS URL',
      ],
    ];
    for (const [options, message] of validationErrors) {
      await assert.rejects(client.createDeployment(options), { message });
      validationCases += 1;
    }
    await assert.rejects(client.createDeployment({ imageTag: 'not-a-tag' }), { message: /^Invalid image tag:/ });
    validationCases += 1;
    await assert.rejects(
      client.createDeployment({ imageTag: '8.2.4-20260217T08405' }),
      { message: /^Invalid timestamp:/ },
    );
    validationCases += 1;
    await assert.rejects(client.createDeployment({ image: 'mongodb/mongodb-atlas-local:latest' }), (error) => {
      assert.equal(error.message, 'create deployment');
      assert.match(error.cause?.message ?? '', /Image must not include a tag/);
      return true;
    });
    validationCases += 1;
  } finally {
    if (previousDockerHost === undefined) delete process.env.DOCKER_HOST;
    else process.env.DOCKER_HOST = previousDockerHost;
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeTarget: binding.__napiBindingTarget,
      exports: expectedExports,
      clientMethods,
      esmInterop: true,
      validationCases,
    },
    assets: [],
  };
}
