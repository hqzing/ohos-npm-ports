import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@boxide/remote-fs';
const portPackage = '@ohos-npm-ports/boxide-remote-fs';
const nativeBinding = 'dist/remote-fs.openharmony-arm64.node';

function findPackageRoot(projectDir) {
  for (const name of [upstream, portPackage]) {
    const root = join(projectDir, 'node_modules', ...name.split('/'));
    if (existsSync(join(root, 'package.json'))) return root;
  }
  throw new Error(`installed package not found: ${upstream}`);
}

function resolveDependencyEntry(projectDir, packageRoot, specifier) {
  const parts = specifier.split('/');
  const bases = new Set([packageRoot, projectDir, dirname(projectDir)]);
  for (const base of bases) {
    const directory = join(base, 'node_modules', ...parts);
    const manifestPath = join(directory, 'package.json');
    if (!existsSync(manifestPath)) continue;
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    let entry = manifest.exports?.['.'] ?? manifest.exports ?? manifest.module ?? manifest.main ?? 'index.js';
    for (let depth = 0; depth < 5 && entry && typeof entry === 'object'; depth++) {
      entry = entry.import ?? entry.default ?? entry.node ?? entry.require;
    }
    if (typeof entry !== 'string') {
      throw new Error(`cannot resolve ESM entry for ${specifier}`);
    }
    return join(directory, entry);
  }
  throw new Error(`dependency not installed: ${specifier}`);
}

async function exerciseFsHost(api, protobuf, protocol, root, nativeOption) {
  const { create } = protobuf;
  const { FsFileType, FsLockMode, FsMountSchema, FsRequestSchema, FsResponseSchema } = protocol;
  const host = new api.FsHost({
    native: nativeOption,
    resolveRoot: api.createRootResolver([root]),
    resumeMs: 0,
  });
  assert.equal(host.isNative, nativeOption !== false);

  const pending = new Map();
  let nextId = 1n;
  let resolveMounted;
  let rejectMounted;
  const mounted = new Promise((resolve, reject) => {
    resolveMounted = resolve;
    rejectMounted = reject;
  });
  const context = {
    granted: new Set(['fs', 'fs.write', 'fs.symlink', 'fs.link', 'fs.mode-bits', 'fs.case-sensitive']),
    extensions: new Set(),
    id: 1,
    ownFrameLimit: 1 << 20,
    peerFrameLimit: 1 << 20,
    close(code, message) {
      rejectMounted(new Error(message || `stream closed (${code})`));
    },
    async send(frame) {
      assert.equal(frame.case, 'fsResponse');
      const response = frame.value;
      if (response.id === 0n && response.body.case === 'mounted') {
        resolveMounted(response.body.value);
        return;
      }
      if (response.id === 0n && response.body.case === 'error') {
        rejectMounted(new Error(response.body.value.message));
        return;
      }
      const resolve = pending.get(response.id);
      if (resolve) {
        pending.delete(response.id);
        resolve(response);
      }
    },
  };
  const handler = host.open(
    create(FsMountSchema, {
      root: Buffer.from(root),
      readOnly: false,
      lockMode: FsLockMode.LOCAL,
    }),
    context,
  );
  const mountedReply = await mounted;
  assert.equal(mountedReply.root.kind, FsFileType.DIRECTORY);
  assert.equal(mountedReply.readOnly, false);
  assert.ok(mountedReply.maxIoBytes > 0);

  const request = (body) => {
    const id = nextId++;
    const promise = new Promise((resolve) => pending.set(id, resolve));
    handler.frame({
      stream: 1,
      extensions: {},
      body: {
        case: 'fsRequest',
        value: create(FsRequestSchema, { id, body }),
      },
    });
    return promise;
  };

  let response = await request({
    case: 'create',
    value: { parent: 1n, name: Buffer.from('rpc.txt'), mode: 0o644, flags: 2, writeback: false },
  });
  assert.equal(response.body.case, 'created');
  const { fh } = response.body.value;
  const { ino } = response.body.value.attr;
  response = await request({
    case: 'write',
    value: { ino, fh, offset: 0n, data: Buffer.from('fshost-payload') },
  });
  assert.equal(response.body.case, 'written');
  response = await request({ case: 'read', value: { ino, fh, offset: 0n, size: 4096 } });
  assert.equal(response.body.case, 'data');
  assert.equal(Buffer.from(response.body.value.data).toString('utf8'), 'fshost-payload');
  response = await request({ case: 'release', value: { ino, fh, lockOwner: 0n } });
  assert.equal(response.body.case, 'ok');
  response = await request({
    case: 'lookup',
    value: { parent: 1n, name: Buffer.from('rpc.txt') },
  });
  assert.equal(response.body.case, 'entry');
  assert.equal(response.body.value.attr.ino, ino);
  response = await request({
    case: 'readdirplus',
    value: { ino: 1n, offset: 0n, maxEntries: 16 },
  });
  assert.equal(response.body.case, 'readdirplus');
  assert.ok(response.body.value.entries.some((entry) => Buffer.from(entry.name).toString('utf8') === 'rpc.txt'));
  response = await request({
    case: 'unlink',
    value: { parent: 1n, name: Buffer.from('rpc.txt') },
  });
  assert.equal(response.body.case, 'ok');
  handler.closed({ code: 0, message: '' });
}

