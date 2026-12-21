// @test-platforms: openharmony
// @test-platform-reason: Functional verification exercises the source-built OpenHarmony arm64 addon and its bundled GObject-Introspection/GLib/Cairo runtime; desktop packages keep upstream prebuilds and system GI stacks.
import assert from 'node:assert/strict';
import {
  closeSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'node-gtk';
const portPackage = '@ohos-npm-ports/node-gtk';
const requiredLibraries = [
  'libgirepository-1.0.so.1',
  'libglib-2.0.so.0',
  'libgobject-2.0.so.0',
  'libgio-2.0.so.0',
  'libgmodule-2.0.so.0',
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
  'cairo-1.0.typelib',
];

function assertRegularFile(file) {
  const stat = lstatSync(file);
  assert.equal(stat.isFile(), true, `${file} must be a regular file`);
  assert.equal(stat.isSymbolicLink(), false, `${file} must not be a symbolic link`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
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

export default async function test({
  requirePackage,
  importPackage,
  resolvePackage,
  run,
  mode,
  version,
  revision,
  projectDir,
}) {
  const overridden = mode === 'overrides';
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, overridden ? portPackage : upstream);
  assert.equal(pkg.version, overridden ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'lib/index.js');
  assert.equal(pkg.gypfile, false);
  assert.equal(pkg.scripts?.install, undefined, 'install script must be removed');
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('lib'));
  assert.ok(!pkg.files.some((entry) => entry.startsWith('!')), 'published files must not exclude native bindings');

  const nativeDir = join(packageDir, 'lib', 'binding', `node-v${process.versions.modules}-openharmony-arm64`);
  const libDir = join(nativeDir, 'lib');
  const typelibDir = join(nativeDir, 'girepository-1.0');
  const addon = join(nativeDir, 'node_gtk.node');
  assertNoSymlinks(nativeDir);
  assertRegularFile(addon);
  assertAarch64Elf(addon);
  for (const library of requiredLibraries) {
    const file = join(libDir, library);
    assertRegularFile(file);
    assertAarch64Elf(file);
  }
  for (const typelib of requiredTypelibs) assertRegularFile(join(typelibDir, typelib));
  assertRegularFile(join(nativeDir, 'node-gtk-probe.typelib'));

  const gi = requirePackage(upstream);
  for (const name of [
    'require',
    'isLoaded',
    'prependSearchPath',
    'prependLibraryPath',
    'listAvailableModules',
    'registerClass',
    'getGType',
  ]) {
    assert.equal(typeof gi[name], 'function', `missing node-gtk API: ${name}`);
  }
  assert.equal(typeof gi.System, 'object');
  const esm = await importPackage(upstream);
  assert.equal(esm.default, gi);
  const esmFacade = await importPackage(`${upstream}/lib/index.mjs`);
  assert.equal(esmFacade.default, gi);
  assert.equal(typeof esmFacade.require, 'function');
  assert.equal(typeof esmFacade.registerClass, 'function');
  assert.equal(esmFacade.require, gi.require);

  const GLib = gi.require('GLib', '2.0');
  assert.equal(GLib.MAJOR_VERSION, 2);
  assert.ok(GLib.MINOR_VERSION >= 80, `expected GLib >= 2.80, got ${GLib.MAJOR_VERSION}.${GLib.MINOR_VERSION}`);
  const hostName = GLib.getHostName();
  assert.equal(typeof hostName, 'string');
  assert.ok(hostName.length > 0);
  const variant = GLib.Variant.newString('openharmony-node-gtk');
  assert.equal(variant.getTypeString(), 's');
  assert.deepEqual(variant.getString(), ['openharmony-node-gtk', BigInt('openharmony-node-gtk'.length)]);

  const GObject = gi.require('GObject', '2.0');
  const object = new GObject.Object();
  assert.equal(GObject.typeName(gi.getGType(object)), 'GObject');

  const Gio = gi.require('Gio', '2.0');
  assert.equal(Gio.BusType.SESSION, 2);
  const action = new Gio.SimpleAction({ name: 'greet', enabled: true });
  assert.equal(action.name, 'greet');
  assert.equal(action.getEnabled(), true);
  let notifications = 0;
  action.on('notify::enabled', () => { notifications += 1; });
  action.setProperty('enabled', false);
  assert.equal(action.enabled, false);
  assert.equal(notifications, 1);
  action.enabled = true;
  assert.equal(notifications, 2);
  const file = Gio.File.newForPath(join(projectDir, 'node-gtk-port.txt'));
  assert.equal(file.getBasename(), 'node-gtk-port.txt');
  assert.equal(file.getUri().startsWith('file://'), true);
  const cancellable = new Gio.Cancellable();
  assert.equal(cancellable.isCancelled(), false);
  cancellable.cancel();
  assert.equal(cancellable.isCancelled(), true);

  const Cairo = gi.require('cairo', '1.0');
  assert.equal(Cairo.Format.ARGB32, 0);
  const temporary = mkdtempSync(join(projectDir, '.node-gtk-test-'));
  try {
    const surface = new Cairo.ImageSurface(Cairo.Format.ARGB32, 4, 4);
    assert.equal(surface.getWidth(), 4);
    assert.equal(surface.getHeight(), 4);
    assert.equal(surface.getStride(), 16);
    const context = new Cairo.Context(surface);
    context.setSourceRgb(0.25, 0.5, 0.75);
    context.paint();
    surface.flush();
    assert.equal(surface.status(), 0);
    const pngPath = join(temporary, 'node-gtk.png');
    assert.equal(surface.writeToPng(pngPath), 0);
    const png = readFileSync(pngPath);
    assert.ok(png.length > 8);
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
  const matrix = Cairo.Matrix.initTranslate(3, 4);
  const point = matrix.transformPoint(1, 1);
  assert.equal(point.x, 4);
  assert.equal(point.y, 5);
  const region = new Cairo.Region();
  assert.equal(region.isEmpty(), true);

  const ticks = await new Promise((resolve, reject) => {
    const loop = new GLib.MainLoop(null, false);
    const guard = setTimeout(() => {
      loop.quit();
      reject(new Error('GLib main loop timed out'));
    }, 5000);
    GLib.timeoutAdd(GLib.PRIORITY_DEFAULT, 5, () => {
      clearTimeout(guard);
      loop.quit();
      resolve(1);
      return GLib.SOURCE_REMOVE;
    });
    loop.run();
  });
  assert.equal(ticks, 1);

  const modules = await gi.listAvailableModules();
  for (const name of ['GLib', 'GObject', 'Gio', 'GIRepository', 'cairo']) {
    assert.ok(modules.some((module) => module.name === name), `available modules must include ${name}`);
  }

  const binPath = join(packageDir, 'bin', 'node-gtk.js');
  const cli = run(process.execPath, [binPath, 'list', '--json'], { cwd: projectDir, capture: true });
  assert.equal(cli.code, 0);
  const listed = JSON.parse(cli.stdout);
  assert.ok(listed.some((entry) => entry.name === 'GLib' && entry.versions.includes('2.0')));
  assert.ok(listed.some((entry) => entry.name === 'Gio'));

  const maps = readFileSync('/proc/self/maps', 'utf8');
  assert.ok(maps.includes(addon), 'loader did not select the installed OpenHarmony addon');
  for (const library of requiredLibraries) {
    assert.ok(maps.includes(join(libDir, library)), `bundled library was not loaded: ${library}`);
  }
  for (const line of maps.split('\n')) {
    if (line.includes('libgirepository-1.0.so.1')) {
      assert.ok(
        line.includes(join(libDir, 'libgirepository-1.0.so.1')),
        `system libgirepository was loaded instead of the bundled copy: ${line}`,
      );
    }
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      bundledRuntime: true,
      glib: true,
      variant: true,
      gobject: true,
      signals: true,
      gio: true,
      cairo: true,
      mainLoop: true,
      modules: true,
      cli: true,
    },
    assets: [],
  };
}
