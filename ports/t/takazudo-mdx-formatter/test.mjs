// @test-platforms: win32,darwin,openharmony
// @test-platform-reason: Upstream 1.3.2 publishes native bindings only for darwin-arm64, darwin-x64, linux-x64-gnu, and win32-x64-msvc; this port adds the source-built openharmony-arm64 binding, but the generic Linux consumer job also runs on linux-arm64 where neither the upstream baseline nor this OpenHarmony-only override can load a binding, so functional verification targets the platforms with matching prebuilds.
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
import { join } from 'node:path';

const upstream = '@takazudo/mdx-formatter';
const portPackage = '@ohos-npm-ports/takazudo-mdx-formatter';
const bindingRel = 'native/mdx-formatter-napi.openharmony-arm64.node';

function assertAarch64Elf(file) {
  const header = Buffer.alloc(20);
  const descriptor = openSync(file, 'r');
  try {
    assert.equal(readSync(descriptor, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(descriptor);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  importPackage,
  run,
}) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const packageRoot = join(projectDir, 'node_modules', ...upstream.split('/'));
  const manifestPath = join(packageRoot, 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);

  const bindingPath = join(packageRoot, ...bindingRel.split('/'));
  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(bindingRel), 'published files must include the OpenHarmony binding');
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed from the published manifest');
    assert.equal(pkg.bin?.['mdx-formatter'], './dist/cli.js');
    assert.ok(existsSync(bindingPath), 'installed port is missing its OpenHarmony binding');
    const stat = lstatSync(bindingPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, 'OpenHarmony binding must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    assertAarch64Elf(bindingPath);
  }

  const mdx = await importPackage(upstream);
  for (const name of [
    'format',
    'formatSync',
    'formatFile',
    'checkFile',
    'dryRunReport',
    'detectMdx',
  ]) {
    assert.equal(typeof mdx[name], 'function', `missing public export ${name}`);
  }

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).map((file) => realpathSync(file));
    assert.ok(
      loaded.includes(realpathSync(bindingPath)),
      `packaged OpenHarmony binding was not loaded: ${loaded.filter((file) => file.endsWith('.node')).join(', ')}`,
    );
    const native = projectRequire(bindingPath);
    assert.equal(typeof native.format, 'function');
    assert.equal(typeof native.dryRunReport, 'function');
  }

  const basic = await mdx.format('# Hello\nWorld');
  assert.equal(basic, '# Hello\n\nWorld');
  assert.equal(mdx.formatSync('# Hello\nWorld'), basic);

  const japaneseInput = '# 日本語の見出し\n本文です。\n\n- 項目1\n- 項目2';
  const japanese = await mdx.format(japaneseInput);
  assert.equal(japanese, '# 日本語の見出し\n\n本文です。\n\n- 項目1\n- 項目2');

  const jsx = await mdx.format('<Component\nprop="value"\n/>');
  assert.equal(jsx, '<Component\n  prop="value" />');

  const frontmatterInput = '---\ntitle: テスト\ntags:\n    - one\n    - two\n---\n\n# Content';
  const frontmatter = await mdx.format(frontmatterInput);
  assert.equal(frontmatter, '---\ntitle: テスト\ntags:\n  - one\n  - two\n---\n\n# Content');

  const admonitionInput = ':::note\nこれは注意です。\nAdmonition body\n:::';
  const admonition = await mdx.format(admonitionInput);
  assert.equal(admonition, admonitionInput);

  const mdxInput = 'import Foo from "./Foo";\n\n<Foo />\nText after';
  const mdxOutput = await mdx.format(mdxInput);
  assert.equal(mdxOutput, 'import Foo from "./Foo";\n\n<Foo />\n\nText after');
  assert.equal(await mdx.format(mdxOutput), mdxOutput);
  assert.equal(mdx.detectMdx(mdxInput), true);
  assert.equal(mdx.detectMdx('plain text'), false);

  const listInput = '- item one\n\n  continuation line\n- item two';
  const listOutput = await mdx.format(listInput);
  assert.equal(listOutput, '- item one\n  continuation line\n- item two');
  const dryRunEntries = mdx.dryRunReport(listInput);
  assert.ok(Array.isArray(dryRunEntries) && dryRunEntries.length > 0);
  assert.equal(dryRunEntries[0].rule, 'tighten-list-continuations');
  assert.equal(typeof dryRunEntries[0].startLine, 'number');
  assert.ok(Array.isArray(dryRunEntries[0].before) && Array.isArray(dryRunEntries[0].after));

  const escapedListInput = '- item one\n\n```js\nconst x = 1;\n```\n\n- item two';
  const escapedListOutput = await mdx.format(escapedListInput, {
    settings: { 'recover-escaped-code-in-lists': 'aggressive' },
  });
  assert.equal(
    escapedListOutput,
    '- item one\n\n  ```js\n  const x = 1;\n  ```\n\n- item two',
  );

  const tempDir = mkdtempSync(join(tmpdir(), 'mdx-formatter-port-'));
  try {
    const markdownFile = join(tempDir, 'sample.mdx');
    writeFileSync(markdownFile, '# Heading\nContent\n');
    assert.equal(await mdx.checkFile(markdownFile), true);
    assert.equal(await mdx.formatFile(markdownFile), true);
    assert.equal(readFileSync(markdownFile, 'utf8'), '# Heading\n\nContent\n');
    assert.equal(await mdx.checkFile(markdownFile), false);

    const cli = join(packageRoot, 'dist', 'cli.js');
    const versionResult = run(process.execPath, [cli, '--version'], { capture: true, cwd: tempDir });
    assert.equal(versionResult.stdout.trim(), expectedVersion);

    writeFileSync(markdownFile, '# Heading\nContent\n');
    const checkFailed = run(process.execPath, [cli, '--check', markdownFile], {
      capture: true,
      cwd: tempDir,
      allowExitCodes: [1],
    });
    assert.equal(checkFailed.code, 1);
    assert.match(checkFailed.stdout, /needs formatting/);

    const writeResult = run(process.execPath, [cli, '--write', markdownFile], {
      capture: true,
      cwd: tempDir,
    });
    assert.match(writeResult.stdout, /Formatted 1 file\(s\)/);
    assert.equal(readFileSync(markdownFile, 'utf8'), '# Heading\n\nContent\n');

    const checkPassed = run(process.execPath, [cli, '--check', markdownFile], {
      capture: true,
      cwd: tempDir,
    });
    assert.match(checkPassed.stdout, /All files are formatted correctly/);

    const dryRunFile = join(tempDir, 'list.md');
    writeFileSync(dryRunFile, listInput);
    const dryRunResult = run(process.execPath, [cli, '--dry-run', dryRunFile], {
      capture: true,
      cwd: tempDir,
    });
    assert.equal(dryRunResult.stdout, '');
    assert.match(dryRunResult.stderr, /\[tighten-list-continuations\]/);
    assert.match(dryRunResult.stderr, /dry-run; no files were modified/);
    assert.equal(readFileSync(dryRunFile, 'utf8'), listInput);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      formatted: basic,
      japanese,
      jsx,
      frontmatter,
      listNormalized: listOutput,
      dryRunEntries: dryRunEntries.length,
      cli: true,
    },
    assets: [],
  };
}
