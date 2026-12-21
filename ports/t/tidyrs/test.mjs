import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';

const upstream = 'tidyrs';
const portPackage = '@ohos-npm-ports/tidyrs';
const nativeBinary = 'tidyrs.openharmony-arm64.node';

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be 64-bit');
  assert.equal(header[5], 1, 'binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
}

function captureError(action) {
  try {
    action();
  } catch (error) {
    return error;
  }
  throw new Error('expected action to throw');
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'baseline' ? upstream : portPackage);
  assert.equal(pkg.version, mode === 'baseline' ? version : `${version}-${revision}`);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');
  assert.ok(Array.isArray(pkg.files), 'published files must be an array');
  for (const file of ['index.js', 'index.d.ts', 'native.cjs', 'tidy.schema.json']) {
    assert.ok(pkg.files.includes(file), `published files must include ${file}`);
  }
  const optional = pkg.optionalDependencies ?? {};
  assert.equal(Object.keys(optional).length, 8, 'upstream platform optionalDependencies must be preserved');
  for (const [name, range] of Object.entries(optional)) {
    assert.ok(name.startsWith('tidyrs-'), `unexpected optionalDependency ${name}`);
    assert.equal(range, version, `optionalDependencies["${name}"] must keep upstream ${version}`);
  }

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(Object.keys(pkg.devDependencies ?? {}).length, 0, 'development dependencies must be removed');
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assertAarch64Elf(binaryPath);
    const loader = readFileSync(join(packageRoot, 'native.cjs'), 'utf8');
    assert.match(loader, /process\.platform === 'openharmony'/);
    assert.ok(loader.includes(`require('./${nativeBinary}')`), 'loader must probe the packaged OpenHarmony binding');
    const entry = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(entry.includes('require("./native.cjs")'), 'entry point must load the native loader');
  }

  const schema = JSON.parse(readFileSync(join(packageRoot, 'tidy.schema.json'), 'utf8'));
  assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
  for (const key of ['js', 'css', 'markdown', 'vue', 'eol', 'indent']) {
    assert.ok(Object.hasOwn(schema.properties ?? {}, key), `schema must define ${key}`);
  }

  const api = requirePackage(upstream);
  const esm = await importPackage(upstream);
  assert.equal(typeof api.format, 'function', 'missing format export');
  assert.equal(typeof api.check, 'function', 'missing check export');
  assert.equal(typeof esm.format, 'function', 'missing ESM format export');
  assert.equal(typeof esm.check, 'function', 'missing ESM check export');
  const binding = requirePackage(join(packageRoot, 'native.cjs'));
  assert.equal(binding.__napiBindingTarget, 'native');
  assert.equal(typeof binding.format, 'function');
  assert.equal(typeof binding.check, 'function');
  assert.match(Function.prototype.toString.call(binding.format), /\[native code\]/, 'format must be a native binding');

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loadedBindings = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loadedBindings.some((file) => basename(file.replaceAll('\\', '/')) === nativeBinary),
      `OpenHarmony loader did not select the packaged binding: ${loadedBindings.join(', ')}`,
    );
  }

  const { format, check } = api;
  const js = { lang: 'js' };

  const filepathCases = [
    ['a.js', 'let a = {b:1}', 'let a = { b: 1 };\n'],
    ['a.ts', 'let a:number=1', 'let a: number = 1;\n'],
    ['a.jsx', "<div   className='x'/>", '<div className="x" />;\n'],
    ['a.json', '{"a":1,"b":[1,2]}', '{ "a": 1, "b": [1, 2] }\n'],
    ['a.css', 'a{color:red}', 'a {\n  color: red;\n}\n'],
    ['a.scss', 'a{b{c:d}}', 'a {\n  b {\n    c: d;\n  }\n}\n'],
    ['a.sass', 'a\n    b:   c', 'a\n  b: c\n'],
    ['a.less', '@a:1;a{b:@a}', '@a: 1;\na {\n  b: @a;\n}\n'],
    ['a.html', '<div  ><p>hi</p></div>', '<div><p>hi</p></div>\n'],
    ['a.vue', '<template><p   >hi</p></template>', '<template><p>hi</p></template>\n'],
    ['a.hbs', '{{#if   a}}<p>x</p>{{/if}}', '{{#if a}}<p>x</p>{{/if}}'],
    ['a.yaml', 'a:   1\nb:\n    - 2', 'a: 1\nb:\n  - 2\n'],
    ['a.toml', "a=1\n[b]\nc  =  'x'", "a = 1\n[b]\nc = 'x'\n"],
    ['a.graphql', 'query{a{b}}', 'query {\n  a {\n    b\n  }\n}\n'],
    ['a.xml', '<a><b>c</b></a>', '<a><b>c</b></a>\n'],
    ['a.astro', '---\nconst   a=1\n---\n<p  >{a}</p>', '---\nconst a = 1;\n---\n\n<p>{a}</p>\n'],
    ['Dockerfile', 'from node\nrun echo hi', 'FROM node\nRUN echo hi\n'],
    ['a.ini', '[a]\nb=c', '[a]\nb = c\n'],
  ];
  for (const [filepath, source, output] of filepathCases) {
    assert.equal(format(source, { filepath }), output, `filepath formatting failed for ${filepath}`);
  }

  assert.equal(format('a{color:red}', { filepath: 'a.txt', lang: 'css' }), 'a {\n  color: red;\n}\n');
  assert.throws(() => format('<p   >x</p>'), /can't tell the language: pass `lang` or `filepath`/);
  assert.throws(() => format('x', { filepath: 'a.txt' }), /a\.txt: can't tell the language of this file, pass `lang`/);

  const aliasCases = [
    ['ts', 'let a:number=1', 'let a: number = 1;\n'],
    ['typescript', 'let a:number=1', 'let a: number = 1;\n'],
    ['yml', 'a:   1', 'a: 1\n'],
    ['md', '*  a', '- a\n'],
    ['xml', '<a  />', '<a />\n'],
    ['tempura', '<p>{{value}}</p>', '<p>{{ value }}</p>'],
  ];
  for (const [lang, source, output] of aliasCases) {
    assert.equal(format(source, { lang }), output, `language formatting failed for ${lang}`);
  }

  const list = 'let a = [1111111111, 2222222222, 3333333333];';
  assert.equal(
    format(list, { ...js, width: 30 }),
    'let a = [\n  1111111111, 2222222222,\n  3333333333,\n];\n',
  );
  assert.equal(
    format(list, { ...js, width: 30, trailingComma: false }),
    'let a = [\n  1111111111, 2222222222,\n  3333333333\n];\n',
  );
  assert.equal(format('if (a) { b() }', { ...js, tabs: true }), 'if (a) {\n\tb();\n}\n');
  assert.equal(format('if (a) { b() }', { ...js, indent: 4 }), 'if (a) {\n    b();\n}\n');
  assert.equal(format('a;\nb;', { ...js, eol: 'crlf' }), 'a;\r\nb;\r\n');
  assert.equal(format('let a = "b"', { ...js, quote: 'single' }), "let a = 'b';\n");
  assert.equal(format('let a = {b: 1}', { ...js, bracketSpacing: false }), 'let a = {b: 1};\n');
  assert.equal(
    format('let a = "b"', { ...js, quote: 'single', js: { semi: false } }),
    "let a = 'b'\n",
  );
  assert.equal(
    format('let a = "b"', { ...js, quote: 'single', js: { quote: 'double' } }),
    'let a = "b";\n',
  );
  assert.equal(format("a{content:'x'}", { lang: 'css', css: { quote: 'single' } }), "a {\n  content: 'x';\n}\n");

  const ignoreCases = [
    ['js', '// x-ignore\nconst  a = 1;\n'],
    ['js', '// x-ignore lint,format\nconst  a = 1;\n'],
    ['css', 'a {\n  /* x-ignore format */\n  color:red;\n}\n'],
    ['yaml', '# x-ignore\na:   1\n'],
  ];
  for (const [lang, text] of ignoreCases) {
    assert.equal(check(text, { lang, ignore: 'x-ignore' }), true, `ignore directive failed for ${lang}`);
  }
  assert.equal(check('// x-ignore lint\nconst  a = 1;\n', { ...js, ignore: 'x-ignore' }), false);

  const parseError = captureError(() => format('let a = 1;\nlet = ;', js));
  assert.ok(parseError instanceof Error);
  assert.match(parseError.message, /^Unexpected token/);
  assert.deepEqual(parseError.loc, { start: { line: 2, column: 7 } });
  const unknownLanguage = captureError(() => format('x', { lang: 'nope' }));
  assert.equal(unknownLanguage.message, 'unknown language: nope');
  assert.equal(unknownLanguage.loc, undefined);

  assert.throws(() => format('x', { lang: 'nope' }), /unknown language: nope/);
  assert.throws(() => format('x', { lang: 'json.stringify' }), /unknown language: json\.stringify/);
  assert.throws(() => format('x', { ...js, eol: 'lfcr' }), /`eol` must be "lf", "crlf" or "cr"/);
  assert.throws(() => format('x', { ...js, semicolons: false }), /unknown option `semicolons`/);
  assert.throws(() => format('x', { ...js, js: { semicolons: false } }), /unknown option `js\.semicolons`/);
  assert.throws(() => format('x', { ...js, js: { semi: 'no' } }), /`js\.semi` must be true or false/);
  assert.throws(() => format('x', { lang: 1 }), /`lang` must be a string/);

  const seenAstro = [];
  format('---\nconst a = 1\n---\n<script>let b = 2</script>', {
    lang: 'astro',
    embed: (request) => {
      seenAstro.push([request.lang, request.kind, request.host]);
      return undefined;
    },
  });
  assert.deepEqual(seenAstro, [
    ['ts', 'frontmatter', 'astro'],
    ['ts', 'block', 'astro'],
  ]);

  const htmlRequests = [];
  const html = '<div><script>let  a</script><style>a{b:c}</style><p style="color:red">x</p></div>';
  format(html, {
    lang: 'html',
    embed: (request) => {
      htmlRequests.push({
        code: request.code,
        lang: request.lang,
        kind: request.kind,
        indent: request.indent,
        module: request.module,
        prefix: request.prefix,
        suffix: request.suffix,
        width: request.width,
        attribute: request.attribute,
      });
    },
  });
  const common = { prefix: 0, suffix: 0, width: 80, attribute: false };
  assert.deepEqual(htmlRequests, [
    { ...common, code: 'let  a', lang: 'js', kind: 'block', indent: 2, module: false },
    { ...common, code: 'a{b:c}', lang: 'css', kind: 'block', indent: 2, module: true },
    { ...common, code: 'color:red', lang: 'css', kind: 'block', attribute: true, indent: 0, module: true },
  ]);

  const seenVue = [];
  format('<template><p :a="b" v-for="x in y">{{ c }}</p></template>', {
    lang: 'vue',
    embed: ({ code, lang, kind, host, attribute }) => {
      seenVue.push([lang, kind, host ?? '-', attribute].join('/'));
      return code;
    },
  });
  assert.deepEqual(seenVue, [
    'js/expression/vue/true',
    'js/for/vue/true',
    'js/expression/-/true',
    'js/expression/vue/false',
  ]);

  const vue =
    '<template><p :a="b  +  c">{{ x  +  y }}</p></template>\n<script setup lang="ts">let  a</script>';
  assert.equal(
    format(vue, {
      lang: 'vue',
      embed: (request) => request.code.replace(/\s+/g, ' ').trim(),
    }),
    '<template>\n  <p :a="b + c">{{ x + y }}</p>\n</template>\n<script setup lang="ts">\nlet a\n</script>\n',
  );

  assert.equal(format('<style>a{b:c}</style>', { lang: 'html' }), '<style>\n  a {\n    b: c;\n  }\n</style>\n');
  assert.equal(
    format('<style>a{b:c}</style>', { lang: 'html', embedded: false }),
    '<style>\n  a{b:c}\n</style>\n',
  );

  const asked = [];
  const embed = (request) => void asked.push(request.code);
  const noEmbedCases = [
    ['<div onclick="go()" style="color:red"><script>let  a</script><style>a{b:c}</style></div>', { lang: 'html', embedded: false, embed }],
    ['<template><p :a="b" @click="c()">{{ d }}</p></template>\n<script>let  a</script>', { lang: 'vue', vue: { embedded: false }, embed }],
    ['---\na:  1\n---\n{{x}}', { lang: 'hbs', embedded: false, embed }],
    ['---\na:  1\n---\na{}', { lang: 'css', embedded: false, embed }],
    ['```js\nlet  a\n```\n', { lang: 'md', embedded: false, embed }],
  ];
  for (const [source, options] of noEmbedCases) format(source, options);
  assert.deepEqual(asked, []);

  assert.throws(
    () =>
      format('<style>a{b:c}</style>', {
        lang: 'html',
        embed: () => {
          throw new Error('boom');
        },
      }),
    /boom/,
  );
  assert.throws(() => format('x', { ...js, embed: 'f' }), /`embed` must be a function/);

  assert.equal(check('let a = 1;\n', js), true);
  assert.equal(check('let a=1', js), false);

  const markdown = { lang: 'md' };
  assert.equal(format('* one\n* two\n', markdown), '- one\n- two\n');
  assert.equal(format('* one\n', { filepath: 'notes/a.md' }), '- one\n');
  assert.equal(format('* one\n', { ...markdown, markdown: { preset: 'preserve' } }), '* one\n');
  assert.equal(
    format('* one\n', { ...markdown, markdown: { preset: 'preserve', bullet: 'plus' } }),
    '+ one\n',
  );
  assert.equal(format('one\ntwo\n', { ...markdown, markdown: { wrap: 'never' } }), 'one two\n');
  assert.throws(
    () => format('x\n', { ...markdown, markdown: { wrap: 'sometimes' } }),
    /unknown wrap `sometimes`/,
  );

  const seenMarkdown = [];
  assert.equal(
    format('```js\nlet  x\n```\n\n```txt\nkeep  me\n```\n', {
      ...markdown,
      embed: (request) => {
        seenMarkdown.push([request.lang, request.code, request.width]);
        return request.code.replace('  ', ' ');
      },
    }),
    '```js\nlet x\n```\n\n```txt\nkeep  me\n```\n',
  );
  assert.deepEqual(seenMarkdown, [['js', 'let  x\n', 80]]);
  assert.equal(
    format('```css\na{color:red}\n```\n', markdown),
    '```css\na {\n  color: red;\n}\n```\n',
  );
  assert.equal(
    format('```css\na{color:red}\n```\n', { ...markdown, embedded: false }),
    '```css\na{color:red}\n```\n',
  );
  assert.throws(
    () =>
      format('```js\nx\n```\n', {
        ...markdown,
        embed: () => {
          throw new Error('boom');
        },
      }),
    /boom/,
  );
  assert.equal(check('- one\n', markdown), true);
  assert.equal(check('* one\n', markdown), false);
  assert.equal(check('* one\n', { ...markdown, markdown: { preset: 'preserve' } }), true);
  assert.equal(check('<p>x</p>\n', { lang: 'html' }), true);

  assert.equal(esm.format('let a = {b:1}', js), format('let a = {b:1}', js));
  assert.equal(esm.check('- one\n', markdown), true);

  return {
    result: {
      languages: filepathCases.length,
      aliases: aliasCases.length,
      options: true,
      ignoreDirectives: ignoreCases.length,
      errorPosition: parseError.loc,
      embedRequests: {
        astro: seenAstro.length,
        html: htmlRequests.length,
        vue: seenVue.length,
        markdown: seenMarkdown.length,
      },
      markdown: true,
      check: true,
      esmParity: true,
      schema: true,
      nativeBinding: binding.__napiBindingTarget,
    },
    assets: [],
  };
}
