// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream dumpme ships native prebuilds only for macOS and Linux and has no Windows binding or source support, so functional verification covers macOS, Linux, and the OpenHarmony override.
import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = 'dumpme';
const portPackage = '@ohos-npm-ports/dumpme';
const openharmonyPrebuild = 'prebuilds/openharmony-arm64/dumpme.glibc.node';

export default function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.scripts?.install, 'node-gyp-build');
  if (mode === 'overrides') {
    assert.deepEqual(pkg.os, ['darwin', 'linux', 'openharmony'],
      'published package must declare macOS, Linux, and OpenHarmony support');
  }
  assert.ok(Array.isArray(pkg.files) && pkg.files.includes('prebuilds/'),
    'prebuilds must be included in the published files');
  assert.equal(typeof pkg.dependencies?.['node-addon-api'], 'string');
  assert.equal(typeof pkg.dependencies?.['node-gyp-build'], 'string');

  const bindingGyp = readFileSync(join(packageDir, 'binding.gyp'), 'utf8');
  if (mode === 'overrides') {
    assert.ok(bindingGyp.includes('OS=="linux" or OS=="openharmony"'),
      'published binding.gyp must enable the Linux path on OpenHarmony');
    assert.ok(bindingGyp.includes("'TARGET_LINUX'"),
      'published binding.gyp must keep the TARGET_LINUX define');
  }

  const dump = requirePackage(upstream);
  assert.equal(typeof dump, 'function', 'package entry must export the dump function');

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const prebuild = join(packageDir, ...openharmonyPrebuild.split('/'));
    const stat = lstatSync(prebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
    assert.ok(stat.size > 0, 'OpenHarmony prebuild must not be empty');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
    const header = readFileSync(prebuild).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
    assert.equal(header[4], 2, 'OpenHarmony prebuild must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony prebuild must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony prebuild must target AArch64');
    assert.ok(!existsSync(join(packageDir, 'build')),
      'OpenHarmony package must not carry local build outputs');

    const binding = requirePackage(`${upstream}/${openharmonyPrebuild}`);
    assert.equal(typeof binding.dumpProcess, 'function');
    assert.match(Function.prototype.toString.call(binding.dumpProcess), /\[native code\]/);

    const shared = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      shared.some((file) => file.endsWith(`/${openharmonyPrebuild}`)),
      `OpenHarmony prebuild was not loaded by the process: ${shared.join(', ')}`,
    );
  }

  const workDir = mkdtempSync(join(tmpdir(), 'dumpme-port-'));
  try {
    const fakeGcore = join(workDir, 'fake-gcore.js');
    const journal = join(workDir, 'journal.jsonl');
    const customCore = join(workDir, 'custom.core');
    const childResult = join(workDir, 'child-result.json');

    writeFileSync(fakeGcore, [
      '#!/usr/bin/env node',
      "const fs = require('node:fs');",
      'const args = process.argv.slice(2);',
      'if (typeof process.env.DUMPME_MOCK_LOG === "string") {',
      '  fs.appendFileSync(process.env.DUMPME_MOCK_LOG, JSON.stringify({ args, cwd: process.cwd() }) + "\\n");',
      '}',
      'if (args[0] !== "-o" || !args[1] || !/^\\d+$/.test(args[2] ?? "")) {',
      '  console.error("unexpected gcore arguments: " + JSON.stringify(args));',
      '  process.exit(2);',
      '}',
      'fs.writeFileSync(args[1], JSON.stringify({ pid: Number(args[2]), args }));',
      'console.log("mock gcore completed");',
      '',
    ].join('\n'), { mode: 0o755 });
    writeFileSync(journal, '');

    const childScript = `
      const assert = require('node:assert/strict');
      const fs = require('node:fs');
      const dump = require(process.env.DUMPME_PACKAGE_DIR);
      assert.equal(typeof dump, 'function');
      const customCore = process.env.DUMPME_CUSTOM_CORE;
      assert.equal(dump(process.env.DUMPME_GCORE, customCore), true);
      assert.ok(fs.existsSync(customCore), 'custom coredump target was not passed to gcore');
      const defaultCore = process.cwd() + '/core.' + process.pid;
      assert.equal(dump(process.env.DUMPME_GCORE), true);
      assert.ok(fs.existsSync(defaultCore), 'default coredump target was not passed to gcore');
      assert.equal(dump(process.env.DUMPME_GCORE, 'x'.repeat(5000)), false);
      fs.writeFileSync(process.env.DUMPME_CHILD_RESULT, JSON.stringify({
        pid: process.pid,
        customCore,
        defaultCore,
      }));
    `;
    const child = run(process.execPath, ['-e', childScript], {
      cwd: workDir,
      capture: true,
      timeout: 120000,
      env: {
        DUMPME_PACKAGE_DIR: packageDir,
        DUMPME_GCORE: fakeGcore,
        DUMPME_MOCK_LOG: journal,
        DUMPME_CUSTOM_CORE: customCore,
        DUMPME_CHILD_RESULT: childResult,
      },
    });

    assert.match(child.stdout, /\[dumpme\] mock gcore completed/,
      'native addon did not forward gcore output with the dumpme prefix');
    const result = JSON.parse(readFileSync(childResult, 'utf8'));
    assert.ok(existsSync(customCore), 'custom coredump file was not created');
    assert.ok(existsSync(result.defaultCore), 'default coredump file was not created');
    const customCoreContents = JSON.parse(readFileSync(customCore, 'utf8'));
    assert.equal(customCoreContents.pid, result.pid, 'gcore did not receive the current process id');
    assert.deepEqual(customCoreContents.args, ['-o', customCore, String(result.pid)]);

    const calls = readFileSync(journal, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
    assert.equal(calls.length, 2, 'long coredump path must be rejected before invoking gcore');
    // macOS resolves /var to /private/var in getcwd(), so compare canonical paths.
    const canonicalWorkDir = realpathSync(workDir);
    assert.deepEqual(calls[0], {
      args: ['-o', customCore, String(result.pid)],
      cwd: canonicalWorkDir,
    });
    assert.deepEqual(calls[1], {
      args: ['-o', result.defaultCore, String(result.pid)],
      cwd: canonicalWorkDir,
    });

    return {
      result: {
        native: true,
        exports: ['dumpProcess'],
        invokesGcore: true,
        customCoredump: true,
        defaultCoredump: true,
        outputPrefix: true,
        argumentValidation: true,
      },
      assets: [],
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}
