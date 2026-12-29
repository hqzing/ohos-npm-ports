import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@webrtc-node/webrtc';
const portPackage = '@ohos-npm-ports/webrtc-node-webrtc';
const slotAlias = '@webrtc-node/webrtc-openharmony-arm64';
const slotPackage = '@ohos-npm-ports/webrtc-node-webrtc-openharmony-arm64';
const nativeName = 'webrtc_node.node';
const timeoutMs = 15000;

const upstreamPlatforms = [
  'linux-x64-glibc',
  'linux-x64-musl',
  'linux-arm64-glibc',
  'linux-arm64-musl',
  'darwin-x64',
  'darwin-arm64',
  'win32-x64',
  'win32-arm64',
];

function waitForEvent(target, type, label, ms = timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(new Error(`${label} timed out after ${ms}ms`)), ms);
    function finish(error, value) {
      clearTimeout(timer);
      target.removeEventListener(type, onEvent);
      if (error) reject(error);
      else resolve(value);
    }
    function onEvent(event) {
      finish(null, event);
    }
    target.addEventListener(type, onEvent);
  });
}

function relayIceCandidates(source, target) {
  const pending = [];
  let remoteReady = false;
  let chain = Promise.resolve();
  source.addEventListener('icecandidate', (event) => {
    if (!event.candidate) return;
    if (!remoteReady) {
      pending.push(event.candidate);
      return;
    }
    chain = chain.then(() => target.addIceCandidate(event.candidate));
  });
  return async () => {
    if (remoteReady) return chain;
    remoteReady = true;
    for (const candidate of pending.splice(0)) {
      chain = chain.then(() => target.addIceCandidate(candidate));
    }
    return chain;
  };
}

function assertAarch64Elf(file, label) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${label} must be a regular file`);
  assert.ok(stat.size > 0, `${label} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${label} must not be executable`);
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${label} must be ELF`);
  assert.equal(header[4], 2, `${label} must be a 64-bit ELF`);
  assert.equal(header[5], 1, `${label} must be little-endian`);
  assert.equal(header.readUInt16LE(18), 183, `${label} must target AArch64`);
}

