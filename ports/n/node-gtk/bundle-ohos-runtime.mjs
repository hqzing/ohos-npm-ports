import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const [addon, libraryDirectory, typelibDirectory, brewPrefix, llvmBin] = process.argv.slice(2);
if (!addon || !libraryDirectory || !typelibDirectory || !brewPrefix || !llvmBin) {
  throw new Error(
    'usage: bundle-ohos-runtime.mjs <addon> <library-dir> <typelib-dir> <brew-prefix> <llvm-bin>',
  );
}
const readelf = join(llvmBin, 'llvm-readelf');

const systemLibraries = new Set([
  'libc.so',
  'libm.so',
  'libdl.so',
  'libpthread.so',
  'librt.so',
  'libc++_shared.so',
  'libc++abi.so',
]);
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
const extraRoots = ['libgio-2.0.so.0', 'libgmodule-2.0.so.0'];
const resolved = new Map();

function neededLibraries(file) {
  const output = execFileSync(readelf, ['-d', file], { encoding: 'utf8' });
  return [...output.matchAll(/\(NEEDED\).*\[(.+)\]/g)].map((match) => match[1]);
}

function findLibrary(name) {
  if (resolved.has(name)) return resolved.get(name);
  const linked = join(brewPrefix, 'lib', name);
  if (existsSync(linked)) {
    const real = realpathSync(linked);
    resolved.set(name, real);
    return real;
  }
  const optDirectory = join(brewPrefix, 'opt');
  for (const formula of readdirSync(optDirectory)) {
    const directory = join(optDirectory, formula, 'lib');
    if (!existsSync(directory)) continue;
    for (const entry of readdirSync(directory)) {
      const candidate = join(directory, entry);
      if (!entry.includes('.so') || !existsSync(candidate)) continue;
      const real = realpathSync(candidate);
      let output;
      try {
        output = execFileSync(readelf, ['-d', real], { encoding: 'utf8' });
      } catch {
        continue;
      }
      const match = output.match(/\(SONAME\).*\[(.+)\]/);
      if (match && !resolved.has(match[1])) resolved.set(match[1], real);
    }
    if (resolved.has(name)) return resolved.get(name);
  }
  return null;
}

rmSync(libraryDirectory, { recursive: true, force: true });
rmSync(typelibDirectory, { recursive: true, force: true });
mkdirSync(libraryDirectory, { recursive: true });
mkdirSync(typelibDirectory, { recursive: true });

const pending = [addon];
const copied = new Set();
for (const root of extraRoots) {
  const source = findLibrary(root);
  if (!source) throw new Error(`Unable to locate required OpenHarmony library: ${root}`);
  copyFileSync(source, join(libraryDirectory, root));
  copied.add(root);
  pending.push(join(libraryDirectory, root));
}
while (pending.length > 0) {
  const file = pending.shift();
  for (const name of neededLibraries(file)) {
    if (systemLibraries.has(name) || copied.has(name)) continue;
    const source = findLibrary(name);
    if (!source) throw new Error(`Unable to locate OpenHarmony shared library: ${name}`);
    const target = join(libraryDirectory, name);
    copyFileSync(source, target);
    copied.add(name);
    pending.push(target);
  }
}

const sourceTypelibs = join(brewPrefix, 'lib', 'girepository-1.0');
for (const name of requiredTypelibs) {
  const source = join(sourceTypelibs, name);
  if (!existsSync(source)) throw new Error(`Unable to locate OpenHarmony typelib: ${name}`);
  copyFileSync(realpathSync(source), join(typelibDirectory, name));
}

// Harmonybrew's libgirepository prepends its compiled system library directory
// on the first typelib lookup. Build a tiny probe typelib whose shared library
// is an absolute path to the running executable so the addon can trigger that
// one-time initialization and then prepend its own bundled library directory.
const probeGir = join(typelibDirectory, 'NodeGtkRuntimeProbe-1.0.gir');
const probeTypelib = join(dirname(libraryDirectory), 'node-gtk-probe.typelib');
const gir = `<?xml version="1.0"?>
<repository version="1.2" xmlns="http://www.gtk.org/introspection/core/1.0">
  <namespace name="NodeGtkRuntimeProbe" version="1.0" shared-library="/proc/self/exe">
    <function name="probe" c:identifier="node_gtk_runtime_probe_symbol" introspectable="0">
      <return-value transfer-ownership="none">
        <type name="none" c:type="void"/>
      </return-value>
    </function>
  </namespace>
</repository>
`;
writeFileSync(probeGir, gir);
try {
  execFileSync(join(brewPrefix, 'bin', 'g-ir-compiler'), [probeGir, '-o', probeTypelib], { stdio: 'pipe' });
} finally {
  rmSync(probeGir, { force: true });
}

console.log(`Bundled ${copied.size} OpenHarmony shared libraries and ${requiredTypelibs.length} typelibs`);
