import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';

const upstream = 'java-bridge';
const portPackage = '@ohos-npm-ports/java-bridge';
const nativeBinary = 'dist/java.openharmony-arm64.node';
const jdkCacheName = 'npm-ports-jdk17-ohos-17.0.21.1_1';
const jdkUrl =
  'https://harmonybrew.atomgit.com/bottles/openjdk%4017-17.0.21.1_1.arm64_ohos.bottle.1.tar.gz';
const jdkSha256 = '67e830f95f2ac8062fadee71bf43f9f1dedd0ac7e8a0553d92120e8f6dc69450';

function assertArm64Elf(file) {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, 'binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
}

function isJavaHome(home) {
  return (
    Boolean(home) &&
    existsSync(join(home, 'bin', 'java')) &&
    existsSync(join(home, 'lib', 'server', 'libjvm.so'))
  );
}

async function fileSha256(file) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

async function ensureJavaHome(run) {
  const brewPrefix = process.env.HOMEBREW_PREFIX || '/storage/Users/currentUser/.harmonybrew';
  for (const candidate of [
    process.env.JAVA_HOME,
    process.env.JDK_HOME,
    join(brewPrefix, 'opt', 'openjdk@17', 'libexec'),
    join(tmpdir(), jdkCacheName),
  ]) {
    if (isJavaHome(candidate)) return candidate;
  }

  const cacheBase =
    process.env.NPM_PORTS_CACHE_DIR ||
    join(process.env.XDG_CACHE_HOME || join(process.env.HOME || tmpdir(), '.cache'), 'npm-ports');
  const downloadDir = join(cacheBase, 'downloads');
  const archive = join(downloadDir, jdkSha256);
  if (!existsSync(archive) || (await fileSha256(archive)) !== jdkSha256) {
    mkdirSync(downloadDir, { recursive: true });
    const temporary = `${archive}.tmp.${process.pid}`;
    rmSync(temporary, { force: true });
    run('curl', ['-fsSL', '--retry', '4', '--retry-all-errors', jdkUrl, '-o', temporary], {
      capture: true,
    });
    if ((await fileSha256(temporary)) !== jdkSha256) {
      rmSync(temporary, { force: true });
      throw new Error('OpenHarmony OpenJDK bottle SHA-256 mismatch');
    }
    renameSync(temporary, archive);
  }

  const extractRoot = mkdtempSync(join(tmpdir(), 'npm-ports-jdk-extract-'));
  const extracted = join(extractRoot, 'jdk');
  mkdirSync(extracted);
  try {
    run(
      'tar',
      ['-xzf', archive, '-C', extracted, '--strip-components=3', '--wildcards', '*/libexec/*'],
      { capture: true },
    );
    const target = join(tmpdir(), jdkCacheName);
    if (isJavaHome(target)) {
      return target;
    }
    try {
      renameSync(extracted, target);
    } catch (error) {
      if (!isJavaHome(target)) throw error;
    }
    return target;
  } finally {
    rmSync(extractRoot, { recursive: true, force: true });
  }
}

