import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const upstream = '@microsoft/fast-build';
const portPackage = '@ohos-npm-ports/microsoft-fast-build';
const nativeAddon = 'native/openharmony-arm64/fast-build.node';
const nativeMetadata = 'native/openharmony-arm64/native-build.json';
const nativeManifest = 'native/openharmony-arm64/package.json';
const desktopTargets = [
  'darwin-arm64',
  'darwin-x64',
  'linux-arm64',
  'linux-x64',
  'win32-arm64',
  'win32-x64',
];

function assertAarch64Elf(binaryPath) {
  const header = readFileSync(binaryPath).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon is not ELF');
  assert.equal(header[4], 2, 'addon is not 64-bit ELF');
  assert.equal(header[5], 1, 'addon is not little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'addon is not AArch64 ELF');
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  importPackage,
  resolvePackage,
  run,
}) {
  const expectedName = mode === 'overrides' ? portPackage : upstream;
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, expectedName);
  assert.equal(pkg.version, expectedVersion);
  assert.deepEqual(pkg.bin, { fast: 'bin/fast.js' });
  const projectRequire = createRequire(join(projectDir, 'package.json'));

  if (mode === 'overrides') {
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    for (const file of [nativeAddon, nativeMetadata, nativeManifest]) {
      assert.ok(pkg.files.includes(file), `published manifest must include ${file}`);
    }
    assert.deepEqual(pkg.optionalDependencies, Object.fromEntries(
      desktopTargets.map((target) => [`@microsoft/fast-build-${target}`, version]),
    ));

    const nestedManifest = JSON.parse(readFileSync(join(packageRoot, nativeManifest), 'utf8'));
    assert.equal(nestedManifest.name, '@microsoft/fast-build-openharmony-arm64');
    assert.equal(nestedManifest.version, version);
    assert.equal(nestedManifest.main, 'fast-build.node');
    assert.deepEqual(nestedManifest.os, ['openharmony']);
    assert.deepEqual(nestedManifest.cpu, ['arm64']);
    assert.deepEqual(nestedManifest.fastBuild, { target: 'openharmony-arm64', nodeApi: 8 });
    const nestedMetadata = JSON.parse(readFileSync(join(packageRoot, nativeMetadata), 'utf8'));
    assert.equal(nestedMetadata.packageName, nestedManifest.name);
    assert.equal(nestedMetadata.version, version);
    assert.equal(nestedMetadata.target, 'openharmony-arm64');
    assert.equal(nestedMetadata.napi, 8);
    assert.match(nestedMetadata.sourceRevision, /^[a-f0-9]{40}$/);

    const binaryPath = join(packageRoot, nativeAddon);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony addon');
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony addon is empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
    assertAarch64Elf(binaryPath);
    assert.ok(readFileSync(binaryPath).includes(Buffer.from('napi_register_module_v1')));

    const loaderSource = readFileSync(join(packageRoot, 'native-host.mjs'), 'utf8');
    assert.match(loaderSource, /platform === "openharmony" && arch === "arm64"/);
    assert.ok(loaderSource.includes('require("./native/openharmony-arm64/fast-build.node")'));
    assert.ok(loaderSource.includes('require("./native/openharmony-arm64/native-build.json")'));
    assert.ok(loaderSource.includes('require("./native/openharmony-arm64/package.json")'));
    assert.ok(loaderSource.includes('const version = require("./native-build.json").version;'));

    if (process.platform === 'openharmony') {
      const addon = projectRequire(binaryPath);
      assert.equal(typeof addon.NativeProgram, 'function');
      assert.deepEqual(addon.nativeHostInfo(), {
        version,
        napiVersion: 8,
        artifactFormat: 'fast-server-native',
        artifactSchemas: [1, 2, 3],
      });
    }
  }

  const { loadNativeHost } = await importPackage(`${upstream}/native-host.mjs`);
  const { compileServerArtifact, writeServerArtifact } = requirePackage(`${upstream}/server.js`);
  const { deriveMetadata } = requirePackage(`${upstream}/cem.js`);
  assert.equal(typeof deriveMetadata, 'function');
  const Program = loadNativeHost();
  assert.equal(typeof Program, 'function');
  if (mode === 'overrides' && process.platform === 'openharmony') {
    const loaded = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => resolve(file));
    assert.ok(
      loaded.includes(resolve(join(packageRoot, nativeAddon))),
      `OpenHarmony loader did not select the bundled addon: ${loaded.join(', ')}`,
    );
  }

  const templates = {
    'my-card': {
      content: '<style>:host { color: red; }</style><h2 title="{{label}}">{{label}}</h2>',
      shadowrootAttributes: [{ name: 'shadowrootmode', value: 'open' }],
      hostAttributes: [{ name: 'title', value: '{{label}}' }],
    },
  };
  const entry = '<!doctype html><html><body><h1>{{title}}</h1><my-card></my-card><f-when value="{{show}}"><p>{{message}}</p></f-when></body></html>';
  const artifact = Buffer.from(compileServerArtifact(entry, templates));
  const parsedArtifact = JSON.parse(artifact.toString('utf8'));
  assert.equal(parsedArtifact.format, 'fast-server-native');
  assert.equal(parsedArtifact.version, 3);
  assert.equal(parsedArtifact.inputs.entry, entry);

  const state = {
    title: 'Hello <FAST> & "friends"',
    label: 'Card & "quoted"',
    show: true,
    message: 'Body <b>escaped</b>',
  };
  const input = Buffer.from(JSON.stringify(state));
  const program = new Program(artifact, { markersV2: false });
  const entryHtml = program.renderEntryJson(input).toString('utf8');
  const expectedEntry = '<!doctype html><html><body><h1>Hello &lt;FAST&gt; &amp; &quot;friends&quot;</h1><my-card title="Card &amp; &quot;quoted&quot;"><template shadowrootmode="open"><style>:host { color: red; }</style><h2 title="Card &amp; &quot;quoted&quot;" data-fe="1"><!--fe:b-->Card &amp; &quot;quoted&quot;<!--fe:/b--></h2></template></my-card><p>Body &lt;b&gt;escaped&lt;/b&gt;</p></body></html>';
  assert.equal(entryHtml, expectedEntry);
  const hostHtml = program.renderHostJson('my-card', input).toString('utf8');
  assert.equal(
    hostHtml,
    '<my-card title="Card &amp; &quot;quoted&quot;"><template shadowrootmode="open"><style>:host { color: red; }</style><h2 title="Card &amp; &quot;quoted&quot;" data-fe="1"><!--fe:b-->Card &amp; &quot;quoted&quot;<!--fe:/b--></h2></template></my-card>',
  );
  const shadowHtml = program.renderShadowJson('my-card', input).toString('utf8');
  assert.equal(
    shadowHtml,
    '<template shadowrootmode="open"><style>:host { color: red; }</style><h2 title="Card &amp; &quot;quoted&quot;" data-fe="1"><!--fe:b-->Card &amp; &quot;quoted&quot;<!--fe:/b--></h2></template>',
  );
  const nonceHtml = program.renderEntryJson(input, { style: { nonce: 'abc"123' } }).toString('utf8');
  assert.ok(nonceHtml.includes('<style nonce="abc&quot;123">:host { color: red; }</style>'));
  const markersV2Html = new Program(artifact, { markersV2: true }).renderEntryJson(input).toString('utf8');
  assert.notEqual(markersV2Html, entryHtml);
  assert.ok(markersV2Html.includes('data-fe-b'));

  let invalidStateCode;
  try {
    program.renderEntryJson(Buffer.from('{'));
  } catch (error) {
    invalidStateCode = error.code;
  }
  assert.equal(invalidStateCode, 'invalid-state');
  let renderLimitCode;
  try {
    new Program(artifact, { maxSteps: 1 }).renderEntryJson(input);
  } catch (error) {
    renderLimitCode = error.code;
  }
  assert.equal(renderLimitCode, 'render-limit');
  let invalidOptionsCode;
  try {
    program.renderEntryJson(input, { style: { nonce: 1 } });
  } catch (error) {
    invalidOptionsCode = error.code;
  }
  assert.equal(invalidOptionsCode, 'invalid-options');
  assert.equal(program.renderEntryJson(input).toString('utf8'), expectedEntry);

  const scratch = mkdtempSync(join(tmpdir(), 'fast-build-port-'));
  try {
    const artifactPath = join(scratch, 'server.artifact.json');
    const firstWrite = writeServerArtifact(artifactPath, { entry, templates }, { overwrite: true });
    const secondWrite = writeServerArtifact(artifactPath, { entry, templates }, { overwrite: true });
    assert.equal(firstWrite.reused, false);
    assert.equal(secondWrite.reused, true);
    const writtenArtifact = JSON.parse(readFileSync(artifactPath, 'utf8'));
    assert.equal(writtenArtifact.format, 'fast-server-native');
    assert.equal(writtenArtifact.version, 3);
    assert.equal(writtenArtifact.inputs.entry, entry);
    const fromDisk = new Program(Buffer.from(JSON.stringify(writtenArtifact)));
    assert.equal(fromDisk.renderEntryJson(input).toString('utf8'), expectedEntry);

    writeFileSync(join(scratch, 'entry.html'), '<html><body><h1>{{title}}</h1><my-card></my-card></body></html>');
    writeFileSync(join(scratch, 'state.json'), JSON.stringify({ title: 'Hello FAST', label: 'Card' }));
    writeFileSync(
      join(scratch, 'card.html'),
      '<f-template name="my-card"><template><p>{{label}}</p></template></f-template>',
    );
    writeFileSync(join(scratch, 'fast-build.config.json'), JSON.stringify({
      entry: 'entry.html',
      state: 'state.json',
      output: 'output.html',
      components: [{ tagName: 'my-card', template: 'card.html' }],
    }));
    const bin = resolvePackage(`${upstream}/bin/fast.js`);
    const buildResult = run(process.execPath, [bin, 'build'], { cwd: scratch, capture: true });
    assert.match(buildResult.stdout, /Built: .*output\.html/);
    const cliBuildHtml = readFileSync(join(scratch, 'output.html'), 'utf8');
    assert.equal(
      cliBuildHtml,
      '<html><body><h1>Hello FAST</h1><my-card><template shadowrootmode="open"><p><!--fe:b-->Card<!--fe:/b--></p></template></my-card></body></html>',
    );

    writeFileSync(
      join(scratch, 'convert.html'),
      '<f-template name="my-card"><template><p>{{label}}</p></template></f-template>',
    );
    const convertResult = run(process.execPath, [
      bin,
      'convert',
      '--syntax=webui-prerelease',
      '--templates=convert.html',
      '--output=converted.html',
    ], { cwd: scratch, capture: true });
    assert.match(convertResult.stdout, /Converted: converted\.html/);
    const cliConvertHtml = readFileSync(join(scratch, 'converted.html'), 'utf8');
    assert.equal(cliConvertHtml, '<template><p>{{label}}</p></template>');

    const serverConvert = run(process.execPath, [
      bin,
      'convert',
      '--syntax=server-native',
      '--templates=convert.html',
      '--output=converted.artifact.json',
    ], { cwd: scratch, capture: true });
    assert.match(serverConvert.stdout, /Converted server registry: converted\.artifact\.json/);
    const convertedArtifact = JSON.parse(readFileSync(join(scratch, 'converted.artifact.json'), 'utf8'));
    assert.equal(convertedArtifact.format, 'fast-server-native');
    assert.equal(convertedArtifact.version, 3);
    assert.ok(Object.keys(convertedArtifact.program.templates).length > 0);

    return {
      result: {
        artifact: `${parsedArtifact.format}:${parsedArtifact.version}`,
        renders: {
          entry: entryHtml,
          host: hostHtml,
          shadow: shadowHtml,
          nonce: nonceHtml.includes('nonce="abc&quot;123"'),
          markersV2: markersV2Html.includes('data-fe-b'),
        },
        errors: {
          invalidState: invalidStateCode,
          renderLimit: renderLimitCode,
          invalidOptions: invalidOptionsCode,
          recovered: true,
        },
        serverApi: {
          reused: secondWrite.reused,
          persisted: writtenArtifact.version,
        },
        cli: {
          build: cliBuildHtml,
          convert: cliConvertHtml,
          serverNative: convertedArtifact.version,
        },
      },
      assets: [],
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
