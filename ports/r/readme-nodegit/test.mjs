// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream 3.3.1 publishes no win32 prebuild and its npm tarball omits the native sources, so the upstream baseline cannot install on Windows; this port ships the source-built OpenHarmony arm64 binding alongside upstream Linux and macOS prebuilds.
import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';

const upstream = '@readme/nodegit';
const portPackage = '@ohos-npm-ports/readme-nodegit';
const requiredLibraries = [
  'libcom_err.so.3',
  'libgssapi_krb5.so.2',
  'libk5crypto.so.3',
  'libkrb5.so.3',
  'libkrb5support.so.0',
];

function assertAarch64Elf(file) {
  assert.ok(existsSync(file), `missing OpenHarmony ELF file: ${file}`);
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `OpenHarmony ELF must be a regular file: ${file}`);
  assert.ok(stat.size > 0, `OpenHarmony ELF must not be empty: ${file}`);
  assert.equal(stat.mode & 0o111, 0, `OpenHarmony ELF must not be executable: ${file}`);
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} must be ELF`);
  assert.equal(header[4], 2, `${file} must be ELF64`);
  assert.equal(header[5], 1, `${file} must be little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

function loadedObjects() {
  return new Set(process.report.getReport().sharedObjects.map((file) => resolve(file)));
}