export default async function test({
  projectDir,
  requirePackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const finalVersion = `${version}-${revision}`;
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? finalVersion : version);
  assert.equal(pkg.main, 'dist/index.js');
  assert.equal(pkg.types, 'index.d.ts');
  assert.equal(typeof pkg.dependencies?.['detect-libc'], 'string');
  for (const entry of ['dist', 'src', 'tsconfig.build.json', 'CMakeLists.txt', 'index.d.ts']) {
    assert.ok(pkg.files?.includes(entry), `missing published file entry: ${entry}`);
  }
  for (const platform of upstreamPlatforms) {
    const name = `@webrtc-node/webrtc-${platform}`;
    assert.equal(pkg.optionalDependencies?.[name], version, `optional dependency ${name} must stay ${version}`);
  }

  if (mode === 'overrides') {
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(
      pkg.optionalDependencies?.[slotAlias],
      `npm:${slotPackage}@${finalVersion}`,
      'OpenHarmony platform package alias must use the source-built slot package',
    );
    const targetSource = readFileSync(join(packageRoot, 'dist', 'native', 'target.js'), 'utf8');
    assert.ok(targetSource.includes('process.platform === "openharmony"'), 'target resolver must recognize OpenHarmony');
    assert.ok(targetSource.includes('`openharmony-${process.arch}`'), 'target resolver must select openharmony-${arch}');
    const loadSource = readFileSync(join(packageRoot, 'dist', 'native', 'load.js'), 'utf8');
    assert.ok(
      loadSource.includes('installed !== version.replace(/-\\d+$/, "")'),
      'platform package version check must allow the upstream version behind a port revision',
    );
  }

  const slotRoot = join(projectDir, 'node_modules', ...slotAlias.split('/'));
  if (process.platform === 'openharmony' && mode === 'overrides') {
    const slotManifestPath = resolvePackage(`${slotAlias}/package.json`);
    assert.equal(dirname(slotManifestPath), slotRoot);
    const slotPkg = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
    assert.equal(slotPkg.name, slotPackage);
    assert.equal(slotPkg.version, finalVersion);
    assert.equal(slotPkg.main, nativeName);
    assert.deepEqual(slotPkg.os, ['openharmony']);
    assert.deepEqual(slotPkg.cpu, ['arm64']);
    assert.ok(slotPkg.files?.includes(nativeName));
    assertAarch64Elf(join(slotRoot, nativeName), 'OpenHarmony native addon');
  } else if (process.platform !== 'openharmony') {
    assert.equal(existsSync(slotRoot), false, 'the OpenHarmony slot must not install on desktop platforms');
  }

  const webrtc = requirePackage(upstream);
  for (const name of [
    'RTCCertificate',
    'RTCDataChannel',
    'RTCPeerConnection',
    'RTCIceCandidate',
    'RTCSessionDescription',
  ]) {
    assert.equal(typeof webrtc[name], 'function', `missing exported API: ${name}`);
  }
  assert.equal(typeof webrtc.nonstandard, 'object');
  assert.equal(typeof webrtc.nonstandard.importCertificate, 'function');
  assert.equal(typeof webrtc.RTCPeerConnection.generateCertificate, 'function');

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const expected = realpathSync(join(slotRoot, nativeName));
    const loaded = process.report.getReport().sharedObjects.map((file) => {
      try {
        return realpathSync(file);
      } catch {
        return file;
      }
    });
    assert.ok(loaded.includes(expected), `loader did not load the packaged OpenHarmony addon: ${loaded.join(', ')}`);
  }

  const nativeBinding = requirePackage(join(packageRoot, 'dist', 'native', 'binding.js')).native;
  assert.equal(typeof nativeBinding.generateCertificate, 'function');
  assert.equal(typeof nativeBinding.importCertificate, 'function');
  const material = await nativeBinding.generateCertificate({ algorithm: 'ECDSA' });
  assert.match(material.certificatePem, /BEGIN CERTIFICATE/);
  assert.match(material.keyPem, /BEGIN PRIVATE KEY/);
  assert.equal(material.fingerprints[0].algorithm, 'sha-256');

  const generated = await webrtc.RTCPeerConnection.generateCertificate({
    name: 'ECDSA',
    namedCurve: 'P-256',
  });
  assert.ok(generated instanceof webrtc.RTCCertificate);
  assert.equal(generated.getFingerprints()[0].algorithm, 'sha-256');
  assert.match(generated.getFingerprints()[0].value, /^[0-9a-f]{2}(:[0-9a-f]{2}){31}$/i);

  const imported = webrtc.nonstandard.importCertificate({
    certificatePem: material.certificatePem,
    privateKeyPem: material.keyPem,
  });
  assert.ok(imported instanceof webrtc.RTCCertificate);
  assert.equal(imported.getFingerprints()[0].value, material.fingerprints[0].value.toLowerCase());

  const alice = new webrtc.RTCPeerConnection();
  const bob = new webrtc.RTCPeerConnection();
  const flushAliceIceCandidates = relayIceCandidates(alice, bob);
  const flushBobIceCandidates = relayIceCandidates(bob, alice);
  let localChannel;
  try {
    const remoteChannelPromise = waitForEvent(bob, 'datachannel', 'remote data channel');
    localChannel = alice.createDataChannel('port-test', { ordered: true, protocol: 'ohos' });
    assert.equal(localChannel.label, 'port-test');
    assert.equal(localChannel.ordered, true);
    assert.equal(localChannel.protocol, 'ohos');
    assert.equal(localChannel.readyState, 'connecting');
    const localOpenPromise = waitForEvent(localChannel, 'open', 'local data channel open');

    await alice.setLocalDescription();
    assert.equal(alice.localDescription.type, 'offer');
    assert.match(alice.localDescription.sdp, /^v=0/m);
    assert.match(alice.localDescription.sdp, /^m=application /m);
    await bob.setRemoteDescription(alice.localDescription);
    await flushAliceIceCandidates();
    await bob.setLocalDescription();
    await alice.setRemoteDescription(bob.localDescription);
    await flushBobIceCandidates();

    const [localOpenEvent, remoteChannelEvent] = await Promise.all([localOpenPromise, remoteChannelPromise]);
    assert.equal(localOpenEvent.type, 'open');
    assert.equal(localChannel.readyState, 'open');
    const remoteChannel = remoteChannelEvent.channel;
    assert.equal(remoteChannel.label, 'port-test');
    assert.equal(remoteChannel.ordered, true);
    assert.equal(remoteChannel.protocol, 'ohos');
    if (remoteChannel.readyState !== 'open') {
      await waitForEvent(remoteChannel, 'open', 'remote data channel open');
    }

    const textPromise = waitForEvent(remoteChannel, 'message', 'text message');
    localChannel.send('hello openharmony');
    const textEvent = await textPromise;
    assert.equal(textEvent.data, 'hello openharmony');

    const binaryPromise = waitForEvent(localChannel, 'message', 'binary message');
    const payload = Uint8Array.from([0, 1, 2, 3, 250, 255]);
    remoteChannel.send(payload);
    const binaryEvent = await binaryPromise;
    assert.ok(binaryEvent.data instanceof ArrayBuffer, 'binary message must arrive as ArrayBuffer');
    assert.deepEqual([...new Uint8Array(binaryEvent.data)], [...payload]);

    alice.close();
    bob.close();
    assert.equal(alice.connectionState, 'closed');
    assert.equal(bob.connectionState, 'closed');
    assert.equal(localChannel.readyState, 'closed');

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        api: true,
        certificate: true,
        dataChannel: {
          label: localChannel.label,
          ordered: true,
          protocol: localChannel.protocol,
          textRoundTrip: true,
          binaryRoundTrip: true,
          binaryBytes: payload.length,
        },
        sdpOffer: true,
        openharmonyNative: process.platform === 'openharmony',
      },
      assets: [],
    };
  } finally {
    alice.close();
    bob.close();
  }
}
