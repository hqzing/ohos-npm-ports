import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = 'kerberos';
const portPackage = '@ohos-npm-ports/kerberos';

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage('kerberos/package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const kerberos = requirePackage('kerberos');
  assert.equal(kerberos.version, pkg.version);
  for (const name of ['initializeClient', 'initializeServer', 'principalDetails', 'checkPassword']) {
    assert.equal(typeof kerberos[name], 'function');
  }
  assert.equal(kerberos.definedNapiVersion(), '9');

  const flags = {
    GSS_C_DELEG_FLAG: 1,
    GSS_C_MUTUAL_FLAG: 2,
    GSS_C_REPLAY_FLAG: 4,
    GSS_C_SEQUENCE_FLAG: 8,
    GSS_C_CONF_FLAG: 16,
    GSS_C_INTEG_FLAG: 32,
    GSS_C_ANON_FLAG: 64,
    GSS_C_PROT_READY_FLAG: 128,
    GSS_C_TRANS_FLAG: 256,
    GSS_C_NO_OID: 0,
    GSS_MECH_OID_KRB5: 9,
    GSS_MECH_OID_SPNEGO: 6,
  };
  for (const [name, value] of Object.entries(flags)) {
    assert.equal(kerberos[name], value);
  }

  const { loadBindings } = requirePackage('kerberos/lib/util');
  const binding = loadBindings();
  assert.equal(typeof binding.KerberosClient, 'function');
  assert.equal(typeof binding.KerberosServer, 'function');
  assert.equal(typeof binding.initializeClient, 'function');
  assert.match(String(binding.definedNapiVersion), /\[native code\]/);

  const packageDir = dirname(manifestPath);
  const prebuilt = join(
    packageDir,
    'prebuilds',
    `${process.platform}-${process.arch}`,
    'kerberos.node'
  );
  if (existsSync(prebuilt)) {
    assert.equal(binding, requirePackage(prebuilt), 'loader must select the bundled prebuild');
  }
  if (process.platform === 'openharmony') {
    assert.ok(existsSync(prebuilt), 'missing OpenHarmony prebuild');
    for (const library of [
      'libgssapi_krb5.so.2',
      'libkrb5.so.3',
      'libk5crypto.so.3',
      'libkrb5support.so.0',
      'libcom_err.so.3',
    ]) {
      assert.ok(
        existsSync(join(dirname(prebuilt), library)),
        `missing bundled OpenHarmony library: ${library}`
      );
    }
  }

  let typeErrors = 0;
  const expectTypeError = async (factory) => {
    await assert.rejects(factory, TypeError);
    typeErrors += 1;
  };
  await expectTypeError(() => kerberos.initializeClient(42));
  await expectTypeError(() => kerberos.initializeServer(42));
  await expectTypeError(() => kerberos.principalDetails(42, 'localhost'));
  await expectTypeError(() => kerberos.principalDetails('host', 42));
  await expectTypeError(() => kerberos.checkPassword(42, 'password', 'host'));
  await expectTypeError(() => kerberos.checkPassword('user', 42, 'host'));
  await expectTypeError(() => kerberos.checkPassword('user', 'password', 42));
  await expectTypeError(() => kerberos.checkPassword('user', 'password', 'host', 42));

  const client = await kerberos.initializeClient('host@localhost');
  assert.equal(client instanceof binding.KerberosClient, true);
  assert.equal(client.username, null);
  assert.equal(client.response, null);
  assert.equal(client.responseConf, 0);
  assert.equal(client.contextComplete, false);
  await expectTypeError(() => client.step(42));
  await expectTypeError(() => client.wrap(42));
  await expectTypeError(() => client.unwrap(42));

  let serverInitialized = false;
  if (process.platform === 'win32') {
    await assert.rejects(kerberos.initializeServer(''), /not implemented yet for windows/i);
  } else {
    const server = await kerberos.initializeServer('');
    assert.equal(server instanceof binding.KerberosServer, true);
    assert.equal(server.username, null);
    assert.equal(server.response, null);
    assert.equal(server.targetName, null);
    assert.equal(server.contextComplete, false);
    await expectTypeError(() => server.step(42));
    await assert.rejects(() => server.step(''), /challenge/i);
    serverInitialized = true;
  }

  await assert.rejects(
    () => kerberos.principalDetails('host', 'kerberos-port-test.invalid'),
    Error
  );

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      napiVersion: '9',
      nativeBinding: true,
      clientInitialized: true,
      serverInitialized,
      typeErrors,
      principalDetailsRejected: true,
    },
    assets: [],
  };
}
