// @test-platforms: openharmony
// @test-platform-reason: This port ships a source-built OpenHarmony arm64 JNI binding; the override has no desktop bindings, so functional verification targets OpenHarmony while desktop consumers keep upstream.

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
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';

const upstream = '@rtinternal/java';
const portPackage = '@ohos-npm-ports/rtinternal-java';
const bindingRel = 'build/Release/nodejavabridge_bindings.node';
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
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(bindingRel));
    assert.equal(pkg.scripts, undefined, 'install scripts must be removed from the published package');
    assert.deepEqual(Object.keys(pkg.dependencies ?? {}), [], 'runtime dependencies must not be installed');
    assert.deepEqual(
      Object.keys(pkg.optionalDependencies ?? {}),
      [],
      'unused optional dependencies must not be installed',
    );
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

  const java = requirePackage(upstream);
  try {
    java.asyncOptions = { syncSuffix: 'Sync', asyncSuffix: '', promiseSuffix: 'Promise' };
    assert.equal(java.isJvmCreated(), false);
    assert.ok(java.classpath.includes(join(packageRoot, 'src-java', 'commons-lang3-node-java.jar')));
    assert.ok(java.classpath.includes(join(packageRoot, 'src-java')));

    const System = java.import('java.lang.System');
    const javaVersion = System.getPropertySync('java.version');
    assert.match(javaVersion, /^\d+\./);
    assert.equal(java.isJvmCreated(), true);

    const Integer = java.import('java.lang.Integer');
    assert.equal(Integer.parseIntSync('42'), 42);

    const list = java.newInstanceSync('java.util.ArrayList');
    list.addSync('alpha');
    list.addSync('beta');
    assert.equal(list.sizeSync(), 2);
    assert.equal(list.getSync(1), 'beta');

    const ArrayList = java.import('java.util.ArrayList');
    const importedList = new ArrayList();
    importedList.addSync('imported');
    assert.equal(importedList.toStringSync(), '[imported]');

    const chars = java.newArray('char', 'node'.split(''));
    const text = java.newInstanceSync('java.lang.String', chars);
    assert.equal(text, 'node');

    const bytes = java.newArray(
      'byte',
      'bridge'.split('').map((character) => java.newByte(character.charCodeAt(0))),
    );
    const input = java.newInstanceSync('java.io.ByteArrayInputStream', bytes);
    const reader = java.newInstanceSync(
      'java.io.BufferedReader',
      java.newInstanceSync('java.io.InputStreamReader', input),
    );
    assert.equal(reader.readLineSync(), 'bridge');

    const capitalized = java.callStaticMethodSync(
      'nodejava.org.apache.commons.lang3.StringUtils',
      'capitalize',
      'openHarmony',
    );
    assert.equal(capitalized, 'OpenHarmony');

    const proxyClass = java.findClassSync('node.NodeDynamicProxyClass');
    assert.equal(proxyClass.getNameSync(), 'node.NodeDynamicProxyClass');

    assert.throws(
      () => java.callStaticMethodSync('java.lang.Integer', 'parseInt', 'not-a-number'),
      /NumberFormatException|For input string/,
    );

    const promiseParsed = await java.callStaticMethodPromise('java.lang.Integer', 'parseInt', '123');
    assert.equal(promiseParsed, 123);
    const asyncBuilder = await java.newInstancePromise('java.lang.StringBuilder', 'async');
    asyncBuilder.appendSync('-ok');
    assert.equal(asyncBuilder.toStringSync(), 'async-ok');
    const callbackAbs = await new Promise((resolve, reject) => {
      java.callStaticMethod('java.lang.Math', 'abs', -7, (error, value) =>
        error ? reject(error) : resolve(value),
      );
    });
    assert.equal(callbackAbs, 7);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        platform: process.platform,
        arch: process.arch,
        javaVersion,
        listSize: list.sizeSync(),
        arrayLength: chars.length,
        capitalized,
        proxyClass: proxyClass.getNameSync(),
        promiseParsed,
        callbackAbs,
        asyncBuilder: asyncBuilder.toStringSync(),
      },
      assets: [],
    };
  } finally {
    if (typeof java.stop === 'function') {
      java.stop();
    }
  }
}