export default async function test({ projectDir, mode, version, revision }) {
  const packageRoot = findPackageRoot(projectDir);
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const bindingPath = join(packageRoot, nativeBinding);
  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinding), 'published manifest must include the OpenHarmony binding');
    assert.ok(existsSync(bindingPath), 'installed port package is missing its OpenHarmony binding');
    assert.equal(lstatSync(bindingPath).isFile(), true, 'OpenHarmony binding must be a regular file');
    assert.equal(lstatSync(bindingPath).isSymbolicLink(), false);
  }

  const api = await import(pathToFileURL(join(packageRoot, 'dist', 'index.mjs')).href);
  for (const name of [
    'Errno',
    'FsFailure',
    'FsHost',
    'RemoteDirent',
    'RemoteFs',
    'RemoteFsError',
    'RemoteStats',
    'createRootResolver',
    'fsCapabilities',
    'isPathCaseSensitive',
    'loadNativeAddon',
    'loadNativeAddonSync',
    'tryLoadNativeAddonSync',
  ]) {
    assert.ok(api[name] !== undefined, `missing public export: ${name}`);
  }
  assert.equal(api.Errno.EROFS, 30);
  assert.equal(typeof api.tryLoadNativeAddonSync().NativeHostFs.open, 'function');

  const protobuf = await import(
    pathToFileURL(resolveDependencyEntry(projectDir, packageRoot, '@bufbuild/protobuf')).href
  );
  const protocol = await import(
    pathToFileURL(resolveDependencyEntry(projectDir, packageRoot, '@boxide/protocol-rbep')).href
  );
  const { create, fromBinary, toBinary } = protobuf;
  const {
    FsFileType,
    FsLockMode,
    FsRequestSchema,
    FsResponseSchema,
    FsMountedSchema,
  } = protocol;

  const workDir = mkdtempSync(join(tmpdir(), 'boxide-remote-fs-port-'));
  const root = join(workDir, 'root');
  try {
    mkdirSync(root);

    const addon = api.loadNativeAddonSync();
    const asyncAddon = await api.loadNativeAddon();
    assert.equal(asyncAddon, addon);
    assert.equal(addon.__napiBindingTarget, 'native');
    for (const name of ['NativeHostFs', 'fsCapabilities', 'isPathCaseSensitive', 'resolveRoot']) {
      assert.ok(addon[name], `missing native export: ${name}`);
    }
    if (process.platform === 'openharmony') {
      assert.equal(mode, 'overrides');
      assert.equal(lstatSync(bindingPath).mode & 0o111, 0);
      const sharedObjects = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
      assert.ok(
        sharedObjects.some((file) => file.endsWith(`/${nativeBinding}`)),
        `OpenHarmony binding was not loaded: ${sharedObjects.join(', ')}`,
      );
    }

    const resolvedRoot = addon.resolveRoot([root], root);
    const actual = statSync(resolvedRoot);
    const expected = statSync(root);
    assert.deepEqual([actual.dev, actual.ino], [expected.dev, expected.ino]);
    const outside = join(workDir, 'outside');
    mkdirSync(outside);
    assert.throws(() => addon.resolveRoot([root], outside));
    assert.equal(typeof addon.isPathCaseSensitive(root), 'boolean');
    const capabilities = addon.fsCapabilities(root);
    assert.equal(typeof capabilities.caseSensitive, 'boolean');
    assert.ok(Array.isArray(capabilities.rbepCapabilities));
    assert.ok(capabilities.rbepCapabilities.length > 0);
    assert.ok(capabilities.rbepCapabilities.every((entry) => entry.startsWith('fs.')));

    const host = addon.NativeHostFs.open(root, { lockMode: 'local', readOnly: false });
    const hostRoot = statSync(host.root());
    assert.deepEqual([hostRoot.dev, hostRoot.ino], [expected.dev, expected.ino]);
    assert.equal(host.isReadOnly(), false);
    assert.equal(typeof host.isCaseSensitive(), 'boolean');
    const mounted = fromBinary(FsMountedSchema, host.mountedReply('local'));
    assert.equal(mounted.root.kind, FsFileType.DIRECTORY);
    assert.equal(mounted.readOnly, false);
    assert.equal(mounted.lockMode, FsLockMode.LOCAL);
    assert.ok(mounted.maxIoBytes > 0);
    assert.ok(Array.isArray(mounted.capabilities));

    const request = async (body, asyncMode = false) => {
      const message = create(FsRequestSchema, { id: 1n, body });
      const bytes = Buffer.from(toBinary(FsRequestSchema, message));
      const raw = asyncMode ? await host.handleRequest(bytes) : host.handleRequestSync(bytes);
      return fromBinary(FsResponseSchema, raw);
    };

    let response = await request({
      case: 'createAndWrite',
      value: {
        parent: 1n,
        name: Buffer.from('native.txt'),
        mode: 0o644,
        data: Buffer.from('native-payload'),
      },
    });
    assert.equal(response.body.case, 'entry');
    const nativeIno = response.body.value.attr.ino;
    response = await request(
      { case: 'lookup', value: { parent: 1n, name: Buffer.from('native.txt') } },
      true,
    );
    assert.equal(response.body.case, 'entry');
    assert.equal(response.body.value.attr.kind, FsFileType.REGULAR);
    assert.equal(response.body.value.attr.size, 14n);
    assert.equal(response.body.value.attr.ino, nativeIno);
    response = await request({ case: 'open', value: { ino: nativeIno, flags: 0, writeback: false } });
    assert.equal(response.body.case, 'opened');
    const nativeFh = response.body.value.fh;
    response = await request({
      case: 'read',
      value: { ino: nativeIno, fh: nativeFh, offset: 0n, size: 4096 },
    });
    assert.equal(response.body.case, 'data');
    assert.equal(Buffer.from(response.body.value.data).toString('utf8'), 'native-payload');
    response = await request({
      case: 'release',
      value: { ino: nativeIno, fh: nativeFh, lockOwner: 0n },
    });
    assert.equal(response.body.case, 'ok');
    response = await request({
      case: 'mkdir',
      value: { parent: 1n, name: Buffer.from('subdir'), mode: 0o755 },
    });
    assert.equal(response.body.case, 'entry');
    assert.equal(response.body.value.attr.kind, FsFileType.DIRECTORY);
    response = await request({
      case: 'readdirplus',
      value: { ino: 1n, offset: 0n, maxEntries: 16 },
    });
    assert.equal(response.body.case, 'readdirplus');
    const names = response.body.value.entries
      .map((entry) => Buffer.from(entry.name).toString('utf8'))
      .sort();
    assert.deepEqual(names, ['native.txt', 'subdir']);

    const readOnlyHost = addon.NativeHostFs.open(root, { lockMode: 'local', readOnly: true });
    assert.equal(readOnlyHost.isReadOnly(), true);
    const denied = fromBinary(
      FsResponseSchema,
      readOnlyHost.handleRequestSync(
        Buffer.from(
          toBinary(
            FsRequestSchema,
            create(FsRequestSchema, {
              id: 2n,
              body: {
                case: 'createAndWrite',
                value: {
                  parent: 1n,
                  name: Buffer.from('denied.txt'),
                  mode: 0o644,
                  data: Buffer.from('denied'),
                },
              },
            }),
          ),
        ),
      ),
    );
    assert.equal(denied.body.case, 'error');
    assert.equal(denied.body.value.errno, 30);
    assert.equal(existsSync(join(root, 'denied.txt')), false);

    await exerciseFsHost(api, protobuf, protocol, root, false);
    await exerciseFsHost(api, protobuf, protocol, root, undefined);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        nativeAddon: true,
        resolver: true,
        directNativeFs: true,
        asyncNativeFs: true,
        readOnlyEnforced: true,
        fsHostFallback: true,
        fsHostNative: true,
      },
      assets: [],
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
