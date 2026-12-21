// @test-platforms: openharmony
// @test-platform-reason: Upstream 1.4.0 is a Windows SSPI addon, while this port adds an OpenHarmony arm64 N-API backend with bundled MIT Kerberos GSS-API, so functional verification targets OpenHarmony.

import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  closeSync,
  existsSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative } from 'node:path';

const upstream = 'win-sso';
const portPackage = '@ohos-npm-ports/win-sso';
const nativeRelative = join('native', 'prebuilds', 'openharmony-arm64');
const nativeAddon = join(nativeRelative, 'win-sso.node');
const bundledLibraries = [
  'libgssapi_krb5.so.2',
  'libkrb5.so.3',
  'libk5crypto.so.3',
  'libcom_err.so.3',
  'libkrb5support.so.0',
];
const fingerprint256 =
  '00:11:22:33:44:55:66:77:88:99:aa:bb:cc:dd:ee:ff:' +
  '00:11:22:33:44:55:66:77:88:99:aa:bb:cc:dd:ee:ff';

const envNames = [
  'WIN_SSO_DOMAIN',
  'WIN_SSO_USERNAME',
  'WIN_SSO_PASSWORD',
  'WIN_SSO_NT_HASH',
  'WIN_SSO_WORKSTATION',
  'KRB5CCNAME',
  'KRB5_CONFIG',
];

const md5 = (value) => createHash('md5').update(value).digest();
const hmacMd5 = (key, value) => createHmac('md5', key).update(value).digest();

function md4(input) {
  const rotate = (value, bits) => ((value << bits) | (value >>> (32 - bits))) >>> 0;
  const f = (x, y, z) => (x & y) | (~x & z);
  const g = (x, y, z) => (x & y) | (x & z) | (y & z);
  const h = (x, y, z) => x ^ y ^ z;
  const ff = (a, b, c, d, x, s) => rotate((a + f(b, c, d) + x) >>> 0, s);
  const gg = (a, b, c, d, x, s) => rotate((a + g(b, c, d) + x + 0x5a827999) >>> 0, s);
  const hh = (a, b, c, d, x, s) => rotate((a + h(b, c, d) + x + 0x6ed9eba1) >>> 0, s);
  const padded = [...input];
  const bitLength = BigInt(input.length) * 8n;
  padded.push(0x80);
  while (padded.length % 64 !== 56) padded.push(0);
  const lengthBytes = Buffer.alloc(8);
  lengthBytes.writeBigUInt64LE(bitLength);
  const blocks = Buffer.concat([Buffer.from(padded), lengthBytes]);
  let stateA = 0x67452301;
  let stateB = 0xefcdab89;
  let stateC = 0x98badcfe;
  let stateD = 0x10325476;
  for (let blockOffset = 0; blockOffset < blocks.length; blockOffset += 64) {
    const x = new Uint32Array(16);
    for (let index = 0; index < 16; index += 1) {
      x[index] = blocks.readUInt32LE(blockOffset + index * 4);
    }
    let a = stateA;
    let b = stateB;
    let c = stateC;
    let d = stateD;
    a = ff(a, b, c, d, x[0], 3);
    d = ff(d, a, b, c, x[1], 7);
    c = ff(c, d, a, b, x[2], 11);
    b = ff(b, c, d, a, x[3], 19);
    a = ff(a, b, c, d, x[4], 3);
    d = ff(d, a, b, c, x[5], 7);
    c = ff(c, d, a, b, x[6], 11);
    b = ff(b, c, d, a, x[7], 19);
    a = ff(a, b, c, d, x[8], 3);
    d = ff(d, a, b, c, x[9], 7);
    c = ff(c, d, a, b, x[10], 11);
    b = ff(b, c, d, a, x[11], 19);
    a = ff(a, b, c, d, x[12], 3);
    d = ff(d, a, b, c, x[13], 7);
    c = ff(c, d, a, b, x[14], 11);
    b = ff(b, c, d, a, x[15], 19);
    a = gg(a, b, c, d, x[0], 3);
    d = gg(d, a, b, c, x[4], 5);
    c = gg(c, d, a, b, x[8], 9);
    b = gg(b, c, d, a, x[12], 13);
    a = gg(a, b, c, d, x[1], 3);
    d = gg(d, a, b, c, x[5], 5);
    c = gg(c, d, a, b, x[9], 9);
    b = gg(b, c, d, a, x[13], 13);
    a = gg(a, b, c, d, x[2], 3);
    d = gg(d, a, b, c, x[6], 5);
    c = gg(c, d, a, b, x[10], 9);
    b = gg(b, c, d, a, x[14], 13);
    a = gg(a, b, c, d, x[3], 3);
    d = gg(d, a, b, c, x[7], 5);
    c = gg(c, d, a, b, x[11], 9);
    b = gg(b, c, d, a, x[15], 13);
    a = hh(a, b, c, d, x[0], 3);
    d = hh(d, a, b, c, x[8], 9);
    c = hh(c, d, a, b, x[4], 11);
    b = hh(b, c, d, a, x[12], 15);
    a = hh(a, b, c, d, x[2], 3);
    d = hh(d, a, b, c, x[10], 9);
    c = hh(c, d, a, b, x[6], 11);
    b = hh(b, c, d, a, x[14], 15);
    a = hh(a, b, c, d, x[1], 3);
    d = hh(d, a, b, c, x[9], 9);
    c = hh(c, d, a, b, x[5], 11);
    b = hh(b, c, d, a, x[13], 15);
    a = hh(a, b, c, d, x[3], 3);
    d = hh(d, a, b, c, x[11], 9);
    c = hh(c, d, a, b, x[7], 11);
    b = hh(b, c, d, a, x[15], 15);
    stateA = (stateA + a) >>> 0;
    stateB = (stateB + b) >>> 0;
    stateC = (stateC + c) >>> 0;
    stateD = (stateD + d) >>> 0;
  }
  const digest = Buffer.alloc(16);
  digest.writeUInt32LE(stateA, 0);
  digest.writeUInt32LE(stateB, 4);
  digest.writeUInt32LE(stateC, 8);
  digest.writeUInt32LE(stateD, 12);
  return digest;
}