export default async function test({ requirePackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'lib/nodegit.js');

  const packageRoot = dirname(manifestPath);
  const packageRequire = createRequire(manifestPath);
  const resolvedBinding = packageRequire('node-gyp-build').resolve(packageRoot);
  assert.ok(existsSync(resolvedBinding), `missing native binding: ${resolvedBinding}`);
  const bindingRelative = resolvedBinding.slice(packageRoot.length + 1).replaceAll('\\', '/');

  if (mode === 'overrides') {
    assert.equal(typeof pkg.dependencies?.['node-gyp-build'], 'string');
    assert.deepEqual(pkg.os, ['linux', 'darwin', 'openharmony']);
    if (pkg.files !== undefined) {
      assert.ok(Array.isArray(pkg.files), 'package files must be an array');
      assert.ok(
        pkg.files.some((entry) => entry === 'prebuilds' || entry === 'prebuilds/' || entry.startsWith('prebuilds/')),
        'published files must include prebuilds',
      );
    }
    const openharmonyDir = join(packageRoot, 'prebuilds', 'openharmony-arm64');
    assert.ok(existsSync(openharmonyDir), 'missing bundled OpenHarmony prebuild directory');
    const openharmonyAddons = readdirSync(openharmonyDir)
      .filter((name) => /^@readme\+nodegit\.abi\d+\.node$/.test(name));
    assert.ok(openharmonyAddons.length > 0, 'missing ABI-tagged OpenHarmony addon');
    for (const library of requiredLibraries) {
      assert.ok(
        existsSync(join(openharmonyDir, library)),
        `missing bundled OpenHarmony library: ${library}`,
      );
    }
    if (process.platform === 'openharmony') {
      assert.equal(process.arch, 'arm64');
      const addon = join(openharmonyDir, `@readme+nodegit.abi${process.versions.modules}.node`);
      assert.equal(resolve(resolvedBinding), resolve(addon), 'loader must select the OpenHarmony prebuild');
      assertAarch64Elf(addon);
      for (const library of requiredLibraries) assertAarch64Elf(join(openharmonyDir, library));
    }
  }

  const NodeGit = requirePackage(upstream);
  assert.equal(NodeGit.version, pkg.version);
  assert.equal(typeof NodeGit.Repository.init, 'function');
  assert.equal(typeof NodeGit.Repository.open, 'function');
  assert.equal(typeof NodeGit.Clone, 'function');
  assert.equal(typeof NodeGit.Signature.now, 'function');
  assert.equal(typeof NodeGit.Reference, 'function');
  assert.equal(typeof NodeGit.Diff, 'function');
  for (const value of Object.values(NodeGit.Object.TYPE)) {
    assert.equal(typeof value, 'number');
  }

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const loaded = loadedObjects();
    const addon = join(packageRoot, 'prebuilds', 'openharmony-arm64',
      `@readme+nodegit.abi${process.versions.modules}.node`);
    assert.ok(loaded.has(resolve(addon)), 'OpenHarmony addon was not loaded');
    for (const library of requiredLibraries) {
      const bundled = join(packageRoot, 'prebuilds', 'openharmony-arm64', library);
      assert.ok(loaded.has(resolve(bundled)),
        `bundled library was not loaded from the package: ${library}`);
    }
  }

  const temporary = mkdtempSync(join(projectDir, '.readme-nodegit-test-'));
  try {
    const repo = await NodeGit.Repository.init(temporary, 0);
    assert.equal(repo.isBare(), 0);
    assert.equal(repo.isShallow(), 0);
    assert.equal((await NodeGit.Repository.open(temporary)).isBare(), 0);

    writeFileSync(join(temporary, 'alpha.txt'), 'alpha v1\nline2\n');
    let index = await repo.refreshIndex();
    await index.addByPath('alpha.txt');
    await index.write();
    const firstTree = await index.writeTree();
    const signature = NodeGit.Signature.now('OpenHarmony Port', 'port@example.invalid');
    const first = await repo.createCommit(
      'HEAD',
      signature,
      signature,
      'initial commit\n\nbody line',
      firstTree,
      [],
    );
    assert.match(first.toString(), /^[0-9a-f]{40}$/);

    writeFileSync(join(temporary, 'alpha.txt'), 'alpha v2\nline2\n');
    writeFileSync(join(temporary, 'beta.txt'), 'beta\n');
    index = await repo.refreshIndex();
    await index.addByPath('alpha.txt');
    await index.addByPath('beta.txt');
    await index.write();
    const secondTree = await index.writeTree();
    const second = await repo.createCommit(
      'HEAD',
      signature,
      signature,
      'second commit',
      secondTree,
      [first],
    );
    const commit = await repo.getCommit(second);
    assert.equal(commit.message(), 'second commit');
    assert.equal(commit.author().name(), 'OpenHarmony Port');
    assert.equal(commit.author().email(), 'port@example.invalid');
    assert.equal(commit.parentcount(), 1);
    assert.equal((await commit.parent(0)).sha(), first.toString());
    const entry = await commit.getEntry('alpha.txt');
    assert.equal((await entry.getBlob()).toString(), 'alpha v2\nline2\n');
    const tree = await commit.getTree();
    assert.deepEqual(tree.entries().map((treeEntry) => treeEntry.path()), ['alpha.txt', 'beta.txt']);

    const branch = await NodeGit.Branch.create(repo, 'feature', commit, 0);
    assert.equal(await branch.name(), 'refs/heads/feature');
    const tagOid = await NodeGit.Tag.create(repo, 'v1.0', commit, signature, 'release tag', 0);
    const tag = await repo.getTag(tagOid);
    assert.equal(tag.name(), 'v1.0');
    assert.equal(tag.message(), 'release tag');
    assert.equal(tag.targetType(), NodeGit.Object.TYPE.COMMIT);
    assert.equal((await tag.target()).id().tostrS(), second.toString());

    writeFileSync(join(temporary, 'alpha.txt'), 'alpha v3\nline2\n');
    const statuses = await repo.getStatus();
    assert.equal(statuses.length, 1);
    assert.equal(statuses[0].path(), 'alpha.txt');
    assert.ok(statuses[0].isModified());
    assert.ok(statuses[0].inWorkingTree());
    assert.ok(statuses[0].status().includes('WT_MODIFIED'));

    const diffs = await commit.getDiff();
    assert.equal(diffs.length, 1);
    const patches = await diffs[0].patches();
    assert.deepEqual(patches.map((patch) => patch.newFile().path()), ['alpha.txt', 'beta.txt']);
    assert.equal(patches[0].lineStats().total_additions, 1);
    assert.equal(patches[0].lineStats().total_deletions, 1);

    const config = await repo.config();
    await config.setString('user.name', 'Test User');
    await config.setString('user.email', 'test@example.invalid');
    assert.equal(await config.getString('user.name'), 'Test User');
    assert.equal(await config.getString('user.email'), 'test@example.invalid');

    const revwalk = repo.createRevWalk();
    revwalk.push(second);
    const commits = await revwalk.getCommits(10);
    assert.deepEqual(commits.map((walked) => walked.sha()), [second.toString(), first.toString()]);

    const head = await repo.head();
    assert.equal(head.name(), 'refs/heads/master');
    assert.equal(head.isBranch(), 1);
    assert.equal((await repo.getHeadCommit()).sha(), second.toString());
    assert.equal((await repo.getCurrentBranch()).name(), 'refs/heads/master');

    const checkout = await repo.checkoutBranch('feature', {
      checkoutStrategy: NodeGit.Checkout.STRATEGY.FORCE,
    });
    assert.equal(checkout, undefined);
    assert.equal((await repo.getCurrentBranch()).name(), 'refs/heads/feature');
    assert.equal((await repo.getStatus()).length, 0);
    const headTree = await (await repo.getHeadCommit()).getTree();
    const workdiff = await NodeGit.Diff.treeToWorkdir(repo, headTree);
    assert.equal(workdiff.numDeltas(), 0);

    await assert.rejects(() => NodeGit.Repository.open(join(temporary, 'missing')), Error);
    const blobOid = await NodeGit.Blob.createFromBuffer(repo, Buffer.from('buffer data'), 11);
    const blob = await repo.getBlob(blobOid);
    assert.equal(blob.rawsize(), 11);
    assert.equal(blob.content().toString(), 'buffer data');
  } finally {
    rmSync(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      binding: bindingRelative,
      native: true,
      repository: true,
      commits: 2,
      branch: true,
      tag: true,
      status: true,
      diff: true,
      config: true,
      revwalk: true,
      checkout: true,
      blob: true,
      bundledLibraries: process.platform === 'openharmony' ? requiredLibraries.length : 0,
    },
    assets: [],
  };
}
