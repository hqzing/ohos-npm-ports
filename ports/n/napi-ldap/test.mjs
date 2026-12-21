// @test-platforms: openharmony
// @test-platform-reason: Upstream 1.0.4 only ships x86_64 glibc/macOS static OpenLDAP archives and has no OpenHarmony build path, so the port ships a source-built OpenHarmony addon and verifies it on OpenHarmony.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';

const upstream = 'napi-ldap';
const portPackage = '@ohos-npm-ports/napi-ldap';
const runtimeLibraries = [
  'libcrypto.so.4',
  'libldap.so.2',
  'liblber.so.2',
  'libsasl2.so.3',
  'libssl.so.4',
];

function readLength(buffer, offset) {
  if (offset >= buffer.length) return null;
  const first = buffer[offset];
  if (first < 0x80) return { length: first, next: offset + 1 };
  const width = first & 0x7f;
  if (width === 0 || width > 4 || offset + 1 + width > buffer.length) return null;
  let length = 0;
  for (let index = 0; index < width; index += 1) {
    length = length * 256 + buffer[offset + 1 + index];
  }
  return { length, next: offset + 1 + width };
}

function encodeLength(length) {
  if (length < 0x80) return Buffer.from([length]);
  const bytes = [];
  let remaining = length;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining = Math.floor(remaining / 256);
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function tlv(tag, content) {
  return Buffer.concat([Buffer.from([tag]), encodeLength(content.length), content]);
}

function berInteger(value) {
  if (value === 0) return tlv(0x02, Buffer.from([0]));
  const bytes = [];
  let remaining = value;
  while (remaining > 0) {
    bytes.unshift(remaining & 0xff);
    remaining = Math.floor(remaining / 256);
  }
  if (bytes[0] & 0x80) bytes.unshift(0);
  return tlv(0x02, Buffer.from(bytes));
}

function berEnumerated(value) {
  return tlv(0x0a, Buffer.from([value]));
}

function berOctetString(value) {
  const bytes = Buffer.isBuffer(value) ? value : Buffer.from(value, 'utf8');
  return tlv(0x04, bytes);
}

function readTLV(buffer, offset = 0) {
  if (offset + 1 >= buffer.length) return null;
  const tag = buffer[offset];
  const length = readLength(buffer, offset + 1);
  if (!length) return null;
  const end = length.next + length.length;
  if (end > buffer.length) return null;
  return { tag, content: buffer.subarray(length.next, end), end };
}

function decodeInteger(content) {
  let value = 0;
  for (const byte of content) value = value * 256 + byte;
  return value;
}

function parseMessages(buffer) {
  const messages = [];
  let offset = 0;
  while (offset < buffer.length) {
    const message = readTLV(buffer, offset);
    if (!message) break;
    if (message.tag !== 0x30) throw new Error('Expected LDAPMessage SEQUENCE');
    const id = readTLV(message.content, 0);
    if (!id || id.tag !== 0x02) throw new Error('Missing LDAP message ID');
    const operation = readTLV(message.content, id.end);
    if (!operation) throw new Error('Missing LDAP protocol operation');
    messages.push({
      messageId: decodeInteger(id.content),
      opTag: operation.tag,
      opContent: operation.content,
    });
    offset = message.end;
  }
  return { messages, rest: buffer.subarray(offset) };
}

function ldapMessage(messageId, operation) {
  return tlv(0x30, Buffer.concat([berInteger(messageId), operation]));
}

function ldapResult(messageId, responseTag, code = 0, diagnostic = '') {
  return ldapMessage(
    messageId,
    tlv(
      responseTag,
      Buffer.concat([berEnumerated(code), berOctetString(''), berOctetString(diagnostic)]),
    ),
  );
}

function searchEntry(messageId, dn, attributes) {
  const partialAttributes = attributes.map(([name, values]) =>
    tlv(
      0x30,
      Buffer.concat([
        berOctetString(name),
        tlv(0x31, Buffer.concat(values.map((value) => berOctetString(value)))),
      ]),
    ),
  );
  return ldapMessage(
    messageId,
    tlv(
      0x64,
      Buffer.concat([berOctetString(dn), tlv(0x30, Buffer.concat(partialAttributes))]),
    ),
  );
}

function handleMessage(socket, { messageId, opTag, opContent }, state) {
  if (opTag === 0x60) {
    let cursor = 0;
    const version = readTLV(opContent, cursor);
    const name = readTLV(opContent, version.end);
    const auth = readTLV(opContent, name.end);
    const dn = name.content.toString('utf8');
    const password = auth.tag === 0x80 ? auth.content.toString('utf8') : '';
    state.binds.push({ dn, password });
    const success =
      dn === '' ||
      (dn === 'cn=admin,dc=example,dc=org' && password === 'secret') ||
      (dn === 'cn=Babs Jensen,dc=example,dc=org' && password === 'secret');
    socket.write(ldapResult(messageId, 0x61, success ? 0 : 49, success ? '' : 'Invalid credentials'));
    return;
  }
  if (opTag === 0x63) {
    const base = readTLV(opContent, 0);
    const search = { base: base.content.toString('utf8') };
    state.searches.push(search);
    const responses = [];
    if (search.base === 'dc=example,dc=org') {
      responses.push(
        searchEntry(messageId, 'cn=Babs Jensen,dc=example,dc=org', [
          ['cn', ['Babs Jensen']],
          ['sn', ['Jensen']],
          ['objectGUID', [Buffer.from([0x01, 0x02, 0x00, 0xff])]],
          ['description', ['OpenHarmony LDAP port']],
        ]),
      );
    } else if (search.base === '') {
      responses.push(searchEntry(messageId, '', [['namingContexts', ['dc=example,dc=org']]]));
    }
    responses.push(ldapResult(messageId, 0x65));
    socket.write(Buffer.concat(responses));
    return;
  }
  if (opTag === 0x66) {
    const dn = readTLV(opContent, 0).content.toString('utf8');
    state.operations.push({ type: 'modify', dn });
    socket.write(ldapResult(messageId, 0x67));
    return;
  }
  if (opTag === 0x68) {
    const dn = readTLV(opContent, 0).content.toString('utf8');
    state.operations.push({ type: 'add', dn });
    socket.write(ldapResult(messageId, 0x69));
    return;
  }
  if (opTag === 0x4a) {
    state.operations.push({ type: 'delete', dn: opContent.toString('utf8') });
    socket.write(ldapResult(messageId, 0x6b));
    return;
  }
  if (opTag === 0x6c) {
    const dn = readTLV(opContent, 0);
    const rdn = readTLV(opContent, dn.end);
    state.operations.push({
      type: 'rename',
      dn: dn.content.toString('utf8'),
      newRdn: rdn.content.toString('utf8'),
    });
    socket.write(ldapResult(messageId, 0x6d));
    return;
  }
  if (opTag === 0x77) {
    socket.write(ldapResult(messageId, 0x78));
    return;
  }
  if (opTag === 0x42) {
    socket.end();
  }
}

function createMockLdapServer() {
  const state = { binds: [], searches: [], operations: [] };
  const sockets = new Set();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    let pending = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      pending = Buffer.concat([pending, chunk]);
      let parsed;
      try {
        parsed = parseMessages(pending);
      } catch (error) {
        socket.destroy(error);
        return;
      }
      pending = parsed.rest;
      for (const message of parsed.messages) {
        try {
          handleMessage(socket, message, state);
        } catch (error) {
          socket.destroy(error);
          return;
        }
      }
    });
  });
  return { server, state, sockets };
}