function rc4(key, input) {
  const s = new Uint8Array(256);
  for (let index = 0; index < 256; index += 1) s[index] = index;
  let j = 0;
  for (let index = 0; index < 256; index += 1) {
    j = (j + s[index] + key[index % key.length]) & 0xff;
    [s[index], s[j]] = [s[j], s[index]];
  }
  const output = Buffer.alloc(input.length);
  let i = 0;
  j = 0;
  for (let index = 0; index < input.length; index += 1) {
    i = (i + 1) & 0xff;
    j = (j + s[i]) & 0xff;
    [s[i], s[j]] = [s[j], s[i]];
    output[index] = input[index] ^ s[(s[i] + s[j]) & 0xff];
  }
  return output;
}

function buildAvPairs(entries) {
  const chunks = [];
  for (const [id, value] of entries) {
    const header = Buffer.alloc(4);
    header.writeUInt16LE(id, 0);
    header.writeUInt16LE(value.length, 2);
    chunks.push(header, value);
  }
  chunks.push(Buffer.alloc(4));
  return Buffer.concat(chunks);
}

function parseAvPairs(buffer) {
  const pairs = [];
  let offset = 0;
  while (offset + 4 <= buffer.length) {
    const id = buffer.readUInt16LE(offset);
    const length = buffer.readUInt16LE(offset + 2);
    offset += 4;
    if (id === 0) break;
    assert.ok(offset + length <= buffer.length, 'truncated AV pair');
    pairs.push([id, buffer.subarray(offset, offset + length)]);
    offset += length;
  }
  return pairs;
}

function buildType2({ challenge, flags, targetName = Buffer.alloc(0), targetInfo }) {
  const headerSize = 48;
  const targetNameOffset = headerSize;
  const targetInfoOffset = targetNameOffset + targetName.length;
  const message = Buffer.alloc(targetInfoOffset + targetInfo.length);
  message.write('NTLMSSP\0', 0, 'latin1');
  message.writeUInt32LE(2, 8);
  message.writeUInt16LE(targetName.length, 12);
  message.writeUInt16LE(targetName.length, 14);
  message.writeUInt32LE(targetNameOffset, 16);
  message.writeUInt32LE(flags >>> 0, 20);
  challenge.copy(message, 24);
  message.writeUInt16LE(targetInfo.length, 40);
  message.writeUInt16LE(targetInfo.length, 42);
  message.writeUInt32LE(targetInfoOffset, 44);
  targetName.copy(message, targetNameOffset);
  targetInfo.copy(message, targetInfoOffset);
  return message;
}