async function collectJavaLine(java, emit, expected) {
  let redirect;
  let timer;
  try {
    await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('stdout redirect callback timed out')), 10000);
      redirect = java.stdout.enableRedirect(
        (error, line) => {
          if (error) {
            reject(error);
          } else if (line === expected) {
            resolve();
          }
        },
        (error) => {
          if (error) reject(error);
        },
      );
      emit(java.importClass('java.lang.System'));
    });
  } finally {
    clearTimeout(timer);
    if (redirect) redirect.reset();
  }
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  resolvePackage,
  run,
}) {
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, expectedVersion);
  const packageRoot = dirname(manifestPath);
  const isOpenHarmony = process.platform === 'openharmony';

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary));
    assert.equal(pkg.scripts, undefined, 'build scripts must be removed from the published package');
    const optional = Object.entries(pkg.optionalDependencies ?? {});
    assert.equal(optional.length, 7, 'upstream desktop platform packages must be preserved');
    for (const [name, range] of optional) {
      assert.equal(range, version, `optionalDependencies["${name}"] must keep the upstream version`);
    }
    const loader = readFileSync(join(packageRoot, 'dist', 'index.prod.min.js'), 'utf8');
    assert.ok(loader.includes('case"openharmony"'), 'loader must dispatch OpenHarmony');
    assert.ok(loader.includes('java.openharmony-arm64.node'), 'loader must reference the packaged binding');
  }

  if (isOpenHarmony) {
    const javaHome = await ensureJavaHome(run);
    process.env.JAVA_HOME = javaHome;
    process.env.PATH = `${join(javaHome, 'bin')}${delimiter}${process.env.PATH ?? ''}`;
  }

  const java = requirePackage(upstream);
  for (const name of [
    'ensureJvm',
    'importClass',
    'importClassAsync',
    'appendClasspath',
    'getJavaVersion',
    'getJavaVersionSync',
    'getJavaLibPath',
    'newProxy',
    'isInstanceOf',
    'clearClassProxies',
    'clearDaemonProxies',
    'getClassLoader',
    'setClassLoader',
    'deleteObject',
  ]) {
    assert.equal(typeof java[name], 'function', `missing exported function ${name}`);
  }
  assert.equal(typeof java.JavaVersion, 'object');
  assert.equal(typeof java.config, 'object');
  assert.equal(typeof java.stdout, 'object');
  assert.equal(typeof java.classpath, 'object');

  if (!isOpenHarmony) {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(loaded.some((file) => file.includes('java')), 'native binding was not loaded');
    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        platform: process.platform,
        arch: process.arch,
        nativeLoaded: true,
      },
      assets: [],
    };
  }

  assert.ok(process.arch === 'arm64', 'OpenHarmony verification requires arm64');
  const binaryPath = join(packageRoot, ...nativeBinary.split('/'));
  assert.ok(existsSync(binaryPath), 'installed package is missing the OpenHarmony binding');
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  assertArm64Elf(binaryPath);

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedBinding = Object.keys(projectRequire.cache).find(
    (file) => file.endsWith('.node') && file.includes('java'),
  );
  assert.ok(loadedBinding, 'native binding was not loaded');
  assert.equal(loadedBinding, binaryPath, 'loader did not select the packaged OpenHarmony binding');

  const jvmLibrary = java.getJavaLibPath();
  assert.equal(jvmLibrary, join(process.env.JAVA_HOME, 'lib', 'server', 'libjvm.so'));
  assert.equal(java.ensureJvm(), true);
  assert.equal(java.ensureJvm(), false);
  const javaVersion = java.getJavaVersionSync();
  assert.match(javaVersion, /^\d+\./);
  assert.equal(await java.getJavaVersion(), javaVersion);

  const javaBridgeJar = join(packageRoot, 'dist', 'JavaBridge.jar');
  java.appendClasspath(javaBridgeJar);
  assert.ok(java.classpath.get().includes(javaBridgeJar));

  const System = java.importClass('java.lang.System');
  assert.equal(System.getPropertySync('java.version'), javaVersion);
  assert.equal(typeof java.getClassLoader(), 'object');

  const Integer = java.importClass('java.lang.Integer');
  assert.equal(Integer.parseIntSync('42'), 42);
  assert.equal(await Integer.parseInt('123'), 123);
  assert.throws(
    () => Integer.parseIntSync('not-a-number'),
    /NumberFormatException|For input string/,
  );

  const ArrayList = java.importClass('java.util.ArrayList');
  const list = new ArrayList();
  assert.equal(list.isEmptySync(), true);
  list.addSync('alpha');
  list.addSync('beta');
  assert.equal(list.sizeSync(), 2);
  assert.equal(list.getSync(1), 'beta');
  assert.equal(await list.size(), 2);
  assert.equal(await list.get(0), 'alpha');
  assert.equal(list.toStringSync(), '[alpha, beta]');

  const JString = java.importClass('java.lang.String');
  const str = new JString('OpenHarmony Bridge');
  assert.equal(str.lengthSync(), 18);
  assert.equal(str.toUpperCaseSync(), 'OPENHARMONY BRIDGE');
  assert.deepEqual(str.splitSync(' '), ['OpenHarmony', 'Bridge']);
  assert.equal(str.containsSync('Harmony'), true);
  assert.equal(await str.contains('Bridge'), true);
  assert.equal(str.instanceOf('java.lang.CharSequence'), true);
  assert.equal(java.isInstanceOf(str, 'java.lang.String'), true);
  const asyncString = await JString.newInstanceAsync('async text');
  assert.equal(asyncString.toStringSync(), 'async text');

  const JLong = java.importClass('java.lang.Long');
  const longValue = new JLong('12000');
  assert.equal(longValue.longValueSync(), 12000n);

  const Thread = java.importClass('java.lang.Thread');
  let runnableCalls = 0;
  const runnable = java.newProxy('java.lang.Runnable', {
    run: () => {
      runnableCalls += 1;
    },
  });
  const thread = new Thread(runnable);
  await thread.start();
  await thread.join();
  assert.equal(runnableCalls, 1);
  runnable.reset();
  assert.throws(() => runnable.reset());

  const transform = java.newProxy('java.util.function.Function', {
    apply: async (value) => value.toUpperCase(),
  });
  assert.equal(await str.transform(transform), 'OPENHARMONY BRIDGE');
  transform.reset();

  const redirectedLine = 'openharmony-stdout';
  await collectJavaLine(
    java,
    (system) => {
      system.out.printlnSync(redirectedLine);
      system.out.flushSync();
    },
    redirectedLine,
  );

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      platform: process.platform,
      arch: process.arch,
      javaVersion,
      parsedSync: 42,
      parsedAsync: 123,
      listSize: list.sizeSync(),
      listFirst: list.getSync(0),
      stringUpper: str.toUpperCaseSync(),
      stringLength: str.lengthSync(),
      longValue: longValue.longValueSync().toString(),
      runnableCalls,
      proxyTransform: 'OPENHARMONY BRIDGE',
      stdoutRedirect: redirectedLine,
    },
    assets: [],
  };
}