export default async function test({ projectDir, requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  let packagedFiles = [];
  if (mode === 'overrides') {
    assert.equal(pkg.main, 'main.js');
    assert.equal(pkg.gypfile, false);
    assert.equal(pkg.scripts, undefined);
    assert.deepEqual(pkg.files, ['main.js', 'LDAPError.js', 'build/Release', 'LICENSE', 'README.md']);
    assert.ok(pkg.dependencies?.bindings, 'bindings runtime dependency is missing');
    assert.equal(Object.keys(pkg.devDependencies ?? {}).length, 0);
    for (const excluded of ['binding.gyp', 'deps', 'cnx.c', 'test']) {
      assert.equal(existsSync(join(packageDir, excluded)), false, `${excluded} must not be installed`);
    }

    const releaseDir = join(packageDir, 'build', 'Release');
    const expected = [...runtimeLibraries, 'napi_ldap.node'].sort();
    packagedFiles = readdirSync(releaseDir).sort();
    assert.deepEqual(packagedFiles, expected);
    for (const name of expected) {
      const file = join(releaseDir, name);
      const stat = lstatSync(file);
      assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, `${name} must be a regular file`);
      assert.equal(stat.mode & 0o111, 0, `${name} must not be executable`);
      const bytes = readFileSync(file);
      const header = bytes.subarray(0, 20);
      assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${name} must be ELF`);
      assert.equal(header[4], 2, `${name} must be 64-bit`);
      assert.equal(header[5], 1, `${name} must be little-endian`);
      assert.equal(header.readUInt16LE(18), 183, `${name} must target AArch64`);
      assert.ok(bytes.includes(Buffer.from('.note.ohos.ident')), `${name} must be linked for OpenHarmony`);
    }
    const addonBytes = readFileSync(join(releaseDir, 'napi_ldap.node'));
    assert.ok(addonBytes.includes(Buffer.from('napi_register_module_v1')), 'addon is missing N-API entry point');
    const loaderSource = readFileSync(join(packageDir, 'main.js'), 'utf8');
    assert.ok(loaderSource.includes('require("bindings")("napi_ldap")'));
  }

  const LDAP = requirePackage(upstream);
  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const packageRealDir = realpathSync(packageDir);
  const addonPath = join(packageRealDir, 'build', 'Release', 'napi_ldap.node');
  const loadedNativeModules = Object.keys(projectRequire.cache)
    .filter((file) => file.endsWith('.node'))
    .map((file) => realpathSync(file));
  assert.ok(loadedNativeModules.includes(addonPath), `loader did not select the packaged addon: ${loadedNativeModules.join(', ')}`);
  const loadedMaps = readFileSync('/proc/self/maps', 'utf8');
  assert.ok(loadedMaps.includes(addonPath), 'packaged addon is not mapped into the process');
  for (const library of runtimeLibraries) {
    assert.ok(
      loadedMaps.includes(join(packageRealDir, 'build', 'Release', library)),
      `bundled runtime library was not loaded: ${library}`,
    );
  }

  for (const [name, value] of Object.entries({
    BASE: 0,
    ONELEVEL: 1,
    SUBTREE: 2,
    SUBORDINATE: 3,
    DEFAULT: 4,
    LDAP_OPT_X_TLS_NEVER: 0,
    LDAP_OPT_X_TLS_HARD: 1,
    LDAP_OPT_X_TLS_DEMAND: 2,
    LDAP_OPT_X_TLS_ALLOW: 3,
    LDAP_OPT_X_TLS_TRY: 4,
  })) {
    assert.equal(LDAP[name], value, `unexpected LDAP.${name}`);
  }
  const escapedError = new LDAP.LDAPError('boom');
  assert.ok(escapedError instanceof Error);
  assert.equal(escapedError.message, 'boom');
  assert.equal(LDAP.stringEscapeFilter('StarCorp*'), 'StarCorp\\2A');
  assert.equal(LDAP.escapefn('filter', '(objectClass=%s)')('StarCorp*'), '(objectClass=StarCorp\\2A)');
  assert.equal(
    LDAP.escapefn('filter', '(cn=%s)')('*)|(password=*)'),
    '(cn=\\2A\\29|\\28password=\\2A\\29)',
  );
  assert.equal(LDAP.escapefn('dn', '#dc=%s,dc=%s')('#foo', 'bar;baz'), '#dc=#foo,dc=bar\\;baz');

  const { server, state, sockets } = createMockLdapServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  let ldap;
  let summary;
  try {
    let connected = false;
    await new Promise((resolve, reject) => {
      ldap = new LDAP(
        {
          uri: `ldap://127.0.0.1:${port}`,
          base: 'dc=example,dc=org',
          attrs: '*',
          timeout: 5000,
          ntimeout: 5000,
          connect() {
            connected = true;
          },
          disconnect() {},
        },
        (err) => (err ? reject(err) : resolve()),
      );
    });
    assert.equal(connected, true, 'connect callback was not invoked');
    assert.equal(ldap.tlsactive(), 0);

    const bindError = await new Promise((resolve) => {
      ldap.bind({ binddn: 'cn=admin,dc=example,dc=org', password: 'secret' }, (err) => resolve(err));
    });
    assert.equal(bindError, undefined);
    const invalidBindError = await new Promise((resolve) => {
      ldap.bind({ binddn: 'cn=admin,dc=example,dc=org', password: 'wrong' }, (err) => resolve(err));
    });
    assert.ok(invalidBindError instanceof LDAP.LDAPError);
    assert.match(invalidBindError.message, /Invalid credentials/);
    assert.ok(state.binds.some((entry) => entry.dn === 'cn=admin,dc=example,dc=org' && entry.password === 'secret'));
    assert.ok(state.binds.some((entry) => entry.dn === 'cn=admin,dc=example,dc=org' && entry.password === 'wrong'));

    const search = (options) =>
      new Promise((resolve, reject) => {
        ldap.search(options, (err, data) => (err ? reject(err) : resolve(data)));
      });
    const entries = await search({
      base: 'dc=example,dc=org',
      filter: '(cn=babs)',
      scope: LDAP.SUBTREE,
      attrs: 'cn sn objectGUID description',
    });
    assert.equal(entries.length, 1);
    assert.equal(entries[0].dn, 'cn=Babs Jensen,dc=example,dc=org');
    assert.deepEqual(entries[0].cn, ['Babs Jensen']);
    assert.deepEqual(entries[0].sn, ['Jensen']);
    assert.deepEqual(entries[0].description, ['OpenHarmony LDAP port']);
    assert.equal(entries[0].objectGUID.length, 1);
    assert.ok(Buffer.isBuffer(entries[0].objectGUID[0]));
    assert.deepEqual([...entries[0].objectGUID[0]], [0x01, 0x02, 0x00, 0xff]);
    assert.equal(state.searches.at(-1).base, 'dc=example,dc=org');

    const rootDse = await search({
      base: '',
      scope: LDAP.BASE,
      filter: '(objectClass=*)',
      attrs: '+',
    });
    assert.equal(rootDse.length, 1);
    assert.deepEqual(rootDse[0].namingContexts, ['dc=example,dc=org']);
    const empty = await search({ base: 'ou=empty,dc=example,dc=org', filter: '(objectClass=*)' });
    assert.equal(empty.length, 0);

    const operation = (method, ...args) =>
      new Promise((resolve, reject) => {
        ldap[method](...args, (err) => (err ? reject(err) : resolve()));
      });
    await operation('add', 'cn=Test User,dc=example,dc=org', [
      { attr: 'cn', vals: ['Test User'] },
      { attr: 'sn', vals: ['User'] },
    ]);
    await operation('modify', 'cn=Test User,dc=example,dc=org', [
      { op: 'replace', attr: 'sn', vals: ['Updated'] },
    ]);
    await operation('rename', 'cn=Test User,dc=example,dc=org', 'cn=Renamed User');
    await operation('delete', 'cn=Renamed User,dc=example,dc=org');
    assert.deepEqual(state.operations, [
      { type: 'add', dn: 'cn=Test User,dc=example,dc=org' },
      { type: 'modify', dn: 'cn=Test User,dc=example,dc=org' },
      { type: 'rename', dn: 'cn=Test User,dc=example,dc=org', newRdn: 'cn=Renamed User' },
      { type: 'delete', dn: 'cn=Renamed User,dc=example,dc=org' },
    ]);

    assert.throws(() => ldap.bind({ binddn: 1, password: 'x' }, () => {}), LDAP.LDAPError);
    assert.throws(() => ldap.saslbind({ realm: 0 }, () => {}), LDAP.LDAPError);

    summary = {
      name: pkg.name,
      version: pkg.version,
      packagedFiles,
      bind: true,
      invalidBind: invalidBindError.message,
      searchEntries: entries.length,
      binaryAttribute: entries[0].objectGUID[0].length,
      rootDse: rootDse.length,
      emptySearch: empty.length,
      crud: state.operations.map((item) => item.type),
      escaping: true,
      tlsActive: ldap.tlsactive(),
    };
  } finally {
    if (ldap) {
      try {
        ldap.close();
      } catch {
        // The connection may already be closed after a test failure.
      }
    }
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
  return { result: summary, assets: [] };
}