function field(buffer, offset) {
  const length = buffer.readUInt16LE(offset);
  const start = buffer.readUInt32LE(offset + 4);
  assert.ok(start + length <= buffer.length, 'security buffer out of range');
  return buffer.subarray(start, start + length);
}

function parseType1(token) {
  assert.equal(token.subarray(0, 8).toString('latin1'), 'NTLMSSP\0');
  assert.equal(token.readUInt32LE(8), 1);
  return {
    flags: token.readUInt32LE(12),
    domain: field(token, 16).toString('utf16le'),
    workstation: field(token, 24).toString('utf16le'),
  };
}

function parseType3(token) {
  assert.equal(token.subarray(0, 8).toString('latin1'), 'NTLMSSP\0');
  assert.equal(token.readUInt32LE(8), 3);
  const flags = token.readUInt32LE(60);
  const unicode = (flags & 0x00000001) !== 0;
  const decode = (value) => value.toString(unicode ? 'utf16le' : 'latin1');
  return {
    lm: field(token, 12),
    nt: field(token, 20),
    domain: decode(field(token, 28)),
    user: decode(field(token, 36)),
    workstation: decode(field(token, 44)),
    sessionKey: field(token, 52),
    flags,
  };
}

function channelBindingHash() {
  const certificateHash = Buffer.from(fingerprint256.replaceAll(':', ''), 'hex');
  const applicationData = Buffer.concat([
    Buffer.from('tls-server-end-point:', 'ascii'),
    certificateHash,
  ]);
  const header = Buffer.alloc(32);
  header.writeUInt32LE(applicationData.length, 24);
  header.writeUInt32LE(32, 28);
  return md5(Buffer.concat([header, applicationData]));
}

function verifyType3(parsed, {
  challenge,
  responseKey,
  domain,
  user,
  workstation,
  channelBindings,
  keyExchange,
}) {
  assert.ok(parsed.nt.length > 16 + 28 + 4, 'NTLMv2 response must include proof and blob');
  const proof = parsed.nt.subarray(0, 16);
  const blob = parsed.nt.subarray(16);
  assert.deepEqual([...blob.subarray(0, 4)], [1, 1, 0, 0]);
  assert.deepEqual([...blob.subarray(4, 8)], [0, 0, 0, 0]);
  const timestamp = blob.readBigUInt64LE(8);
  assert.ok(timestamp > 132000000000000000n && timestamp < 160000000000000000n, 'invalid NTLMv2 timestamp');
  const clientChallenge = blob.subarray(16, 24);
  assert.deepEqual([...blob.subarray(24, 28)], [0, 0, 0, 0]);
  const targetInfo = blob.subarray(28);
  const pairs = parseAvPairs(targetInfo);
  const channelPair = pairs.find(([id]) => id === 0x000a);
  if (channelBindings) {
    assert.ok(channelPair, 'MsvAvChannelBindings AV pair is missing');
    assert.deepEqual(channelPair[1], channelBindings);
  } else {
    assert.equal(channelPair, undefined, 'unexpected channel binding AV pair');
  }
  const expectedProof = hmacMd5(responseKey, Buffer.concat([challenge, blob]));
  assert.deepEqual(proof, expectedProof, 'NTLMv2 proof mismatch');
  const expectedLm = Buffer.concat([
    hmacMd5(responseKey, Buffer.concat([challenge, clientChallenge])),
    clientChallenge,
  ]);
  assert.deepEqual(parsed.lm, expectedLm, 'NTLMv2 LM response mismatch');
  assert.equal(parsed.domain, domain);
  assert.equal(parsed.user, user);
  assert.equal(parsed.workstation, workstation);
  assert.ok((parsed.flags & 0x00000200) !== 0, 'NTLM flag missing');
  assert.ok((parsed.flags & 0x00080000) !== 0, 'extended session security flag missing');
  if (keyExchange && (parsed.flags & 0x40000000) !== 0) {
    assert.equal(parsed.sessionKey.length, 16);
    const exportKey = hmacMd5(responseKey, proof);
    const sessionKey = rc4(exportKey, parsed.sessionKey);
    assert.equal(sessionKey.length, 16);
    assert.ok(sessionKey.some((value) => value !== 0), 'decrypted session key must not be all zero');
  } else {
    assert.equal(parsed.sessionKey.length, 0);
  }
}

