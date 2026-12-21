// @test-platforms: openharmony
// @test-platform-reason: This port ships a source-built OpenHarmony AArch64 addon with an Input Kit backend and built-in US layout; desktop consumers keep upstream's X11/Wayland/Windows/macOS sources.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, openSync, readFileSync, closeSync, readSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const upstream = 'native-keymap';
const portPackage = '@ohos-npm-ports/native-keymap';

function assertElfAarch64(file) {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', 'addon must be an ELF file');
  assert.equal(header[4], 2, 'addon must be a 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
}

export default function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.typings, 'index.d.ts');

  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.equal(pkg.scripts, undefined, 'build scripts must not be published');
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.deepEqual(pkg.files, [
      'index.js',
      'index.d.ts',
      'build/Release/keymapping.node',
      'License.txt',
      'README.md',
      'ThirdPartyNotices.txt',
    ]);
    for (const forbidden of ['binding.gyp', 'src', 'deps', 'node_modules']) {
      assert.equal(existsSync(join(packageDir, forbidden)), false, `${forbidden} must not be published`);
    }

    const addonPath = resolve(packageDir, 'build/Release/keymapping.node');
    assert.ok(existsSync(addonPath), `missing OpenHarmony addon: ${addonPath}`);
    const stat = lstatSync(addonPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony addon must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony addon must not be empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony addon must not be executable');
    assertElfAarch64(addonPath);
  }

  const keymap = requirePackage(upstream);
  for (const name of [
    'getKeyMap',
    'getCurrentKeyboardLayout',
    'onDidChangeKeyboardLayout',
    'isISOKeyboard',
    'getKeyboardBackends',
    'getKeyboardLayouts',
  ]) {
    assert.equal(typeof keymap[name], 'function', `missing export ${name}`);
  }

  if (mode !== 'overrides') {
    return { result: { name: pkg.name, version: pkg.version, exports: true }, assets: [] };
  }

  const mapping = keymap.getKeyMap();
  assert.equal(typeof mapping, 'object');
  assert.ok(mapping !== null && !Array.isArray(mapping));
  const addonPath = resolve(packageDir, 'build/Release/keymapping.node');
  const sharedObjects = process.report.getReport().sharedObjects.map((file) => resolve(file));
  assert.ok(
    sharedObjects.includes(addonPath),
    `upstream loader did not select the OpenHarmony addon: ${sharedObjects.join(', ')}`,
  );
  assert.deepEqual(mapping.KeyA, {
    value: 'a',
    withShift: 'A',
    withAltGr: 'a',
    withShiftAltGr: 'A',
    withLevel5: 'a',
    withLevel3Level5: 'a',
  });
  assert.deepEqual(mapping.KeyZ, {
    value: 'z',
    withShift: 'Z',
    withAltGr: 'z',
    withShiftAltGr: 'Z',
    withLevel5: 'z',
    withLevel3Level5: 'z',
  });
  assert.equal(mapping.Digit1.value, '1');
  assert.equal(mapping.Digit1.withShift, '!');
  assert.equal(mapping.Digit2.value, '2');
  assert.equal(mapping.Digit2.withShift, '@');
  assert.equal(mapping.Digit0.withShift, ')');
  assert.equal(mapping.Minus.value, '-');
  assert.equal(mapping.Minus.withShift, '_');
  assert.equal(mapping.Equal.value, '=');
  assert.equal(mapping.Equal.withShift, '+');
  assert.equal(mapping.BracketLeft.value, '[');
  assert.equal(mapping.BracketLeft.withShift, '{');
  assert.equal(mapping.BracketRight.value, ']');
  assert.equal(mapping.BracketRight.withShift, '}');
  assert.equal(mapping.Backslash.value, '\\');
  assert.equal(mapping.Backslash.withShift, '|');
  assert.equal(mapping.Semicolon.value, ';');
  assert.equal(mapping.Semicolon.withShift, ':');
  assert.equal(mapping.Quote.value, "'");
  assert.equal(mapping.Quote.withShift, '"');
  assert.equal(mapping.Backquote.value, '`');
  assert.equal(mapping.Backquote.withShift, '~');
  assert.equal(mapping.Comma.value, ',');
  assert.equal(mapping.Comma.withShift, '<');
  assert.equal(mapping.Period.value, '.');
  assert.equal(mapping.Period.withShift, '>');
  assert.equal(mapping.Slash.value, '/');
  assert.equal(mapping.Slash.withShift, '?');
  assert.equal(mapping.Space.value, ' ');
  assert.equal(mapping.Space.withShift, ' ');
  assert.equal(mapping.Enter.value, '\r');
  assert.equal(mapping.Tab.value, '\t');
  assert.equal(mapping.Escape.value, '\x1b');
  assert.equal(mapping.Backspace.value, '\b');
  assert.equal(mapping.NumpadAdd.value, '+');
  assert.equal(mapping.Numpad1.withShift, '1');
  assert.equal(Object.hasOwn(mapping, 'USB_RESERVED'), false, 'null DOM code entries must not be published');
  assert.equal(Object.hasOwn(mapping, 'Hyper'), false, 'non-USB entries without an XKB keycode must be skipped');
  for (const [code, entry] of Object.entries(mapping)) {
    for (const field of ['value', 'withShift', 'withAltGr', 'withShiftAltGr', 'withLevel5', 'withLevel3Level5']) {
      assert.equal(typeof entry[field], 'string', `${code}.${field} must be a string`);
    }
  }
  assert.deepEqual(keymap.getKeyMap('x11'), mapping);
  assert.deepEqual(keymap.getKeyMap('wayland'), mapping);

  const layout = keymap.getCurrentKeyboardLayout();
  assert.deepEqual(layout, {
    model: 'pc105',
    group: 0,
    layout: 'us',
    variant: '',
    options: '',
    rules: 'evdev',
  });
  assert.deepEqual(keymap.getCurrentKeyboardLayout('wayland'), layout);
  const layouts = keymap.getKeyboardLayouts();
  assert.equal(layouts.length, 1);
  assert.deepEqual(layouts[0].info, layout);
  assert.deepEqual(layouts[0].mapping, mapping);
  assert.equal(keymap.isISOKeyboard(), undefined);
  assert.equal(keymap.getKeyboardBackends(), undefined);

  const probe = run(
    process.execPath,
    [
      '-e',
      [
        'const keymap = require(process.env.NATIVE_KEYMAP_PACKAGE_DIR);',
        'const returned = keymap.onDidChangeKeyboardLayout(() => {});',
        "if (returned !== undefined) throw new Error('onDidChangeKeyboardLayout must return undefined');",
        "setTimeout(() => { console.log('registered'); process.exit(0); }, 150);",
      ].join('\n'),
    ],
    {
      cwd: projectDir,
      capture: true,
      timeout: 15000,
      env: { NATIVE_KEYMAP_PACKAGE_DIR: packageDir },
    },
  );
  assert.equal(probe.code, 0);
  assert.match(probe.stdout, /registered/);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      nativeAddonLoaded: true,
      layout: 'us',
      mappedKeys: Object.keys(mapping).length,
      keyPairs: ['KeyA', 'Digit1', 'Minus', 'BracketLeft', 'Quote', 'Slash'],
      layouts: layouts.length,
      hotplugRegistration: true,
    },
    assets: [],
  };
}
