import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@atlowchemi/webfont-generator';
const portPackage = '@ohos-npm-ports/atlowchemi-webfont-generator';
const nativeBinary = 'webfont-generator.openharmony-arm64.node';

function verifyElf(binary) {
  const stat = lstatSync(binary);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = Buffer.alloc(20);
  const fd = openSync(binary, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
}

function findPackageRoot(entry) {
  let directory = dirname(entry);
  while (!existsSync(join(directory, 'package.json'))) {
    const parent = dirname(directory);
    assert.notEqual(parent, directory, 'installed package manifest was not found');
    directory = parent;
  }
  return directory;
}

function findError(error, pattern) {
  for (let current = error; current; current = current.cause) {
    const message =
      current instanceof Error ? current.message : typeof current === 'string' ? current : '';
    if (pattern.test(message)) return message;
  }
  return null;
}

function runtimeGlibcVersion() {
  return process.report?.getReport?.().header?.glibcVersionRuntime ?? null;
}

const svg = (pathData) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="${pathData}"/></svg>`;

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const packageRoot = findPackageRoot(resolvePackage(upstream));
  const manifestPath = join(packageRoot, 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.main, './index.js');
  assert.equal(pkg.types, './index.d.ts');

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary),
      'published manifest must include the OpenHarmony binding');
    assert.equal(Object.hasOwn(pkg.scripts ?? {}, 'install'), false);
    assert.equal(Object.hasOwn(pkg.scripts ?? {}, 'prepare'), false);
    assert.equal(Object.hasOwn(pkg.scripts ?? {}, 'prepublishOnly'), false);
    assert.notEqual(pkg.publishConfig?.provenance, true, 'provenance must be disabled for local publishing');
    assert.equal(Object.hasOwn(pkg.devDependencies ?? {}, '@atlowchemi/webfont-engine'), false,
      'unpublished workspace devDependency must be removed');
    for (const [name, range] of Object.entries(pkg.optionalDependencies ?? {})) {
      if (name.startsWith('@atlowchemi/webfont-generator-')) {
        assert.equal(range, version, `optionalDependencies["${name}"] must stay at upstream ${version}`);
      }
    }
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    verifyElf(binaryPath);
  }

  const loader = readFileSync(join(packageRoot, 'binding.js'), 'utf8');
  assert.match(loader, /process\.platform === 'openharmony'/);
  assert.ok(loader.includes(`./${nativeBinary}`), 'OpenHarmony loader branch must target the bundled binding');
  assert.match(loader, /@atlowchemi\/webfont-generator-openharmony-arm64/);

  let binding;
  try {
    binding = await import(pathToFileURL(join(packageRoot, 'binding.js')).href);
  } catch (error) {
    if (!findError(error, /GLIBC_2\.43/)) throw error;
    // Upstream 0.13.0 publishes its linux-x64-gnu binding against GLIBC_2.43
    // (acosf/atan2f), while the Linux x64 CI runner provides glibc 2.39.
    // Verify both entry points fail for that specific ABI mismatch instead of
    // treating the upstream prebuild limitation as a package regression.
    await assert.rejects(
      importPackage(upstream),
      (cause) => Boolean(findError(cause, /GLIBC_2\.43/)),
    );
    assert.throws(
      () => requirePackage(upstream),
      (cause) => Boolean(findError(cause, /GLIBC_2\.43/)),
    );
    return {
      result: {
        nativeBinding: false,
        unavailableGlibc: '2.43',
        runtimeGlibc: runtimeGlibcVersion(),
      },
      assets: [],
    };
  }
  assert.equal(binding.__napiBindingTarget, 'native');

  const imported = await importPackage(upstream);
  const api = imported.default ?? imported;
  const required = requirePackage(upstream);
  const cjsApi = required.default ?? required;
  for (const candidate of [api, cjsApi]) {
    assert.equal(typeof candidate.generateWebfonts, 'function');
    assert.equal(typeof candidate.clearCache, 'function');
    assert.deepEqual(candidate.MissingGlyphBehavior, { Blank: 'blank', Error: 'error', Fallback: 'fallback' });
    assert.equal(candidate.generateWebfonts.templates, candidate.templates);
    for (const name of ['css', 'html', 'scss']) {
      const templatePath = candidate.templates[name];
      assert.ok(templatePath.endsWith(`${name}.hbs`), `unexpected template path: ${templatePath}`);
      assert.ok(existsSync(templatePath), `template is missing from the installed package: ${templatePath}`);
    }
  }

  const loadedObjects = (process.report?.getReport?.().sharedObjects ?? []).map((file) =>
    file.replaceAll('\\', '/'),
  );
  assert.ok(
    loadedObjects.some((file) => /\/webfont-generator\.[^/]+\.node$/.test(file)),
    `the native webfont binding was not loaded: ${loadedObjects.join(', ')}`,
  );
  if (process.platform === 'openharmony' && mode === 'overrides') {
    const expected = realpathSync(join(packageRoot, nativeBinary)).replaceAll('\\', '/');
    const loadedReal = loadedObjects.map((file) => {
      try {
        return realpathSync(file).replaceAll('\\', '/');
      } catch {
        return file;
      }
    });
    assert.ok(
      loadedReal.includes(expected),
      `OpenHarmony loader did not load the packaged binding: ${loadedReal.join(', ')}`,
    );
  }

  const fixtureRoot = mkdtempSync(join(projectDir, '.webfont-port-'));
  try {
    const iconsDir = join(fixtureRoot, 'icons');
    mkdirSync(iconsDir, { recursive: true });
    const plusPath = join(iconsDir, 'plus.svg');
    const minusPath = join(iconsDir, 'minus.svg');
    const closePath = join(iconsDir, 'close.svg');
    const extraPath = join(iconsDir, 'extra.svg');
    writeFileSync(plusPath, svg('M4 11h16v2H4z'));
    writeFileSync(minusPath, svg('M4 4h16v16H4z'));
    writeFileSync(closePath, svg('M12 4l8 16H4z'));
    writeFileSync(extraPath, svg('M5 5h6v6H5zM13 13h6v6h-6z'));

    const defaultTypes = ['svg', 'ttf', 'eot', 'woff', 'woff2'];
    const outDir = join(fixtureRoot, 'ordinary');
    const cssContexts = [];
    const htmlContexts = [];
    const result = await api.generateWebfonts({
      files: [plusPath, minusPath, closePath],
      dest: outDir,
      fontName: 'port-icons',
      types: defaultTypes,
      css: true,
      html: true,
      ts: true,
      templateOptions: { classPrefix: 'port-', baseSelector: '.port' },
      rename(path) {
        return basename(path, '.svg');
      },
      cssContext(context) {
        cssContexts.push({
          fontName: context.fontName,
          codepoints: { ...context.codepoints },
          classPrefix: context.classPrefix,
        });
        context.portMarker = 'css-ok';
      },
      htmlContext(context) {
        htmlContexts.push({ fontName: context.fontName, names: [...context.names] });
        context.portMarker = 'html-ok';
      },
    });

    assert.equal(result.svg.includes('<font'), true);
    assert.equal(Buffer.from(result.ttf.subarray(0, 4)).toString('hex'), '00010000');
    assert.ok(result.eot.length > 100);
    assert.equal(Buffer.from(result.woff.subarray(0, 4)).toString('latin1'), 'wOFF');
    assert.equal(Buffer.from(result.woff2.subarray(0, 4)).toString('latin1'), 'wOF2');

    assert.equal(cssContexts.length, 1);
    assert.equal(cssContexts[0].fontName, 'port-icons');
    assert.deepEqual(cssContexts[0].codepoints, { plus: 'f101', minus: 'f102', close: 'f103' });
    assert.equal(cssContexts[0].classPrefix, 'port-');
    assert.equal(htmlContexts.length, 1);
    assert.equal(htmlContexts[0].fontName, 'port-icons');
    assert.deepEqual(htmlContexts[0].names, ['plus', 'minus', 'close']);

    const expectedFiles = [
      'port-icons.css',
      'port-icons.eot',
      'port-icons.html',
      'port-icons.svg',
      'port-icons.ts',
      'port-icons.ttf',
      'port-icons.woff',
      'port-icons.woff2',
    ];
    assert.deepEqual(readdirSync(outDir).sort(), expectedFiles);
    assert.deepEqual(readFileSync(join(outDir, 'port-icons.ttf')), Buffer.from(result.ttf));
    assert.deepEqual(readFileSync(join(outDir, 'port-icons.woff2')), Buffer.from(result.woff2));
    assert.equal(readFileSync(join(outDir, 'port-icons.svg'), 'utf8'), result.svg);
    assert.equal(readFileSync(join(outDir, 'port-icons.css'), 'utf8'), result.generateCss());
    assert.equal(readFileSync(join(outDir, 'port-icons.html'), 'utf8'), result.generateHtml());
    assert.equal(readFileSync(join(outDir, 'port-icons.ts'), 'utf8'), result.generateTs());

    const css = result.generateCss();
    assert.match(css, /@font-face/);
    assert.ok(css.includes('font-family: "port-icons"'));
    assert.ok(css.includes('.port-plus:before'));
    assert.ok(css.includes('.port-minus:before'));
    assert.ok(css.includes('.port-close:before'));
    assert.ok(css.includes('content: "\\f101";'));
    assert.ok(result.generateCss({ woff2: '/custom/font.woff2' }).includes('/custom/font.woff2'));
    assert.ok(result.generateHtml({ woff2: '/custom/font.woff2' }).includes('/custom/font.woff2'));
    const html = result.generateHtml();
    assert.ok(html.includes('port-icons'));
    assert.ok(html.includes('port-plus'));
    const ts = result.generateTs();
    assert.ok(ts.includes('export const iconBaseSelector = ".port" as const;'));
    assert.ok(ts.includes('export const iconClassPrefix = "port-" as const;'));
    assert.ok(ts.includes('"plus"'));
    assert.ok(ts.includes('"minus"'));
    assert.ok(ts.includes('"close"'));
    assert.ok(ts.includes('export type IconName = (typeof icons)[number];'));

    const woff2Only = await api.generateWebfonts({
      files: [plusPath],
      dest: join(fixtureRoot, 'woff2-only'),
      fontName: 'only-icons',
      types: ['woff2'],
      css: false,
      writeFiles: false,
    });
    assert.equal(woff2Only.eot, null);
    assert.equal(woff2Only.svg, null);
    assert.equal(woff2Only.ttf, null);
    assert.equal(woff2Only.woff, null);
    assert.ok(woff2Only.woff2 instanceof Uint8Array && woff2Only.woff2.length > 0);

    const explicitCodepoints = await api.generateWebfonts({
      files: [plusPath],
      dest: join(fixtureRoot, 'codepoints'),
      fontName: 'cp-icons',
      types: ['woff2'],
      writeFiles: false,
      codepoints: { plus: 0xE001 },
    });
    assert.ok(explicitCodepoints.generateCss().includes('content: "\\e001";'));

    await assert.rejects(
      api.generateWebfonts({ dest: join(fixtureRoot, 'invalid') }),
      /Either "options\.files" or "options\.variants" must be provided/,
    );
    await assert.rejects(
      api.generateWebfonts({ dest: join(fixtureRoot, 'invalid'), files: [plusPath], colorGlyphs: 'bad' }),
      /options\.colorGlyphs/,
    );
    await assert.rejects(
      api.generateWebfonts({ dest: join(fixtureRoot, 'invalid'), files: [plusPath], types: ['woff2'], order: ['eot'] }),
      /is not present in 'types'/,
    );

    const variantDir = join(fixtureRoot, 'variants');
    let variantContext = null;
    const variantResult = await api.generateWebfonts({
      dest: variantDir,
      fontName: 'variant-icons',
      types: ['ttf', 'woff', 'woff2'],
      css: true,
      html: true,
      ts: true,
      variantClassPrefix: 'w--',
      variants: [
        { name: 'light', weight: 300, default: true, files: [plusPath, minusPath] },
        { name: 'bold', weight: 700, files: [plusPath, closePath] },
      ],
      cssContext(context) {
        variantContext = {
          names: Array.isArray(context.variants) ? context.variants.map((variant) => variant.name) : null,
          prefix: context.variantClassPrefix,
          defaultWeight: context.defaultWeight,
        };
      },
    });
    assert.equal(variantResult.eot, null);
    assert.equal(variantResult.svg, null);
    assert.ok(variantResult.ttf instanceof Uint8Array && variantResult.woff instanceof Uint8Array);
    assert.ok(variantResult.woff2 instanceof Uint8Array && variantResult.woff2.length > 0);
    const variantCss = variantResult.generateCss();
    assert.equal((variantCss.match(/@font-face/g) ?? []).length, 2);
    assert.ok(variantCss.includes('font-weight: 300;'));
    assert.ok(variantCss.includes('font-weight: 700;'));
    assert.ok(variantCss.includes('.w--light'));
    assert.ok(variantCss.includes('.w--bold'));
    assert.ok(variantResult.generateHtml().includes('w--bold'));
    assert.deepEqual(variantContext, { names: ['light', 'bold'], prefix: 'w--', defaultWeight: 300 });
    assert.deepEqual(readdirSync(variantDir).sort(), [
      'variant-icons.css',
      'variant-icons.html',
      'variant-icons.ts',
      'variant-icons.ttf',
      'variant-icons.woff',
      'variant-icons.woff2',
    ]);

    const cacheDir = join(fixtureRoot, 'cache');
    mkdirSync(cacheDir, { recursive: true });
    const incremental = await api.generateWebfonts({
      files: [plusPath, minusPath],
      dest: join(fixtureRoot, 'incremental'),
      fontName: 'incremental-icons',
      types: ['woff2'],
      css: false,
      writeFiles: false,
      incremental: true,
      cacheLocation: cacheDir,
    });
    await incremental.flushCache();
    assert.equal(readdirSync(cacheDir).filter((name) => name.endsWith('.wfcache')).length, 1);
    const replacement = await incremental.regenerateAsync({ files: [plusPath, minusPath] });
    assert.deepEqual(Buffer.from(replacement.woff2), Buffer.from(incremental.woff2));
    const latest = await replacement.addAsync(extraPath);
    assert.ok(!Buffer.from(latest.woff2).equals(Buffer.from(replacement.woff2)));
    assert.match(latest.generateTs(), /"extra"/);
    await latest.flushCache();
    const marker = join(cacheDir, 'notes.txt');
    writeFileSync(marker, 'keep');
    const cleared = await api.clearCache(cacheDir);
    assert.equal(cleared.filesRemoved, 1);
    assert.ok(cleared.bytesRemoved > 0);
    assert.deepEqual(readdirSync(cacheDir), ['notes.txt']);
    assert.deepEqual(await api.clearCache(join(fixtureRoot, 'missing-cache')), { filesRemoved: 0, bytesRemoved: 0 });

    return {
      result: {
        formats: defaultTypes,
        icons: ['plus', 'minus', 'close'],
        css: true,
        html: true,
        ts: true,
        codepoints: true,
        validation: true,
        variants: true,
        missingGlyphPolicies: Object.values(api.MissingGlyphBehavior),
        incremental: true,
        cacheClear: true,
        templates: true,
      },
      assets: [],
    };
  } finally {
    rmSync(fixtureRoot, { recursive: true, force: true });
  }
}