function readTlv(buffer, offset = 0) {
  const start = offset;
  assert.ok(offset + 2 <= buffer.length, 'truncated DER header');
  const tag = buffer[offset];
  offset += 1;
  let length = buffer[offset];
  offset += 1;
  if ((length & 0x80) !== 0) {
    const count = length & 0x7f;
    assert.ok(count > 0 && count <= 4 && offset + count <= buffer.length, 'invalid DER length');
    length = 0;
    for (let index = 0; index < count; index += 1) {
      length = (length << 8) | buffer[offset];
      offset += 1;
    }
  }
  assert.ok(offset + length <= buffer.length, 'truncated DER value');
  return {
    tag,
    start,
    content: buffer.subarray(offset, offset + length),
    end: offset + length,
  };
}

function derChildren(buffer) {
  const children = [];
  let offset = 0;
  while (offset < buffer.length) {
    const child = readTlv(buffer, offset);
    children.push(child);
    offset = child.end;
  }
  return children;
}

function derLength(length) {
  if (length < 0x80) return Buffer.from([length]);
  const bytes = [];
  let remaining = length;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining >>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTlv(tag, content) {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function spnegoResponse(token, state) {
  const fields = [];
  if (state !== undefined) {
    fields.push(derTlv(0xa0, derTlv(0x0a, Buffer.from([state]))));
  }
  if (token && token.length > 0) {
    fields.push(derTlv(0xa2, derTlv(0x04, token)));
  }
  return derTlv(0xa1, derTlv(0x30, Buffer.concat(fields)));
}

function parseSpnegoInitial(token) {
  const outer = readTlv(token);
  assert.equal(outer.tag, 0x60);
  assert.equal(outer.end, token.length);
  const outerChildren = derChildren(outer.content);
  assert.equal(outerChildren.length, 2);
  assert.equal(outerChildren[0].tag, 0x06);
  assert.equal(outerChildren[0].content.toString('hex'), '2b0601050502');
  assert.equal(outerChildren[1].tag, 0xa0);
  const negInit = derChildren(outerChildren[1].content);
  assert.equal(negInit[0].tag, 0x30);
  const fields = derChildren(negInit[0].content);
  const mechTypesField = fields.find((entry) => entry.tag === 0xa0);
  const mechTokenField = fields.find((entry) => entry.tag === 0xa2);
  assert.ok(mechTypesField && mechTokenField, 'SPNEGO initial token fields missing');
  const mechList = derChildren(mechTypesField.content);
  assert.equal(mechList[0].tag, 0x30);
  const mechanisms = derChildren(mechList[0].content);
  assert.ok(
    mechanisms.some((entry) => entry.tag === 0x06 && entry.content.toString('hex') === '2b06010401823702020a'),
    'NTLM mechanism OID missing from SPNEGO mech list',
  );
  const octet = derChildren(mechTokenField.content);
  assert.equal(octet[0].tag, 0x04);
  return octet[0].content;
}

function parseSpnegoResponseToken(token) {
  const outer = readTlv(token);
  assert.equal(outer.tag, 0xa1);
  assert.equal(outer.end, token.length);
  const wrapper = derChildren(outer.content);
  assert.equal(wrapper[0].tag, 0x30);
  const fields = derChildren(wrapper[0].content);
  const tokenField = fields.find((entry) => entry.tag === 0xa2);
  if (!tokenField) return Buffer.alloc(0);
  const octet = derChildren(tokenField.content);
  assert.equal(octet[0].tag, 0x04);
  return octet[0].content;
}

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = Buffer.alloc(20);
  const descriptor = openSync(file, 'r');
  try {
    assert.equal(readSync(descriptor, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(descriptor);
  }
  assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', `${file} must be ELF`);
  assert.equal(header[4], 2, `${file} must be 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

function assertNoSymlinks(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const file = join(directory, entry.name);
    assert.equal(entry.isSymbolicLink(), false, `published package contains symlink ${relative(directory, file)}`);
    if (entry.isDirectory()) assertNoSymlinks(file);
  }
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  resolvePackage,
}) {
  const previousEnv = new Map(envNames.map((name) => [name, process.env[name]]));
  try {
    const manifestPath = resolvePackage(`${upstream}/package.json`);
    const packageRoot = dirname(manifestPath);
    const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
    assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
    assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
    assert.equal(pkg.main, 'dist/index.js');
    assert.equal(pkg.gypfile, false);
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assert.equal(pkg.devDependencies, undefined, 'development dependencies must be removed');
    assert.equal(typeof pkg.dependencies?.debug, 'string');
    assert.equal(typeof pkg.dependencies?.['node-gyp-build'], 'string');
    assert.deepEqual(pkg.files, ['dist', 'native/prebuilds', 'README.md', 'LICENSE']);
    assert.equal(existsSync(join(packageRoot, 'src')), false, 'Windows-only source tree must not be installed');
    assert.match(readFileSync(join(packageRoot, 'README.md'), 'utf8'), /OpenHarmony/);
    assertNoSymlinks(packageRoot);
    for (const prebuilt of [
      join('native', 'prebuilds', 'win32-ia32', 'node.node'),
      join('native', 'prebuilds', 'win32-x64', 'node.node'),
    ]) {
      const stat = lstatSync(join(packageRoot, prebuilt));
      assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, `missing ${prebuilt}`);
    }

    const loaderSource = readFileSync(join(packageRoot, 'dist', 'win-sso.js'), 'utf8');
    assert.match(loaderSource, /process\.platform === "openharmony"/);
    assert.ok(
      loaderSource.includes('../native/prebuilds/openharmony-arm64/win-sso.node'),
      'loader must select the packaged OpenHarmony addon',
    );
    const osSource = readFileSync(join(packageRoot, 'dist', 'os-supported.js'), 'utf8');
    assert.match(osSource, /platform\(\) === "openharmony"/);

    assertAarch64Elf(join(packageRoot, nativeAddon));
    for (const library of bundledLibraries) {
      const libraryPath = join(packageRoot, nativeRelative, library);
      assertAarch64Elf(libraryPath);
      const dynamic = execFileSync('llvm-readelf', ['-d', libraryPath], { encoding: 'utf8' });
      assert.match(dynamic, /RUNPATH.*\[\$ORIGIN\]/);
    }

    assert.equal(
      md4(Buffer.from('Password', 'utf16le')).toString('hex'),
      'a4f49c406510bdcab6824ee7c30fd852',
      'test MD4 implementation does not match the NTLM password vector',
    );
    const ntHash = Buffer.from('a4f49c406510bdcab6824ee7c30fd852', 'hex');
    const domain = 'TESTDOMAIN';
    const user = 'alice';
    const responseKey = hmacMd5(ntHash, Buffer.from(`${user.toUpperCase()}${domain}`, 'utf16le'));

    process.env.WIN_SSO_DOMAIN = domain;
    process.env.WIN_SSO_USERNAME = user;
    process.env.WIN_SSO_PASSWORD = 'Password';
    process.env.WIN_SSO_WORKSTATION = 'OHOST';
    delete process.env.WIN_SSO_NT_HASH;
    process.env.KRB5CCNAME = 'FILE:/nonexistent/win-sso-test-ccache';

    const api = requirePackage(upstream);
    assert.equal(typeof api.WinSso, 'function');
    assert.equal(typeof api.osSupported, 'function');
    assert.equal(api.osSupported(), true);

    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const addonPath = join(packageRoot, nativeAddon);
    assert.ok(
      Object.keys(projectRequire.cache).some((file) => realpathSync(file) === realpathSync(addonPath)),
      'loader did not select the packaged OpenHarmony addon',
    );
    const sharedObjects = process.report.getReport().sharedObjects.map((file) => realpathSync(file));
    for (const library of bundledLibraries) {
      const bundledPath = realpathSync(join(packageRoot, nativeRelative, library));
      assert.ok(
        sharedObjects.includes(bundledPath),
        `bundled ${library} was not loaded from the package: ${sharedObjects.join(', ')}`,
      );
    }

    assert.equal(api.WinSso.getLogonUserName(), `${domain}\\${user}`);
    delete process.env.WIN_SSO_DOMAIN;
    delete process.env.WIN_SSO_USERNAME;
    const fallbackName = api.WinSso.getLogonUserName();
    assert.ok(fallbackName.length > 0 && fallbackName.includes('\\'));
    process.env.WIN_SSO_DOMAIN = domain;
    process.env.WIN_SSO_USERNAME = user;

    assert.throws(
      () => new api.WinSso('Bogus', undefined, undefined, undefined),
      /Unsupported security package/,
    );
    assert.throws(() => new api.WinSso(), /Wrong argument types/);

    const type1 = new api.WinSso('NTLM', undefined, undefined, undefined);
    const requestHeader = type1.createAuthRequestHeader();
    assert.ok(requestHeader.startsWith('NTLM '));
    const type1Token = Buffer.from(requestHeader.slice(5), 'base64');
    assert.deepEqual(
      type1Token.subarray(0, 12),
      Buffer.from('NTLMSSP\0\x01\0\0\0', 'latin1'),
    );
    const parsedType1 = parseType1(type1Token);
    assert.ok((parsedType1.flags & 0x00080000) !== 0);
    assert.ok((parsedType1.flags & 0x00800000) !== 0);
    assert.equal(parsedType1.domain, domain);
    assert.equal(parsedType1.workstation, 'OHOST');
    assert.deepEqual(type1.createAuthRequest(), type1Token, 'repeated request must be stable');
    type1.freeAuthContext();
    assert.throws(() => type1.createAuthRequest(), /AuthContext not found/);
    type1.freeAuthContext();

    const challenge = Buffer.from('0123456789abcdef', 'hex');
    const targetInfo = buildAvPairs([
      [2, Buffer.from(domain, 'utf16le')],
      [1, Buffer.from('SERVER', 'utf16le')],
      [3, Buffer.from('server.example.test', 'utf16le')],
      [7, Buffer.from('0011223344556677', 'hex')],
    ]);
    const serverFlags = 0x00000001 | 0x00000200 | 0x00008000 | 0x00080000 |
      0x00800000 | 0x20000000 | 0x40000000 | 0x80000000;
    const type2 = buildType2({
      challenge,
      flags: serverFlags,
      targetName: Buffer.from('SERVER', 'utf16le'),
      targetInfo,
    });
    const fakePeerCert = { fingerprint256 };

    const ntlm = new api.WinSso('NTLM', 'server.example.test', fakePeerCert, undefined);
    ntlm.createAuthRequest();
    const responseHeader = ntlm.createAuthResponseHeader(
      `NTLM ${type2.toString('base64')}`,
    );
    assert.ok(responseHeader.startsWith('NTLM '));
    const type3Token = Buffer.from(responseHeader.slice(5), 'base64');
    assert.deepEqual(
      type3Token.subarray(0, 12),
      Buffer.from('NTLMSSP\0\x03\0\0\0', 'latin1'),
    );
    verifyType3(parseType3(type3Token), {
      challenge,
      responseKey,
      domain,
      user,
      workstation: 'OHOST',
      channelBindings: channelBindingHash(),
      keyExchange: true,
    });
    ntlm.freeAuthContext();

    delete process.env.WIN_SSO_PASSWORD;
    process.env.WIN_SSO_NT_HASH = ntHash.toString('hex');
    const hashed = new api.WinSso('NTLM', 'server.example.test', undefined, undefined);
    hashed.createAuthRequest();
    const hashedResponse = hashed.createAuthResponse(
      Buffer.from(`NTLM ${type2.toString('base64')}`),
    );
    verifyType3(parseType3(hashedResponse), {
      challenge,
      responseKey,
      domain,
      user,
      workstation: 'OHOST',
      channelBindings: undefined,
      keyExchange: true,
    });
    hashed.freeAuthContext();

    delete process.env.WIN_SSO_NT_HASH;
    process.env.WIN_SSO_PASSWORD = 'Password';
    const noKeyExchangeFlags = serverFlags & ~0x40000000;
    const noKeyExchangeType2 = buildType2({
      challenge,
      flags: noKeyExchangeFlags,
      targetInfo,
    });
    const noKeyExchange = new api.WinSso('NTLM', 'server.example.test', undefined, undefined);
    noKeyExchange.createAuthRequest();
    verifyType3(
      parseType3(noKeyExchange.createAuthResponse(
        Buffer.from(`NTLM ${noKeyExchangeType2.toString('base64')}`),
      )),
      {
        challenge,
        responseKey,
        domain,
        user,
        workstation: 'OHOST',
        channelBindings: undefined,
        keyExchange: false,
      },
    );
    noKeyExchange.freeAuthContext();

    delete process.env.WIN_SSO_PASSWORD;
    const withoutPassword = new api.WinSso('NTLM', 'server.example.test', undefined, undefined);
    withoutPassword.createAuthRequest();
    assert.throws(
      () => withoutPassword.createAuthResponse(Buffer.from(`NTLM ${type2.toString('base64')}`)),
      /NTLM credentials are not configured/,
    );
    withoutPassword.freeAuthContext();
    process.env.WIN_SSO_PASSWORD = 'Password';

    const ntlmV1Header = 'NTLM TlRMTVNTUAACAAAAAAAAAAAoAAABggAAASNFZ4mrze8AAAAAAAAAAA==';
    const legacy = new api.WinSso('NTLM', 'MosIsley.ursa.minor', undefined, undefined);
    legacy.createAuthRequest();
    assert.throws(
      () => legacy.createAuthResponse(ntlmV1Header),
      /Could not create NTLM type 3 message\. Incoming type 2 message uses NTLMv1/,
    );
    assert.throws(
      () => legacy.createAuthResponse('NOT NTLM AT ALL'),
      /Invalid input token, missing NTLM prefix/,
    );
    assert.throws(
      () => legacy.createAuthResponse(`NTLM ${Buffer.from('garbage').toString('base64')}`),
      /Could not init security context/,
    );
    legacy.freeAuthContext();

    const negotiate = new api.WinSso('Negotiate', 'server.example.test', fakePeerCert, undefined);
    const negotiateHeader = negotiate.createAuthRequestHeader();
    assert.ok(negotiateHeader.startsWith('Negotiate '));
    const negotiateInitial = Buffer.from(negotiateHeader.slice(10), 'base64');
    const spnegoType1 = parseSpnegoInitial(negotiateInitial);
    assert.deepEqual(
      spnegoType1.subarray(0, 12),
      Buffer.from('NTLMSSP\0\x01\0\0\0', 'latin1'),
    );
    assert.deepEqual(negotiate.createAuthRequest(), negotiateInitial);
    const negotiateResponseHeader = negotiate.createAuthResponseHeader(
      `Negotiate ${spnegoResponse(type2, 1).toString('base64')}`,
    );
    assert.ok(negotiateResponseHeader.startsWith('Negotiate '));
    const negotiateResponse = Buffer.from(negotiateResponseHeader.slice(10), 'base64');
    const wrappedType3 = parseSpnegoResponseToken(negotiateResponse);
    verifyType3(parseType3(wrappedType3), {
      challenge,
      responseKey,
      domain,
      user,
      workstation: 'OHOST',
      channelBindings: channelBindingHash(),
      keyExchange: true,
    });
    const completedHeader = negotiate.createAuthResponseHeader(
      `Negotiate ${spnegoResponse(Buffer.alloc(0), 0).toString('base64')}`,
    );
    assert.equal(completedHeader, '');
    assert.throws(
      () => negotiate.createAuthResponse(`Negotiate ${spnegoResponse(Buffer.alloc(0), 2).toString('base64')}`),
      /rejected/,
    );
    assert.throws(
      () => negotiate.createAuthResponse('Negotiate !!!not-base64!!!'),
      /Could not init security context/,
    );
    negotiate.freeAuthContext();

    const rawNegotiate = new api.WinSso('Negotiate', undefined, undefined, 0x0002 | 0x0008);
    rawNegotiate.createAuthRequest();
    const rawResponse = rawNegotiate.createAuthResponseHeader(
      `Negotiate ${type2.toString('base64')}`,
    );
    assert.ok(rawResponse.startsWith('Negotiate '));
    const rawType3 = Buffer.from(rawResponse.slice(10), 'base64');
    assert.deepEqual(
      rawType3.subarray(0, 12),
      Buffer.from('NTLMSSP\0\x03\0\0\0', 'latin1'),
    );
    rawNegotiate.freeAuthContext();

    const first = new api.WinSso('NTLM', undefined, undefined, undefined);
    const second = new api.WinSso('NTLM', undefined, undefined, undefined);
    first.createAuthRequest();
    second.createAuthRequest();
    assert.ok(second.createAuthRequestHeader().startsWith('NTLM '));
    first.freeAuthContext();
    assert.ok(second.createAuthRequestHeader().startsWith('NTLM '));
    second.freeAuthContext();

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        packageLayout: true,
        addonLoaded: true,
        bundledKerberosRuntime: true,
        osSupported: true,
        logonName: true,
        ntlmType1: true,
        ntlmv2: true,
        channelBinding: true,
        ntHash: true,
        keyExchange: true,
        ntlmv1Error: true,
        invalidTokenErrors: true,
        missingCredentials: true,
        lifecycle: true,
        contextIsolation: true,
        negotiateSpnego: true,
        negotiateResponse: true,
        negotiateComplete: true,
        negotiateRejected: true,
      },
      assets: [],
    };
  } finally {
    for (const [name, value] of previousEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}
