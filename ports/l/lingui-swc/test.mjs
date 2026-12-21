import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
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
import { basename, dirname, join } from 'node:path';

const upstream = 'lingui-swc';
const portPackage = '@ohos-npm-ports/lingui-swc';
const nativeBinary = 'lingui-swc.openharmony-arm64.node';

function findPackageRoot(resolvePackage, upstreamName) {
  let directory = dirname(resolvePackage(upstreamName));
  for (let depth = 0; depth < 8; depth += 1) {
    const manifestPath = join(directory, 'package.json');
    if (existsSync(manifestPath)) {
      const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (pkg.name === upstream || pkg.name === portPackage) return directory;
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  throw new Error(`Cannot locate installed package manifest for ${upstreamName}`);
}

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

export default async function test({
  projectDir,
  requirePackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const packageRoot = findPackageRoot(resolvePackage, upstream);
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.exports['.'], './dist/index.js');
  const optional = Object.entries(pkg.optionalDependencies ?? {});
  assert.ok(optional.length > 0, 'upstream platform optionalDependencies must be preserved');
  for (const [name, range] of optional) {
    assert.ok(name.startsWith('lingui-swc-'), `unexpected optional dependency ${name}`);
    assert.equal(range, version, `optional dependency ${name} must track ${version}`);
  }

  if (mode === 'overrides') {
    assert.ok(
      Array.isArray(pkg.files) && pkg.files.includes(nativeBinary),
      'published manifest must include the OpenHarmony binding',
    );
    assert.ok(!Object.hasOwn(pkg.scripts ?? {}, 'prepublishOnly'), 'prepublishOnly must be removed');
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assertAarch64Elf(binaryPath);
    const loader = readFileSync(join(packageRoot, 'binding.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must select OpenHarmony');
    assert.ok(loader.includes(`require('./${nativeBinary}')`), 'loader must probe the packaged binding');
  }

  const api = requirePackage(upstream);

  if (process.platform === 'openharmony') {
    assert.equal(mode, 'overrides');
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

  for (const name of ['transform', 'extractMessages', 'extractMessagesFromFiles', 'createSwcExtractor']) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }

  const source = "import { t } from '@lingui/core/macro';\nconst msg = t`Hello world`;\n";
  const extraction = await api.extractMessages(source, 'test.js');
  assert.deepEqual(extraction.warnings, []);
  assert.equal(extraction.messages.length, 1);
  const extracted = extraction.messages[0];
  assert.equal(extracted.id, '1nGWAC');
  assert.equal(extracted.message, 'Hello world');
  assert.deepEqual(extracted.placeholders, {});
  assert.deepEqual(extracted.origin, { filename: 'test.js', line: 2, column: 14 });

  const jsxExtraction = await api.extractMessages('const t = <div>Hello</div>', 'test.js', {
    parser: { jsx: true, syntax: 'ecmascript' },
  });
  assert.deepEqual(jsxExtraction.messages, []);
  const tsExtraction = await api.extractMessages('type Test = number; const t: Test = 5;', 'test.js', {
    parser: { tsx: false, syntax: 'typescript' },
  });
  assert.deepEqual(tsExtraction.messages, []);

  await assert.rejects(() => api.extractMessages('const x = {', 'invalid.js'), /Parse error/);
  await assert.rejects(() => api.transform('const x = {', 'broken.ts'), /Parse error/);

  const fixtureDir = mkdtempSync(join(tmpdir(), 'lingui-swc-test-'));
  let filesResult;
  let extractedFromFiles;
  try {
    const firstFile = join(fixtureDir, 'file1.js');
    const secondFile = join(fixtureDir, 'file2.tsx');
    const thirdFile = join(fixtureDir, 'file3.ts');
    const missingFile = join(fixtureDir, 'missing.js');
    writeFileSync(
      firstFile,
      "import {t} from '@lingui/core/macro';\n\n" +
        'const greeting = t`Hello world`;\n' +
        'const farewell = t`Goodbye, ${name}!`;\n',
    );
    writeFileSync(
      secondFile,
      "import {Trans} from '@lingui/react/macro';\n\n" +
        'function Component() {\n' +
        '  return (\n' +
        '    <div>\n' +
        '      <Trans id="welcome">Welcome to our app</Trans>\n' +
        '      <Trans id="user-greeting">Hello {userName}</Trans>\n' +
        '    </div>\n' +
        '  );\n' +
        '}\n',
    );
    writeFileSync(
      thirdFile,
      "import {t} from '@lingui/core/macro';\n\n" +
        'type User = {\n' +
        '  name: string;\n' +
        '  age: number;\n' +
        '};\n\n' +
        'const messages = {\n' +
        '  error: t`An error occurred`,\n' +
        '  success: t`Operation completed successfully`,\n' +
        '};\n',
    );
    filesResult = await api.extractMessagesFromFiles(
      [firstFile, secondFile, missingFile, thirdFile],
      { parser: { tsx: true, syntax: 'typescript' } },
    );
    assert.equal(filesResult.messages.length, 6);
    assert.equal(filesResult.warnings.length, 1);
    assert.ok(filesResult.warnings[0].includes(missingFile));
    const byMessage = new Map(filesResult.messages.map((message) => [message.message, message]));
    assert.deepEqual(byMessage.get('Hello world'), {
      id: '1nGWAC',
      message: 'Hello world',
      origin: { filename: firstFile, line: 3, column: 19 },
      placeholders: {},
    });
    assert.equal(byMessage.get('Goodbye, {name}!').id, 'cs9Rfg');
    assert.deepEqual(byMessage.get('Goodbye, {name}!').placeholders, { name: 'name' });
    assert.deepEqual(byMessage.get('Welcome to our app').origin, { filename: secondFile, line: 6, column: 27 });
    assert.deepEqual(byMessage.get('Hello {userName}'), {
      id: 'user-greeting',
      message: 'Hello {userName}',
      origin: { filename: secondFile, line: 7, column: 33 },
      placeholders: { userName: 'userName' },
    });
    assert.equal(byMessage.get('An error occurred').id, 'Vw8l6h');
    assert.deepEqual(byMessage.get('An error occurred').origin, { filename: thirdFile, line: 9, column: 11 });
    assert.equal(byMessage.get('Operation completed successfully').id, 'x5qT5N');
    assert.deepEqual(byMessage.get('Operation completed successfully').origin, {
      filename: thirdFile,
      line: 10,
      column: 13,
    });
    assert.deepEqual(await api.extractMessagesFromFiles([]), { messages: [], warnings: [] });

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

    extractedFromFiles = [];
    await extractor.extractFromFiles(
      [firstFile, secondFile, thirdFile],
      (message) => extractedFromFiles.push(message),
      { linguiConfig },
    );
    assert.equal(extractedFromFiles.length, 6);
    assert.ok(extractedFromFiles.every((message) => Array.isArray(message.origin) && message.origin.length === 3));

  } finally {
    rmSync(fixtureDir, { recursive: true, force: true });
  }

  const transformed = await api.transform(source, 'test.ts');
  assert.match(transformed.code, /import \{ i18n as \$_i18n \} from "@lingui\/core";/);
  assert.match(transformed.code, /const msg = \$_i18n\._\(\/\*i18n\*\/ \{/);
  assert.match(transformed.code, /id: "1nGWAC"/);
  assert.match(transformed.code, /message: "Hello world"/);
  assert.equal(typeof transformed.map, 'string');
  const outputMap = JSON.parse(transformed.map);
  assert.equal(outputMap.version, 3);
  assert.ok(outputMap.sources.includes('test.ts'));
  assert.ok(Array.isArray(outputMap.sourcesContent));
  assert.equal(outputMap.sourcesContent[0], source);

  const jsx = await api.transform(
    "\nimport { Trans } from '@lingui/react/macro';\nconst App = () => <Trans>Hello world</Trans>;\n",
    'app.tsx',
  );
  assert.match(jsx.code, /from "@lingui\/react"/);
  assert.match(jsx.code, /id: "1nGWAC"/);
  assert.match(jsx.code, /message: "Hello world"/);
  assert.equal(JSON.parse(jsx.map).version, 3);

  const typed = await api.transform(
    "\nimport { Trans } from '@lingui/react/macro';\ntype Props = { name: string };\n" +
      'const Greet = (props: Props) => <Trans>Hello {props.name}</Trans>;\n',
    'Greet.tsx',
  );
  assert.match(typed.code, /id: "Y7riaK"/);
  assert.match(typed.code, /message: "Hello \{0\}"/);
  assert.ok(!typed.code.includes('@lingui/react/macro'));
  assert.ok(typed.code.includes('props.name'));

  const plain = await api.transform(
    "\nimport { useState } from 'react';\nconst App = () => {\n  const [count, setCount] = useState(0);\n" +
      '  return <div>{count}</div>;\n};\n',
    'app.tsx',
  );
  assert.ok(!plain.code.includes('@lingui'));
  assert.match(plain.code, /useState/);
  assert.equal(JSON.parse(plain.map).version, 3);

  const noMaps = await api.transform(source, 'test.ts', { sourceMaps: false });
  assert.equal(noMaps.map, undefined);
  assert.ok(!noMaps.code.includes('sourceMappingURL'));
  const inlineMaps = await api.transform(source, 'test.ts', { sourceMaps: 'inline' });
  assert.equal(inlineMaps.map, undefined);
  const inlineMatch = /\/\/# sourceMappingURL=data:[^,]+,([A-Za-z0-9+/=]+)/.exec(inlineMaps.code);
  assert.ok(inlineMatch, 'inline source map data URL must be appended');
  const inlineMap = JSON.parse(Buffer.from(inlineMatch[1], 'base64').toString('utf8'));
  assert.equal(inlineMap.version, 3);
  assert.ok(inlineMap.sources.includes('test.ts'));

  const originalSource = `import { t } from '@lingui/core/macro';\nconst msg = t\`Hi\`;\n`;
  const fakeMap = JSON.stringify({
    version: 3,
    sources: ['original.ts'],
    names: [],
    mappings: 'AAAA;AACA',
    sourcesContent: ['// original source'],
  });
  const base64Map = Buffer.from(fakeMap).toString('base64');
  const withInlineMap = `${originalSource}//# sourceMappingURL=data:application/json;base64,${base64Map}\n`;
  const chained = await api.transform(withInlineMap, 'test.ts');
  assert.ok(!chained.code.includes('@lingui/core/macro'));
  assert.equal(typeof chained.map, 'string');
  assert.ok(JSON.parse(chained.map).sources.includes('original.ts'));

  await assert.rejects(() => api.transform('const x = {', 'bad.ts'), /Parse error/);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      exports: true,
      extractedId: extracted.id,
      jsxExtraction: jsxExtraction.messages.length,
      tsExtraction: tsExtraction.messages.length,
      filesMessages: filesResult.messages.length,
      filesWarnings: filesResult.warnings.length,
      extractorMessages: extractedFromFiles.length,
      transformedId: '1nGWAC',
      transformedMapVersion: outputMap.version,
      jsxId: '1nGWAC',
      typedId: 'Y7riaK',
      sourceMaps: true,
      inlineSourceMap: inlineMap.version,
      chainedSourceMap: true,
    },
    assets: [],
  };
}
