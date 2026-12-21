import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';

const upstream = 'decancer';
const portPackage = '@ohos-npm-ports/decancer';
const nativeBinary = 'decancer.openharmony-arm64.node';

function verifyLoaders(packageRoot) {
  const source = readFileSync(join(packageRoot, 'src', 'lib.js'), 'utf8');
  const realRequire = createRequire(join(packageRoot, 'package.json'));
  const cases = [
    ['openharmony', 'arm64', false, null],
    ['linux', 'arm64', false, '@vierofernando/decancer-linux-arm64-gnu'],
    ['linux', 'arm64', true, '@vierofernando/decancer-linux-arm64-musl'],
    ['linux', 'x64', false, '@vierofernando/decancer-linux-x64-gnu'],
    ['darwin', 'arm64', false, '@vierofernando/decancer-darwin-arm64'],
    ['win32', 'x64', false, '@vierofernando/decancer-win32-x64-msvc'],
    ['android', 'arm64', false, '@vierofernando/decancer-android-arm64'],
    ['freebsd', 'x64', false, '@vierofernando/decancer-freebsd-x64'],
  ];
  for (const [platform, arch, musl, packageName] of cases) {
    const expected = packageName ?? join(packageRoot, nativeBinary);
    const native = { cure() {}, options() {} };
    let selected;
    const module = { exports: {} };
    runInNewContext(source, {
      __dirname: join(packageRoot, 'src'),
      module,
      exports: module.exports,
      process: {
        platform,
        arch,
        env: {},
        report: { getReport: () => ({ header: { glibcVersionRuntime: musl ? undefined : '2.31' } }) },
      },
      require(id) {
        if (id === 'fs') return { existsSync, readFileSync };
        if (id === 'assert') return realRequire('node:assert');
        if (id === 'path') return realRequire('node:path');
        if (id === expected) {
          selected = id;
          return native;
        }
        throw new Error(`unexpected require: ${id}`);
      },
    });
    assert.equal(selected, expected, `${platform}/${arch}${musl ? '/musl' : ''}`);
    assert.equal(module.exports, native.cure);
    assert.equal(module.exports.options, native.options);
  }
}

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const pkg = requirePackage('decancer/package.json');
  assert.equal(pkg.name, mode === 'baseline' ? upstream : portPackage);
  assert.equal(pkg.version, mode === 'baseline' ? version : `${version}-${revision}`);

  const packageRoot = dirname(resolvePackage('decancer/package.json'));
  const decancer = requirePackage('decancer');
  assert.equal(typeof decancer, 'function');
  assert.equal(typeof decancer.options, 'function');

  const defaultOptions = decancer.options();
  const allOptions = decancer.options({ all: true });
  const mixedOptions = decancer.options({ retainCapitalization: true, disableLeetspeak: true });
  assert.equal(defaultOptions, 0);
  assert.equal(decancer.options({}), 0);
  assert.equal(allOptions, 0x7ffffff);
  assert.equal(mixedOptions, (1 << 0) | (1 << 2));

  const simple = decancer('vＥⓡ𝔂 𝔽𝕌Ňℕｙ ţ乇𝕏𝓣');
  assert.equal(simple.toString(), 'very funny text');
  assert.equal(simple.equals('very funny text'), true);
  assert.equal(simple.startsWith('very'), true);
  assert.equal(simple.endsWith('text'), true);
  assert.equal(simple.contains('funny'), true);
  assert.equal(simple.contains('banana'), false);

  const matches = simple.find('funny');
  assert.equal(matches.length, 1);
  assert.equal(matches[0].start, 5);
  assert.equal(matches[0].end, 10);
  assert.equal(matches[0].toString(), 'funny');
  const multiple = simple.findMultiple(['very', 'text']);
  assert.deepEqual(multiple.map((match) => match.toString()).sort(), ['text', 'very']);

  const censored = decancer('vＥⓡ𝔂 𝔽𝕌Ňℕｙ ţ乇𝕏𝓣');
  censored.censor('funny', '*');
  assert.equal(censored.toString(), 'very ***** text');
  censored.censorMultiple(['very', 'text'], '-');
  assert.equal(censored.toString(), '---- ***** ----');

  const replaced = decancer('vＥⓡ𝔂 𝔽𝕌Ňℕｙ ţ乇𝕏𝓣');
  replaced.replace('funny', 'nice');
  assert.equal(replaced.toString(), 'very nice text');
  replaced.replaceMultiple(['very', 'text'], 'x');
  assert.equal(replaced.toString(), 'x nice x');

  const leet = decancer('|-|3|_I_0');
  assert.equal(leet.equals('hello'), true);
  leet.disableLeetspeak(true);
  assert.equal(leet.equals('hello'), false);
  const alphabetical = decancer('|-|3|_I_0');
  alphabetical.disableAlphabeticalLeetspeak(true);
  assert.equal(alphabetical.equals('helI_o'), true);

  const capitalized = decancer('decÁncer', { retainCapitalization: true });
  assert.equal(capitalized.toString(), 'decAncer');
  const retained = decancer('déjà vu', { retainDiacritics: true });
  assert.equal(retained.equals('déjà vu'), true);
  assert.throws(() => simple.censor('funny', ''), /Replacement string is empty/);

  if (mode !== 'baseline') {
    assert.ok(pkg.files.includes(nativeBinary));
    assert.ok(existsSync(join(packageRoot, nativeBinary)));
    const binary = readFileSync(join(packageRoot, nativeBinary));
    assert.deepEqual([...binary.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.ok(!Object.hasOwn(pkg.scripts ?? {}, 'prepublishOnly'));
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 13);
    for (const [name, range] of Object.entries(optional)) {
      if (name.startsWith('@vierofernando/decancer-')) assert.equal(range, version, name);
    }
    verifyLoaders(packageRoot);
    if (process.platform === 'openharmony') {
      const direct = requirePackage(join(packageRoot, nativeBinary));
      assert.equal(typeof direct.cure, 'function');
      assert.equal(typeof direct.options, 'function');
      assert.equal(direct.cure('vＥⓡ𝔂 𝔽𝕌Ňℕｙ ţ乇𝕏𝓣').equals('very funny text'), true);
    }
  }

  return {
    result: {
      exported: true,
      options: { default: defaultOptions, all: allOptions, mixed: mixedOptions },
      cured: simple.toString(),
      equals: true,
      startsWith: true,
      endsWith: true,
      contains: true,
      match: { start: matches[0].start, end: matches[0].end, text: matches[0].toString() },
      matches: multiple.length,
      censor: censored.toString(),
      replace: replaced.toString(),
      leetspeak: leet.equals('hello'),
      alphabeticalLeetspeak: alphabetical.equals('helI_o'),
      capitalization: capitalized.toString(),
      diacritics: retained.equals('déjà vu'),
      emptyReplacementRejected: true,
    },
    assets: [],
  };
}
