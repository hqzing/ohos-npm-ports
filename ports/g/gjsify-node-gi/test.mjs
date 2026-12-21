// @test-platforms: openharmony
// @test-platform-reason: Functional verification exercises the source-built OpenHarmony arm64 addon and its bundled GObject-Introspection/GLib/Cairo runtime; desktop packages keep upstream prebuilds whose host GI stack is not installed in the generic CI runner.
import assert from 'node:assert/strict';
import { closeSync, lstatSync, openSync, readFileSync, readSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@gjsify/node-gi';
const portPackage = '@ohos-npm-ports/gjsify-node-gi';
const requiredLibraries = [
  'libgirepository-2.0.so.0',
  'libglib-2.0.so.0',
  'libgio-2.0.so.0',
  'libgobject-2.0.so.0',
  'libcairo.so.2',
  'libintl.so.8',
];
const requiredTypelibs = [
  'GLib-2.0.typelib',
  'GObject-2.0.typelib',
  'Gio-2.0.typelib',
  'GModule-2.0.typelib',
  'GLibUnix-2.0.typelib',
  'GioUnix-2.0.typelib',
  'GIRepository-2.0.typelib',
  'GIRepository-3.0.typelib',
  'cairo-1.0.typelib',
];

function assertRegularFile(file) {
  const stat = lstatSync(file);
  assert.equal(stat.isFile(), true, `${file} must be a regular file`);
  assert.equal(stat.isSymbolicLink(), false, `${file} must not be a symbolic link`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
}

function assertAarch64Elf(file) {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', `${file} must be ELF`);
  assert.equal(header[4], 2, `${file} must be 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

function assertNoSymlinks(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    assert.equal(entry.isSymbolicLink(), false, `unexpected symlink: ${path}`);
    if (entry.isDirectory()) assertNoSymlinks(path);
    else assert.equal(entry.isFile(), true, `unexpected non-regular entry: ${path}`);
  }
}

export default async function test({ importPackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.scripts?.install, 'node scripts/install.mjs');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds'));
  assert.ok(pkg.gjsify?.platforms?.includes('openharmony-arm64'));

  const nativeDir = join(packageDir, 'prebuilds', 'openharmony-arm64');
  const bundleDir = join(nativeDir, 'gtk');
  const libDir = join(bundleDir, 'lib');
  const typelibDir = join(bundleDir, 'girepository-1.0');
  const addon = join(nativeDir, 'node_gi.node');

  assertNoSymlinks(join(packageDir, 'prebuilds'));
  assertRegularFile(addon);
  assertAarch64Elf(addon);
  for (const library of requiredLibraries) {
    const file = join(libDir, library);
    assertRegularFile(file);
    assertAarch64Elf(file);
  }
  for (const typelib of requiredTypelibs) {
    assertRegularFile(join(typelibDir, typelib));
  }

  const gtkRuntime = await import(pathToFileURL(join(packageDir, 'gtk-runtime.js')).href);
  const bundle = gtkRuntime.resolveGtkRuntimeBundle();
  assert.equal(bundle?.dir, bundleDir);
  assert.equal(bundle?.libDir, libDir);
  assert.equal(bundle?.typelibDir, typelibDir);
  assert.equal(gtkRuntime.gtkSource(), 'bundle');

  const nodeGi = await importPackage(upstream);
  assert.equal(nodeGi.isNodeRuntime, true);
  assert.equal(typeof nodeGi.requireNamespace, 'function');
  assert.equal(typeof nodeGi.prependSearchPath, 'function');

  const giModule = await importPackage(`${upstream}/gi`);
  const { requireGi } = giModule;
  assert.equal(giModule.default, requireGi);

  const GLib = requireGi('GLib', '2.0');
  assert.equal(GLib.MAJOR_VERSION, 2);
  assert.ok(GLib.MINOR_VERSION >= 80, `expected GLib >= 2.80, got ${GLib.MAJOR_VERSION}.${GLib.MINOR_VERSION}`);
  assert.equal(typeof GLib.get_host_name(), 'string');
  assert.ok(GLib.get_host_name().length > 0);
  const variant = GLib.Variant.new_string('openharmony-gi');
  assert.deepEqual(variant.get_string(), ['openharmony-gi', 14]);
  assert.equal(variant.get_type_string(), 's');

  const GObject = requireGi('GObject', '2.0');
  const object = new GObject.Object();
  assert.equal(GObject.type_name(object.constructor.$gtype), 'GObject');

  const Gio = requireGi('Gio', '2.0');
  assert.equal(Gio.BusType.SESSION, 2);
  const action = new Gio.SimpleAction({ name: 'greet', enabled: true });
  assert.equal(action.name, 'greet');
  assert.equal(action.get_name(), 'greet');
  action.enabled = false;
  assert.equal(action.enabled, false);
  const cancellable = new Gio.Cancellable();
  let cancelled = 0;
  cancellable.connect_after('cancelled', () => {
    cancelled += 1;
  });
  cancellable.cancel();
  assert.equal(cancelled, 1);
  assert.equal(cancellable.is_cancelled(), true);
  const file = Gio.File.new_for_path('/tmp/gjsify-node-gi-port.txt');
  assert.equal(file.get_path(), '/tmp/gjsify-node-gi-port.txt');
  assert.equal(file.get_uri(), 'file:///tmp/gjsify-node-gi-port.txt');
  assert.equal(file.get_basename(), 'gjsify-node-gi-port.txt');

  const cairoModule = await importPackage(`${upstream}/cairo`);
  const cairo = cairoModule.default;
  assert.equal(cairo.Format.ARGB32, 0);
  const surface = new cairoModule.ImageSurface(cairoModule.Format.ARGB32, 4, 4);
  assert.equal(surface.getWidth(), 4);
  assert.equal(surface.getHeight(), 4);
  const context = new cairoModule.Context(surface);
  context.setSourceRGB(0.25, 0.5, 0.75);
  context.paint();
  assert.equal(surface.status(), 0);
  const pixels = surface.getData();
  assert.equal(pixels.length, 4 * 4 * 4);
  assert.deepEqual([...pixels.slice(0, 4)], [191, 128, 64, 255]);

  const loop = new GLib.MainLoop(null, false);
  let ticks = 0;
  const sourceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 5, () => {
    ticks += 1;
    loop.quit();
    return GLib.SOURCE_REMOVE;
  });
  assert.ok(sourceId > 0);
  const guard = setTimeout(() => loop.quit(), 5000);
  try {
    loop.run();
  } finally {
    clearTimeout(guard);
  }
  assert.equal(ticks, 1);

  const maps = readFileSync('/proc/self/maps', 'utf8');
  assert.ok(maps.includes(addon), 'loader did not select the installed OpenHarmony prebuild');
  for (const library of requiredLibraries) {
    assert.ok(maps.includes(join(libDir, library)), `bundled library was not loaded: ${library}`);
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      bundledRuntime: true,
      glib: true,
      variant: true,
      gio: true,
      signals: true,
      cairo: true,
      mainLoop: true,
    },
    assets: [],
  };
}
