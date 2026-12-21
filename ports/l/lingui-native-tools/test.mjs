import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@lingui/native-tools';
const portPackage = '@ohos-npm-ports/lingui-native-tools';
const nativeBinary = 'lingui-native-tools.openharmony-arm64.node';

function assertAarch64Elf(binaryPath) {
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = readFileSync(binaryPath).subarray(0, 20);
  assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
}

export default async function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const packageRoot = dirname(dirname(resolvePackage(upstream)));
  const manifestPath = join(packageRoot, 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.ok(
      Array.isArray(pkg.files) && pkg.files.includes(nativeBinary),
      'published manifest must include the OpenHarmony binding',
    );
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assertAarch64Elf(binaryPath);
    const loader = readFileSync(join(packageRoot, 'binding.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must select OpenHarmony');
    assert.ok(loader.includes(`require('./${nativeBinary}')`), 'loader must probe the packaged binding');
  }

  const api = requirePackage(upstream);

  if (process.platform === 'openharmony') {
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'OpenHarmony package is missing its native binding');
    const loaded = process.report.getReport().sharedObjects.map((file) => {
      try {
        return realpathSync(file);
      } catch {
        return file;
      }
    });
    assert.ok(
      loaded.includes(realpathSync(binaryPath)),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  for (const name of [
    'transform',
    'extractMessages',
    'extractMessagesFromFiles',
    'createSwcExtractor',
    'mapMacroOptions',
  ]) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }

  const mapped = api.mapMacroOptions(
    {
      macro: {
        corePackage: ['@lingui/core/macro'],
        jsxPackage: ['@lingui/react/macro'],
        jsxPlaceholderAttribute: '_t',
        jsxPlaceholderDefaults: { name: '{name}' },
        idPrefixLeader: '.',
        jsxRuntime: 'vue',
      },
      runtimeConfigModule: { i18n: ['@lingui/core', 'i18n'] },
    },
    {
      corePackage: ['@my/macro'],
      runtimeModules: { Trans: ['@lingui/react', 'Trans'] },
    },
  );
  assert.deepEqual(mapped, {
    corePackage: ['@my/macro'],
    jsxPackage: ['@lingui/react/macro'],
    jsxPlaceholderAttribute: '_t',
    jsxPlaceholderDefaults: { name: '{name}' },
    idPrefixLeader: '.',
    jsxRuntime: 'vue',
    runtimeModules: {
      i18n: ['@lingui/core', 'i18n'],
      Trans: ['@lingui/react', 'Trans'],
    },
  });

  const source = "import { t } from '@lingui/core/macro';\nconst msg = t`Hello world`;\n";
  const extraction = await api.extractMessages(source, 'test.js');
  assert.deepEqual(extraction.warnings, []);
  assert.equal(extraction.messages.length, 1);
  const extracted = extraction.messages[0];
  assert.equal(extracted.id, '1nGWAC');
  assert.equal(extracted.message, 'Hello world');
  assert.deepEqual(extracted.placeholders, {});
  assert.deepEqual(extracted.origin, { filename: 'test.js', line: 2, column: 14 });

  const pluralSource =
    'import { Plural } from \'@lingui/react/macro\';\n' +
    '<Plural {...props} value={count} one="# book" other="# books" />;\n';
  const plural = await api.extractMessages(pluralSource, 'warning.jsx');
  assert.equal(plural.messages.length, 1);
  assert.equal(plural.messages[0].id, 'esnaQO');
  assert.deepEqual(plural.messages[0].placeholders, { count: 'count' });
  assert.equal(plural.messages[0].message, '{count, plural, one {# book} other {# books}}');
  assert.equal(plural.warnings.length, 1);
  assert.match(plural.warnings[0], /warning\.jsx:2:1: Unsupported Syntax/);
  assert.match(plural.warnings[0], /spread expression/);

  await assert.rejects(() => api.extractMessages('const x = {', 'invalid.js'), /Parse error/);
  await assert.rejects(
    () => api.transform('const x = {', 'bad.ts'),
    (error) => {
      assert.match(error.message, /^bad\.ts:1:12: Parse error:/);
      assert.deepEqual(error.loc, { file: 'bad.ts', line: 1, column: 11 });
      return true;
    },
  );

  const transformed = await api.transform(source, 'app.ts');
  assert.match(transformed.code, /import \{ i18n as \$_i18n \} from "@lingui\/core";/);
  assert.match(transformed.code, /const msg = \$_i18n\._\(\/\*i18n\*\/ \{/);
  assert.match(transformed.code, /id: "1nGWAC"/);
  assert.match(transformed.code, /message: "Hello world"/);
  assert.equal(typeof transformed.map, 'string');
  assert.equal(JSON.parse(transformed.map).version, 3);

  const jsx = await api.transform(
    "import { Trans } from '@lingui/react/macro';\n" +
      'const App = () => <Trans>Hello <a href="/docs">docs</a>.</Trans>;\n',
    'app.tsx',
  );
  assert.match(jsx.code, /id: "lqG909"/);
  assert.match(jsx.code, /components:/);
  assert.match(jsx.code, /message: "Hello <0>docs<\/0>\."/);

  const noMaps = await api.transform(source, 'app.ts', { sourceMaps: false });
  assert.equal(noMaps.map, undefined);
  assert.ok(!noMaps.code.includes('sourceMappingURL'));
  const inlineMaps = await api.transform(source, 'app.ts', { sourceMaps: 'inline' });
  assert.equal(inlineMaps.map, undefined);
  const inlineMatch = /\/\/# sourceMappingURL=data:[^,]+,([A-Za-z0-9+/=]+)/.exec(inlineMaps.code);
  assert.ok(inlineMatch, 'inline source map data URL must be appended');
  assert.equal(JSON.parse(Buffer.from(inlineMatch[1], 'base64').toString('utf8')).version, 3);

  const stripped = await api.transform('const f = (v: string): number => v.length;', 'util.ts');
  assert.ok(!stripped.code.includes('string'), 'TypeScript type syntax must be stripped');
  assert.match(stripped.code, /const f = \(v\)=>v\.length;/);

  const fixtureDir = mkdtempSync(join(tmpdir(), 'lingui-native-tools-test-'));
  let filesResult;
  try {
    const firstFile = join(fixtureDir, 'a.js');
    const secondFile = join(fixtureDir, 'b.ts');
    const missingFile = join(fixtureDir, 'missing.js');
    writeFileSync(firstFile, "import {t} from '@lingui/core/macro';\nconst a = t`First`;\n");
    writeFileSync(secondFile, "import {t} from '@lingui/core/macro';\nconst b: string = t`Second`;\n");
    filesResult = await api.extractMessagesFromFiles([firstFile, secondFile, missingFile]);
    assert.equal(filesResult.messages.length, 2);
    const firstMessage = filesResult.messages.find((message) => message.message === 'First');
    const secondMessage = filesResult.messages.find((message) => message.message === 'Second');
    assert.ok(firstMessage && secondMessage);
    assert.deepEqual(firstMessage.origin, { filename: firstFile, line: 2, column: 12 });
    assert.deepEqual(secondMessage.origin, { filename: secondFile, line: 2, column: 20 });
    assert.equal(filesResult.warnings.length, 1);
    assert.match(filesResult.warnings[0], /Failed to read file/);
    assert.ok(filesResult.warnings[0].includes(missingFile));
    assert.deepEqual(await api.extractMessagesFromFiles([]), { messages: [], warnings: [] });
  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }

  const linguiConfig = {
    macro: {
      corePackage: ['@lingui/core/macro'],
      jsxPackage: ['@lingui/react/macro'],
    },
    runtimeConfigModule: {},
  };
  const extractor = api.createSwcExtractor();
  for (const filename of ['a.ts', 'a.mts', 'a.cts', 'a.tsx', 'a.js', 'a.mjs', 'a.cjs', 'a.jsx']) {
    assert.equal(extractor.match(filename), true, `extractor should match ${filename}`);
  }
  for (const filename of ['a.css', 'a.json', 'a.vue']) {
    assert.equal(extractor.match(filename), false, `extractor should not match ${filename}`);
  }
  const extractorMessages = [];
  await extractor.extract(
    'App.tsx',
    "import { t } from '@lingui/core/macro';\nconst m = t`Hello ${name}`;\n",
    (message) => extractorMessages.push(message),
    { linguiConfig },
  );
  assert.equal(extractorMessages.length, 1);
  assert.equal(extractorMessages[0].id, 'OVaF9k');
  assert.equal(extractorMessages[0].message, 'Hello {name}');
  assert.deepEqual(extractorMessages[0].placeholders, { name: 'name' });
  assert.deepEqual(extractorMessages[0].origin, ['App.tsx', 2, 12]);

  const sourceMappedMessages = [];
  await extractor.extract(
    'App.vue.js',
    "import {t} from '@lingui/core/macro';\nt`Hello`;\n",
    (message) => sourceMappedMessages.push(message),
    {
      linguiConfig,
      sourceMaps: {
        version: 3,
        sources: ['/project/src/App.vue'],
        names: [],
        mappings: 'AAAA;AASE',
      },
    },
  );
  assert.equal(sourceMappedMessages.length, 1);
  assert.deepEqual(sourceMappedMessages[0].origin, ['/project/src/App.vue', 10, 3]);

  const customExtractor = api.createSwcExtractor({ macro: { corePackage: ['@my/macro'] } });
  const customMessages = [];
  await customExtractor.extract(
    'test.js',
    "import {t as customT} from '@my/macro';\n" +
      "import {t} from '@lingui/core/macro';\n" +
      't`Ignored`;\n' +
      'customT`Custom`;\n',
    (message) => customMessages.push(message),
    { linguiConfig },
  );
  assert.equal(customMessages.length, 1);
  assert.equal(customMessages[0].message, 'Custom');
  assert.equal(customMessages[0].id, '8Tg_JR');
  assert.deepEqual(customMessages[0].origin, ['test.js', 4, 8]);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      exports: true,
      mapMacroOptions: true,
      extractedId: extracted.id,
      pluralWarnings: plural.warnings.length,
      transformedId: '1nGWAC',
      transformedMapVersion: 3,
      jsxId: 'lqG909',
      sourceMaps: true,
      typescriptStripped: true,
      errorLocation: true,
      filesMessages: filesResult.messages.length,
      filesWarnings: filesResult.warnings.length,
      extractorMessages: extractorMessages.length,
      sourceMappedMessages: sourceMappedMessages.length,
      customMacro: customMessages[0].message,
    },
    assets: [],
  };
}
