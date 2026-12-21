// @test-platforms: openharmony
// @test-platform-reason: This port ships an OpenHarmony AArch64 JNI binding built against the OpenHarmony OpenJDK 17 runtime; desktop consumers keep the upstream package.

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
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';

const upstream = 'java';
const portPackage = '@ohos-npm-ports/java';
const bindingRel = 'build/Release/nodejavabridge_bindings.node';
const jdkCacheName = 'npm-ports-jdk17-ohos-17.0.21.1_1';
const jdkUrl =
  'https://harmonybrew.atomgit.com/bottles/openjdk%4017-17.0.21.1_1.arm64_ohos.bottle.1.tar.gz';
const jdkSha256 = '67e830f95f2ac8062fadee71bf43f9f1dedd0ac7e8a0553d92120e8f6dc69450';
const fixtureSource = `public class PortFixture {
  public static int counter = 5;

  public static String join(String separator, String... values) {
    return String.join(separator, values);
  }

  public static int fail(String message) {
    throw new IllegalArgumentException(message);
  }
}
`;

function assertArm64Elf(file) {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
}

function isJavaHome(home) {
  return (
    Boolean(home) &&
    existsSync(join(home, 'bin', 'java')) &&
    existsSync(join(home, 'bin', 'javac')) &&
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

async function waitForThread(thread) {
  await new Promise((resolveWait, rejectWait) => {
    const deadline = Date.now() + 10000;
    const timer = setInterval(() => {
      if (!thread.isAliveSync()) {
        clearInterval(timer);
        resolveWait();
      } else if (Date.now() >= deadline) {
        clearInterval(timer);
        rejectWait(new Error('Java proxy thread did not finish in time'));
      }
    }, 20);
  });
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

  if (mode === 'overrides') {
    assert.equal(pkg.main, './index.js');
    assert.equal(pkg.types, './java.d.ts');
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(bindingRel));
    for (const entry of ['index.js', 'src-node', 'src-java', 'java.d.ts']) {
      assert.ok(pkg.files.includes(entry), `published files must include ${entry}`);
    }
    assert.equal(pkg.scripts, undefined, 'install scripts must be removed from the published package');
    assert.deepEqual(Object.keys(pkg.dependencies ?? {}), [], 'runtime dependencies must not be installed');
    assert.equal(existsSync(join(packageRoot, 'binding.gyp')), false, 'source build files must not be published');
    assert.equal(existsSync(join(packageRoot, 'src-cpp')), false, 'C++ sources must not be published');
    for (const installed of [
      'src-node/nodeJavaBridge.js',
      'src-java/commons-lang3-node-java.jar',
      'src-java/node/NodeDynamicProxyClass.class',
    ]) {
      assert.ok(existsSync(join(packageRoot, ...installed.split('/'))), `missing installed file: ${installed}`);
    }
    const bindingPath = join(packageRoot, ...bindingRel.split('/'));
    assert.ok(existsSync(bindingPath), 'installed package is missing the OpenHarmony binding');
    const stat = lstatSync(bindingPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    assertArm64Elf(bindingPath);
  }

  const javaHome = await ensureJavaHome(run);
  process.env.JAVA_HOME = javaHome;
  process.env.PATH = `${join(javaHome, 'bin')}${delimiter}${process.env.PATH ?? ''}`;
  process.env.LD_LIBRARY_PATH = [
    join(javaHome, 'lib'),
    join(javaHome, 'lib', 'server'),
    process.env.LD_LIBRARY_PATH,
  ]
    .filter(Boolean)
    .join(delimiter);

  const fixtureDir = mkdtempSync(join(tmpdir(), 'java-port-fixture-'));
  const fixtureFile = join(fixtureDir, 'PortFixture.java');
  writeFileSync(fixtureFile, fixtureSource);
  run(join(javaHome, 'bin', 'javac'), ['-d', fixtureDir, fixtureFile], { capture: true });
  assert.ok(existsSync(join(fixtureDir, 'PortFixture.class')), 'fixture class compilation failed');

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  let java;
  try {
    java = requirePackage(upstream);
    const bindingPath = resolve(packageRoot, ...bindingRel.split('/'));
    assert.equal(resolve(java.nativeBindingLocation), bindingPath);
    assert.ok(
      Object.keys(projectRequire.cache).some((file) => resolve(file) === bindingPath),
      'the installed loader did not load the packaged OpenHarmony binding',
    );
    assert.equal(java.isJvmCreated(), false);
    assert.ok(java.classpath.includes(join(packageRoot, 'src-java', 'commons-lang3-node-java.jar')));
    assert.ok(java.classpath.includes(join(packageRoot, 'src-java')));

    java.classpath.push(fixtureDir);
    java.options.push('-Djava.awt.headless=true');
    java.asyncOptions = { syncSuffix: 'Sync', asyncSuffix: '', promiseSuffix: 'Promise' };
    const hooks = [];
    java.registerClientP(
      async () => {
        hooks.push('before');
      },
      async () => {
        hooks.push('after');
      },
    );
    await java.ensureJvm();
    assert.deepEqual(hooks, ['before', 'after']);
    assert.equal(java.isJvmCreated(), true);

    const System = java.import('java.lang.System');
    const javaVersion = System.getPropertySync('java.version');
    assert.match(javaVersion, /^\d+\./);
    assert.ok(Number.parseInt(javaVersion.split('.')[0], 10) >= 11, `unexpected Java version: ${javaVersion}`);
    assert.equal(System.getPropertySync('java.awt.headless'), 'true');
    const javaClassPath = System.getPropertySync('java.class.path');
    assert.ok(javaClassPath.includes(join(packageRoot, 'src-java', 'commons-lang3-node-java.jar')));
    assert.ok(javaClassPath.includes(fixtureDir));

    const Integer = java.import('java.lang.Integer');
    assert.equal(Integer.parseIntSync('42'), 42);
    assert.equal(java.getStaticFieldValue('java.lang.Integer', 'MAX_VALUE'), 2147483647);

    const list = java.newInstanceSync('java.util.ArrayList');
    list.addSync('alpha');
    list.addSync('beta');
    assert.equal(list.sizeSync(), 2);
    assert.equal(list.getSync(1), 'beta');
    assert.equal(java.instanceOf(list, 'java.util.List'), true);
    assert.equal(java.instanceOf(list, 'java.lang.String'), false);

    const ArrayList = java.import('java.util.ArrayList');
    const importedList = new ArrayList();
    importedList.addSync('imported');
    assert.equal(importedList.toStringSync(), '[imported]');

    const charArray = java.newArray('char', 'node'.split(''));
    assert.equal(charArray.length, 4);
    const text = java.newInstanceSync('java.lang.String', charArray);
    assert.equal(text, 'node');

    const byteArray = java.newArray(
      'byte',
      'bridge'.split('').map((character) => java.newByte(character.charCodeAt(0))),
    );
    const input = java.newInstanceSync('java.io.ByteArrayInputStream', byteArray);
    const reader = java.newInstanceSync(
      'java.io.BufferedReader',
      java.newInstanceSync('java.io.InputStreamReader', input),
    );
    assert.equal(reader.readLineSync(), 'bridge');

    assert.equal(java.callStaticMethodSync('java.lang.String', 'valueOf', java.newByte(7)), '7');
    assert.equal(java.callStaticMethodSync('java.lang.String', 'valueOf', java.newShort(12)), '12');
    assert.equal(java.callStaticMethodSync('java.lang.String', 'valueOf', java.newLong(123456)), '123456');
    assert.equal(java.callStaticMethodSync('java.lang.String', 'valueOf', java.newChar('A')), 'A');
    assert.equal(java.callStaticMethodSync('java.lang.String', 'valueOf', java.newFloat(2.5)), '2.5');
    assert.equal(java.callStaticMethodSync('java.lang.String', 'valueOf', java.newDouble(1.5)), '1.5');

    const Fixture = java.import('PortFixture');
    assert.equal(Fixture.counter, 5);
    assert.equal(java.getStaticFieldValue('PortFixture', 'counter'), 5);
    java.setStaticFieldValue('PortFixture', 'counter', 9);
    assert.equal(java.getStaticFieldValue('PortFixture', 'counter'), 9);
    assert.equal(Fixture.counter, 9);
    Fixture.counter = 11;
    assert.equal(java.getStaticFieldValue('PortFixture', 'counter'), 11);

    assert.equal(java.callStaticMethodSync('PortFixture', 'join', '-', ['x', 'y', 'z']), 'x-y-z');
    assert.equal(
      java.callStaticMethodSync('PortFixture', 'join', '+', java.newArray('java.lang.String', ['p', 'q'])),
      'p+q',
    );
    assert.equal(Fixture.joinSync('*', 'm', 'n'), 'm*n');

    const capitalized = java.callStaticMethodSync(
      'nodejava.org.apache.commons.lang3.StringUtils',
      'capitalize',
      'openHarmony',
    );
    assert.equal(capitalized, 'OpenHarmony');
    assert.equal(
      java.callStaticMethodSync('nodejava.org.apache.commons.lang3.StringUtils', 'reverse', 'abc'),
      'cba',
    );

    const proxyClass = java.findClassSync('node.NodeDynamicProxyClass');
    assert.equal(proxyClass.getNameSync(), 'node.NodeDynamicProxyClass');
    let proxyRan = false;
    const proxy = java.newProxy('java.lang.Runnable', {
      run: () => {
        proxyRan = true;
      },
    });
    const Thread = java.import('java.lang.Thread');
    const thread = new Thread(proxy);
    thread.start();
    await waitForThread(thread);
    assert.equal(proxyRan, true, 'Java proxy callback did not run on the Node.js thread');

    let failure;
    try {
      java.callStaticMethodSync('PortFixture', 'fail', 'expected failure');
    } catch (error) {
      failure = error;
    }
    assert.ok(failure instanceof Error);
    assert.match(failure.message, /expected failure|IllegalArgumentException/);
    assert.equal(failure.cause.getMessageSync(), 'expected failure');

    const promiseParsed = await java.callStaticMethodPromise('java.lang.Integer', 'parseInt', '123');
    assert.equal(promiseParsed, 123);
    const asyncBuilder = await java.newInstancePromise('java.lang.StringBuilder', 'async');
    asyncBuilder.appendSync('-ok');
    assert.equal(asyncBuilder.toStringSync(), 'async-ok');
    const appended = await new Promise((resolveAppend, rejectAppend) => {
      java.callMethod(asyncBuilder, 'append', '-cb', (error, result) =>
        error ? rejectAppend(error) : resolveAppend(result),
      );
    });
    assert.equal(appended.toStringSync(), 'async-ok-cb');
    const promisedAppend = await java.callMethodPromise(asyncBuilder, 'append', '-promise');
    assert.equal(promisedAppend.toStringSync(), 'async-ok-cb-promise');
    assert.equal(asyncBuilder.toStringSync(), 'async-ok-cb-promise');
    const callbackAbs = await new Promise((resolveAbs, rejectAbs) => {
      let calls = 0;
      java.callStaticMethod('java.lang.Math', 'abs', -7, (error, value) => {
        calls += 1;
        if (calls > 1) {
          rejectAbs(new Error('callback invoked more than once'));
        } else if (error) {
          rejectAbs(error);
        } else {
          resolveAbs(value);
        }
      });
    });
    assert.equal(callbackAbs, 7);
    const callbackError = await new Promise((resolveError, rejectError) => {
      java.callStaticMethod('PortFixture', 'fail', 'async boom', (error) => {
        if (!error) {
          rejectError(new Error('expected asynchronous Java exception'));
        } else {
          resolveError(error);
        }
      });
    });
    assert.match(callbackError.message, /async boom|IllegalArgumentException/);
    assert.equal(callbackError.cause.getMessageSync(), 'async boom');

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        platform: process.platform,
        arch: process.arch,
        javaVersion,
        hooks,
        listSize: list.sizeSync(),
        charArrayLength: charArray.length,
        capitalized,
        proxyClass: proxyClass.getNameSync(),
        promiseParsed,
        callbackAbs,
        asyncBuilder: asyncBuilder.toStringSync(),
        nativeBinding: true,
        proxyCallback: proxyRan,
      },
      assets: [],
    };
  } finally {
    if (java && typeof java.stop === 'function' && java.isJvmCreated()) {
      java.stop();
      java.stop();
    }
    rmSync(fixtureDir, { recursive: true, force: true });
  }
}
