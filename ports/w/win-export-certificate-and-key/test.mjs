// @test-platforms: openharmony
// @test-platform-reason: Upstream is a Windows-only wincrypt addon, so this port replaces the Windows CA store with an OpenHarmony arm64 N-API addon backed by the OpenHarmony certificate and identity store implementation; functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import { createHash, createPublicKey, parsePKCS12, X509Certificate } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const upstream = 'win-export-certificate-and-key';
const portPackage = '@ohos-npm-ports/win-export-certificate-and-key';
const prebuildRelative = join('prebuilds', 'openharmony-arm64', 'win_export_cert.node');

const IDENTITY_CERT = `-----BEGIN CERTIFICATE-----
MIIB2jCCAYCgAwIBAgIUDRz438tYUxxq+OWZoH2xVgtWZVcwCgYIKoZIzj0EAwIw
UjELMAkGA1UEBhMCQ04xHzAdBgNVBAoMFk9wZW5IYXJtb255IFBvcnQgVGVzdHMx
IjAgBgNVBAMMGU9wZW5IYXJtb255IFRlc3QgSWRlbnRpdHkwIBcNMjYxMjIxMTMz
MTMxWhgPMjEyNjExMjcxMzMxMzFaMFIxCzAJBgNVBAYTAkNOMR8wHQYDVQQKDBZP
cGVuSGFybW9ueSBQb3J0IFRlc3RzMSIwIAYDVQQDDBlPcGVuSGFybW9ueSBUZXN0
IElkZW50aXR5MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAELVt3dxr5DlUZiiLV
fZPKOSVVFudfrEzh6gVnmHJUjJvZ3DK+crc4/SnOKBRduNTkih6taA/FXvj9D+87
TRi8W6MyMDAwHQYDVR0OBBYEFKWxY5su6RlVLHrawA+ecGprLOfMMA8GA1UdEwEB
/wQFMAMBAf8wCgYIKoZIzj0EAwIDSAAwRQIgA8BjcYCBh1lUqKpO+cKhT/Qfej5/
72A38zu8EK9qUGQCIQDWGp58tv0dAXSk31T+TzGMX9wMb2giY9Gt29A/ADEbIw==
-----END CERTIFICATE-----
`;

const IDENTITY_KEY = `-----BEGIN EC PRIVATE KEY-----
MHcCAQEEIMQAP6kjponS4YO0S3YrATqD2FGJPdM4L+Za6bz7VsQ/oAoGCCqGSM49
AwEHoUQDQgAELVt3dxr5DlUZiiLVfZPKOSVVFudfrEzh6gVnmHJUjJvZ3DK+crc4
/SnOKBRduNTkih6taA/FXvj9D+87TRi8Ww==
-----END EC PRIVATE KEY-----
`;

const ROOT_CERT = `-----BEGIN CERTIFICATE-----
MIIB0TCCAXigAwIBAgIUM2S/6gGM40t72+Z05QnWKaMUlIswCgYIKoZIzj0EAwIw
TjELMAkGA1UEBhMCQ04xHzAdBgNVBAoMFk9wZW5IYXJtb255IFBvcnQgVGVzdHMx
HjAcBgNVBAMMFU9wZW5IYXJtb255IFRlc3QgUm9vdDAgFw0yNjEyMjExMzMxMzFa
GA8yMTI2MTEyNzEzMzEzMVowTjELMAkGA1UEBhMCQ04xHzAdBgNVBAoMFk9wZW5I
YXJtb255IFBvcnQgVGVzdHMxHjAcBgNVBAMMFU9wZW5IYXJtb255IFRlc3QgUm9v
dDBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABLIFu3kVQ4tb3oJcLiw8lYtJ6+fS
rSFcTYjURacEDo3mgVb53NdYfMqcqJmvkRqqigTB06xerdCCtqXbKhUl/NOjMjAw
MB0GA1UdDgQWBBSN86aEDeS/N7qbnMDdGm9tTNrMyTAPBgNVHRMBAf8EBTADAQH/
MAoGCCqGSM49BAMCA0cAMEQCIBDRO0tudDH9Elg2Uk5DusPkWaq/hg7OwhwiMiba
vMaqAiBJH68IpMgQ7lQjJQ7sysqW5ulJZiH0GmRpJjrJnECB+Q==
-----END CERTIFICATE-----
`;

const IDENTITY_P12 = Buffer.from(`
MIIFBwIBAzCCBLUGCSqGSIb3DQEHAaCCBKYEggSiMIIEnjCCAwoGCSqGSIb3DQEHBqCCAvswggL3
AgEAMIIC8AYJKoZIhvcNAQcBMF8GCSqGSIb3DQEFDTBSMDEGCSqGSIb3DQEFDDAkBBB5UjtHkTJT
yOCYsqE7dbneAgIIADAMBggqhkiG9w0CCQUAMB0GCWCGSAFlAwQBKgQQoNIh+Vo115xuSwhQt8Cw
C4CCAoDqvWXbj/DvYPW7wJxeJG+hfUAv/1E+CiPTb0XpMzaK2aRpl5x6L93wxxd1CmK8TUa9gKrZ
xPzQGRAZjkaBqZMMencHnpYjG3OdJ/MSXyW/kpzKW3JNLl936lbx8gbxkapas42++EzqDhZIYp52
cS6CxJkYkqdEz8VHPkLRAou1/h/XFaxr4qXJNsaLWIBAYkItqGHwEK7IzYzI3XRlg94hGxdd2YUd
Ta5Ra52FIulx3oNh+JfMB4wbAXUbNwegZkEvBIDiWeU/SkGYnXu9+zL2RDtWLduz9itssgamhAht
6jHsYAO7RkowreYi8LxZ01ReVkrdTYQLWDPVEo3qFVC07aGOyTCyWAsjzAEvhALxBuD1auHdYOTw
k+FEdrLUWIkywIcqGkjGtkgVArvG9voxdGNO/V5mAEQDPP0XDr6DXdiBmNXqqLsD8kjRXpR+/8CD
OvzXEPg1mzpGbWsWUivUgiFPIPIFq7Ce4oRzoMvHveaEJwCexb4t/wa43KmZwP/RBv8U+t5mkA1h
uVGZI0M/pCZewG0nHhVEQ1EE92hq2ok9dr6Kc156wvNWCllo9e3uxXpKBGy5UXZzs1E+jCPEkaSL
6nB8hN0150S5yexGLtYGXUnk+OZxBj26ws81rK1MgqD8IGjrgrlgW1HlPbmOjfl2WlVwW6hoh9s+
Z9iNtte6SWpET/UwbDTmCpQH6SDVNDz71PZewwfSD1ZuFyevCs9K59oaf/7xRacHcHBFq1lV1tCz
S69MxWiEDdLWZNxMpsf2XCmp1P3v81evteidLm86PyEVue8SZYF3m/mJFQXv9Ow3eRH8PpMBswe4
e60gpnwqTHB/zJ85XmJsoPPLMIIBjAYJKoZIhvcNAQcBoIIBfQSCAXkwggF1MIIBcQYLKoZIhvcN
AQwKAQKggfcwgfQwXwYJKoZIhvcNAQUNMFIwMQYJKoZIhvcNAQUMMCQEEJmnDiuCl/qsYIFpUeff
regCAggAMAwGCCqGSIb3DQIJBQAwHQYJYIZIAWUDBAEqBBCxB+O8Lq2QAGWCO1gIZGcNBIGQ9lLV
KauemwMXjt4niCEYBb6qziBlBfZ+UN19Q7ATQ2rYKk7U63gizoyQSE6kVMD2MHcHxDJQzdH1mVXg
9EcNDcqzPDbg7kiE/VtrqN0upfdI2uN+xMz0WsncJ40VLJW+eHL9DrLgvNOOuubecWBWvZSYNxs5
KO5ORXRqMd4I5HdijD5CiJfllCp2W2IGtAnIMWgwIwYJKoZIhvcNAQkVMRYEFFo+Rd1UjWajB1VW
Bwi8+WSD/P5wMEEGCSqGSIb3DQEJFDE0HjIATwBwAGUAbgBIAGEAcgBtAG8AbgB5ACAAVABlAHMA
dAAgAEkAZABlAG4AdABpAHQAeTBJMDEwDQYJYIZIAWUDBAIBBQAEIBJGEfkeDSePM/EzoGttJKWv
vyTdfsTt5YLOgvb76GWpBBCKmm0q6To5/jIfP6u6DVSPAgIIAA==
`.replace(/\s+/g, ''), 'base64');

const ENV_NAMES = [
  'OHOS_CERTIFICATE_STORE_PATH',
  'OHOS_KEYCHAIN_PATH',
  'OHOS_KEYCHAIN_PASSPHRASE',
  'HOME',
];

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony prebuild must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony prebuild must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony prebuild must not be executable');
  const header = Buffer.alloc(20);
  const descriptor = openSync(file, 'r');
  try {
    assert.equal(readSync(descriptor, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(descriptor);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'addon must be ELF');
  assert.equal(header[4], 2, 'addon must be 64-bit ELF');
  assert.equal(header[5], 1, 'addon must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'addon must target AArch64');
}

function verifyPfx(pfx, passphrase, expectedRaw) {
  assert.ok(pfx instanceof Uint8Array, 'pfx must be a Uint8Array');
  const parsed = parsePKCS12(Buffer.from(pfx), { passphrase });
  assert.equal(parsed.certificate.raw.equals(expectedRaw), true, 'exported certificate mismatch');
  assert.equal(parsed.privateKey.asymmetricKeyType, 'ec');
  assert.deepEqual(
    createPublicKey(parsed.privateKey).export({ type: 'spki', format: 'der' }),
    new X509Certificate(expectedRaw).publicKey.export({ type: 'spki', format: 'der' }),
    'exported private key does not match certificate',
  );
}

function verifyCertificateOnlyPfx(pfx, passphrase, expectedRaw) {
  assert.ok(pfx instanceof Uint8Array, 'pfx must be a Uint8Array');
  const parsed = parsePKCS12(Buffer.from(pfx), { passphrase });
  assert.ok(parsed.privateKey == null, 'certificate-only export must not include a private key');
  const certificates = [parsed.certificate, ...(parsed.additionalCertificates ?? [])];
  assert.ok(
    certificates.some((certificate) => certificate?.raw?.equals(expectedRaw)),
    'certificate-only export must contain the matching certificate',
  );
}

function certificateFingerprints(certificates) {
  return new Set(certificates.map((pem) => {
    assert.match(pem, /^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\n$/);
    return createHash('sha256').update(new X509Certificate(pem).raw).digest('hex');
  }));
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  importPackage,
  run,
}) {
  const packageRoot = join(projectDir, 'node_modules', ...upstream.split('/'));
  const manifestPath = join(packageRoot, 'package.json');
  assert.ok(existsSync(manifestPath), `installed manifest must exist: ${manifestPath}`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.typings, 'index.d.ts');

  let native = null;
  if (mode === 'overrides') {
    assert.equal(pkg.exports?.require, './index.js');
    assert.equal(pkg.exports?.import, './.esm-wrapper.mjs');
    assert.equal(pkg.gypfile, false, 'implicit node-gyp rebuild must be disabled');
    assert.equal(pkg.scripts, undefined, 'install and development scripts must be removed');
    assert.equal(pkg.devDependencies, undefined);
    assert.equal(pkg.dependencies?.['node-addon-api'], undefined);
    assert.equal(typeof pkg.dependencies?.bindings, 'string');
    assert.deepEqual(pkg.files, ['.esm-wrapper.mjs', 'LICENSE', 'README.md', 'index.d.ts', 'index.js', 'prebuilds']);
    for (const file of pkg.files) {
      assert.ok(existsSync(join(packageRoot, file)), `${file} must be installed`);
    }
    assert.equal(existsSync(join(packageRoot, 'src')), false, 'Windows C++ source must not be published');
    assert.equal(existsSync(join(packageRoot, 'binding.gyp')), false, 'binding.gyp must not trigger install builds');
    assert.match(readFileSync(join(packageRoot, 'README.md'), 'utf8'), /OpenHarmony/);
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(loader.includes(`./${prebuildRelative.split('\\').join('/')}`), 'loader must probe the packaged OpenHarmony addon');
    assertAarch64Elf(join(packageRoot, prebuildRelative));
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api, 'function');
  assert.equal(api.exportCertificateAndPrivateKey, api);
  assert.equal(typeof api.exportCertificateAndPrivateKeyAsync, 'function');
  assert.equal(typeof api.exportSystemCertificates, 'function');
  assert.equal(typeof api.exportSystemCertificatesAsync, 'function');

  const imported = await importPackage(upstream);
  const importedDefault = imported.default ?? imported;
  assert.equal(typeof importedDefault, 'function');
  assert.equal(importedDefault.exportCertificateAndPrivateKey, importedDefault);
  assert.equal(typeof imported.exportCertificateAndPrivateKey, 'function');
  assert.equal(typeof imported.exportCertificateAndPrivateKeyAsync, 'function');
  assert.equal(typeof imported.exportSystemCertificates, 'function');
  assert.equal(typeof imported.exportSystemCertificatesAsync, 'function');

  if (mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const prebuildPath = resolve(packageRoot, prebuildRelative);
    assert.ok(
      Object.keys(projectRequire.cache).some((file) => resolve(file) === prebuildPath),
      `loader did not select packaged OpenHarmony addon: ${prebuildPath}`,
    );
    native = projectRequire(prebuildPath);
    assert.equal(typeof native.exportCertificateAndKey, 'function');
    assert.equal(typeof native.exportCertificateAndKeyAsync, 'function');
    assert.equal(typeof native.exportAllCertificates, 'function');
    assert.equal(typeof native.exportAllCertificatesAsync, 'function');
    assert.deepEqual(native.storeTypes, {
      CERT_SYSTEM_STORE_CURRENT_SERVICE: 0x00040000,
      CERT_SYSTEM_STORE_CURRENT_USER: 0x00010000,
      CERT_SYSTEM_STORE_CURRENT_USER_GROUP_POLICY: 0x00070000,
      CERT_SYSTEM_STORE_LOCAL_MACHINE: 0x00020000,
      CERT_SYSTEM_STORE_LOCAL_MACHINE_ENTERPRISE: 0x00090000,
      CERT_SYSTEM_STORE_LOCAL_MACHINE_GROUP_POLICY: 0x00080000,
      CERT_SYSTEM_STORE_SERVICES: 0x00050000,
      CERT_SYSTEM_STORE_USERS: 0x00060000,
    });
  }

  const previousEnv = new Map(ENV_NAMES.map((name) => [name, process.env[name]]));
  const workDir = mkdtempSync(join(tmpdir(), 'win-export-ohos-'));
  try {
    const certificateDir = join(workDir, 'certificates');
    const derCertificateDir = join(workDir, 'certificates-der');
    const pemKeychainDir = join(workDir, 'keychain-pem');
    const p12KeychainDir = join(workDir, 'keychain-p12');
    const homeDir = join(workDir, 'home');
    mkdirSync(certificateDir);
    mkdirSync(derCertificateDir);
    mkdirSync(pemKeychainDir);
    mkdirSync(p12KeychainDir);
    mkdirSync(join(homeDir, '.local', 'share', 'ohos', 'certificates'), { recursive: true });
    mkdirSync(join(homeDir, '.local', 'share', 'ohos', 'keychain'), { recursive: true });

    const identityCertificate = new X509Certificate(IDENTITY_CERT);
    const rootCertificate = new X509Certificate(ROOT_CERT);
    const sha1Thumbprint = createHash('sha1').update(identityCertificate.raw).digest();
    const sha256Thumbprint = createHash('sha256').update(identityCertificate.raw).digest();
    const rootSha1Thumbprint = createHash('sha1').update(rootCertificate.raw).digest();

    writeFileSync(join(certificateDir, 'roots.pem'), `${ROOT_CERT}${IDENTITY_CERT}`);
    writeFileSync(join(certificateDir, 'duplicate.pem'), IDENTITY_CERT);
    writeFileSync(join(derCertificateDir, 'root.der'), rootCertificate.raw);
    writeFileSync(join(pemKeychainDir, 'identity.pem'), `${IDENTITY_CERT}${IDENTITY_KEY}`);
    writeFileSync(join(p12KeychainDir, 'identity.p12'), IDENTITY_P12);
    writeFileSync(
      join(homeDir, '.local', 'share', 'ohos', 'certificates', 'user.pem'),
      ROOT_CERT,
    );
    writeFileSync(
      join(homeDir, '.local', 'share', 'ohos', 'keychain', 'identity.pem'),
      `${IDENTITY_CERT}${IDENTITY_KEY}`,
    );

    process.env.OHOS_CERTIFICATE_STORE_PATH = `${certificateDir}:${derCertificateDir}`;
    process.env.OHOS_KEYCHAIN_PATH = pemKeychainDir;
    delete process.env.OHOS_KEYCHAIN_PASSPHRASE;

    const certificates = api.exportSystemCertificates();
    assert.equal(certificates.length, 2);
    const expectedFingerprints = new Set([
      createHash('sha256').update(rootCertificate.raw).digest('hex'),
      createHash('sha256').update(identityCertificate.raw).digest('hex'),
    ]);
    assert.deepEqual(certificateFingerprints(certificates), expectedFingerprints);

    const explicitCertificates = api.exportSystemCertificates({
      store: 'ROOT',
      storeTypeList: ['CERT_SYSTEM_STORE_LOCAL_MACHINE', 'CERT_SYSTEM_STORE_CURRENT_USER'],
    });
    assert.equal(explicitCertificates.length, 2);
    assert.deepEqual(certificateFingerprints(explicitCertificates), expectedFingerprints);

    const numericStoreTypeCertificates = api.exportSystemCertificates({
      store: 'CA',
      storeTypeList: [0x00010000],
    });
    assert.equal(numericStoreTypeCertificates.length, 2);
    assert.deepEqual(certificateFingerprints(numericStoreTypeCertificates), expectedFingerprints);

    assert.throws(
      () => api.exportSystemCertificates({ storeTypeList: [] }),
      /storeTypeList needs to be an array of valid store types/,
    );
    assert.throws(
      () => api.exportSystemCertificates({ storeTypeList: ['CERT_SYSTEM_STORE_INVALID'] }),
      /storeTypeList needs to be an array of valid store types/,
    );
    assert.throws(
      () => api.exportSystemCertificates({ storeTypeList: 'ROOT' }),
      /storeTypeList needs to be an array of valid store types/,
    );

    const asyncCertificates = await api.exportSystemCertificatesAsync();
    assert.equal(asyncCertificates.length, 2);
    assert.deepEqual(certificateFingerprints(asyncCertificates), expectedFingerprints);
    const asyncExplicitCertificates = await api.exportSystemCertificatesAsync({
      storeTypeList: [0x00020000],
    });
    assert.equal(asyncExplicitCertificates.length, 2);
    assert.deepEqual(certificateFingerprints(asyncExplicitCertificates), expectedFingerprints);

    if (mode === 'overrides') {
      const encoded = native.exportAllCertificates(
        'ROOT',
        native.storeTypes.CERT_SYSTEM_STORE_LOCAL_MACHINE,
      );
      assert.equal(encoded.length, 2);
      assert.ok(encoded.every((item) => Buffer.isBuffer(item)));
      assert.deepEqual(
        new Set(encoded.map((der) => createHash('sha256').update(new X509Certificate(der).raw).digest('hex'))),
        expectedFingerprints,
      );
    }

    for (const lookup of [
      { subject: 'OpenHarmony Test Identity' },
      { subject: '/C=CN/O=OpenHarmony Port Tests/CN=OpenHarmony Test Identity' },
      { subject: 'CN=OpenHarmony Test Identity,O=OpenHarmony Port Tests,C=CN' },
      { thumbprint: sha1Thumbprint },
      { thumbprint: new Uint8Array(sha256Thumbprint) },
    ]) {
      const result = api.exportCertificateAndPrivateKey(lookup);
      assert.match(result.passphrase, /^[0-9a-f]{24}$/);
      verifyPfx(result.pfx, result.passphrase, identityCertificate.raw);
    }

    const callableResult = api({ subject: 'OpenHarmony Test Identity' });
    assert.match(callableResult.passphrase, /^[0-9a-f]{24}$/);
    verifyPfx(callableResult.pfx, callableResult.passphrase, identityCertificate.raw);

    const storedResult = api.exportCertificateAndPrivateKey({
      subject: 'OpenHarmony Test Identity',
      store: 'MY',
      storeTypeList: ['CERT_SYSTEM_STORE_LOCAL_MACHINE', 'CERT_SYSTEM_STORE_CURRENT_USER'],
    });
    verifyPfx(storedResult.pfx, storedResult.passphrase, identityCertificate.raw);

    const optionalKeyResult = api.exportCertificateAndPrivateKey({
      subject: 'OpenHarmony Test Identity',
      requirePrivKey: false,
    });
    verifyPfx(optionalKeyResult.pfx, optionalKeyResult.passphrase, identityCertificate.raw);

    const certOnlyResult = api.exportCertificateAndPrivateKey({
      subject: 'OpenHarmony Test Root',
      requirePrivKey: false,
    });
    assert.match(certOnlyResult.passphrase, /^[0-9a-f]{24}$/);
    verifyCertificateOnlyPfx(certOnlyResult.pfx, certOnlyResult.passphrase, rootCertificate.raw);

    const certOnlyThumbprintResult = api.exportCertificateAndPrivateKey({
      thumbprint: rootSha1Thumbprint,
      requirePrivKey: false,
    });
    verifyCertificateOnlyPfx(
      certOnlyThumbprintResult.pfx,
      certOnlyThumbprintResult.passphrase,
      rootCertificate.raw,
    );

    assert.throws(
      () => api.exportCertificateAndPrivateKey({ subject: 'OpenHarmony Test Root' }),
      /Could not find a matching certificate/,
    );
    assert.throws(
      () => api.exportCertificateAndPrivateKey({ thumbprint: rootSha1Thumbprint }),
      /Could not find a matching certificate/,
    );
    assert.throws(
      () => api.exportCertificateAndPrivateKey({ subject: 'Missing Certificate' }),
      /Could not find a matching certificate/,
    );
    assert.throws(
      () => api.exportCertificateAndPrivateKey({ thumbprint: Buffer.alloc(3) }),
      /Could not find a matching certificate/,
    );

    const asyncResult = await api.exportCertificateAndPrivateKeyAsync({
      thumbprint: sha256Thumbprint,
    });
    assert.match(asyncResult.passphrase, /^[0-9a-f]{24}$/);
    verifyPfx(asyncResult.pfx, asyncResult.passphrase, identityCertificate.raw);

    const asyncNamedResult = await api.exportCertificateAndPrivateKeyAsync({
      subject: 'OpenHarmony Test Identity',
      storeTypeList: [0x00020000],
    });
    verifyPfx(asyncNamedResult.pfx, asyncNamedResult.passphrase, identityCertificate.raw);

    const asyncCertOnlyResult = await api.exportCertificateAndPrivateKeyAsync({
      subject: 'OpenHarmony Test Root',
      requirePrivKey: false,
    });
    verifyCertificateOnlyPfx(
      asyncCertOnlyResult.pfx,
      asyncCertOnlyResult.passphrase,
      rootCertificate.raw,
    );

    await assert.rejects(
      api.exportCertificateAndPrivateKeyAsync({ subject: 'missing' }),
      /Could not find a matching certificate/,
    );

    process.env.OHOS_KEYCHAIN_PATH = p12KeychainDir;
    process.env.OHOS_KEYCHAIN_PASSPHRASE = 'open-harmony';
    const p12Result = api.exportCertificateAndPrivateKey({ thumbprint: sha1Thumbprint });
    verifyPfx(p12Result.pfx, p12Result.passphrase, identityCertificate.raw);
    const p12AsyncResult = await api.exportCertificateAndPrivateKeyAsync({
      subject: 'OpenHarmony Test Identity',
    });
    verifyPfx(p12AsyncResult.pfx, p12AsyncResult.passphrase, identityCertificate.raw);
    process.env.OHOS_KEYCHAIN_PASSPHRASE = 'wrong-passphrase';
    assert.throws(
      () => api.exportCertificateAndPrivateKey({ subject: 'OpenHarmony Test Identity' }),
      /Could not find a matching certificate/,
    );
    delete process.env.OHOS_KEYCHAIN_PASSPHRASE;

    delete process.env.OHOS_CERTIFICATE_STORE_PATH;
    delete process.env.OHOS_KEYCHAIN_PATH;
    process.env.HOME = homeDir;
    const userCertificates = api.exportSystemCertificates({
      storeTypeList: ['CERT_SYSTEM_STORE_CURRENT_USER'],
    });
    assert.equal(userCertificates.length, 1);
    assert.deepEqual(
      certificateFingerprints(userCertificates),
      new Set([createHash('sha256').update(rootCertificate.raw).digest('hex')]),
    );
    const userIdentity = api.exportCertificateAndPrivateKey({
      subject: 'OpenHarmony Test Identity',
    });
    verifyPfx(userIdentity.pfx, userIdentity.passphrase, identityCertificate.raw);

    assert.throws(() => api({}), /Need to specify either `subject` or `thumbprint`/);
    assert.throws(
      () => api({ subject: 'OpenHarmony Test Identity', thumbprint: sha1Thumbprint }),
      /Cannot specify both `subject` and `thumbprint`/,
    );
    assert.throws(() => api({ subject: 42 }), /`subject` needs to be a string/);
    assert.throws(() => api({ thumbprint: [1, 2, 3] }), /`thumbprint` needs to be a Uint8Array/);
    assert.throws(
      () => api.exportCertificateAndPrivateKey({
        subject: 'OpenHarmony Test Identity',
        storeTypeList: [],
      }),
      /storeTypeList needs to be an array of valid store types/,
    );

    const childScript = join(workDir, 'child.cjs');
    writeFileSync(childScript, `
'use strict';
const { createRequire } = require('node:module');
const path = require('node:path');
const [projectDir, upstream] = process.argv.slice(2);
const api = createRequire(path.join(projectDir, 'package.json'))(upstream);
const certificates = api.exportSystemCertificates();
const exported = api.exportCertificateAndPrivateKey({ subject: 'OpenHarmony Test Identity' });
process.stdout.write(JSON.stringify({
  certificates: certificates.length,
  passphraseLength: exported.passphrase.length,
  pfx: exported.pfx.length > 0,
}));
`);
    const child = run(
      process.execPath,
      [childScript, projectDir, upstream],
      {
        cwd: projectDir,
        capture: true,
        timeout: 30000,
        env: {
          OHOS_CERTIFICATE_STORE_PATH: `${certificateDir}:${derCertificateDir}`,
          OHOS_KEYCHAIN_PATH: pemKeychainDir,
          OHOS_KEYCHAIN_PASSPHRASE: undefined,
        },
      },
    );
    assert.deepEqual(JSON.parse(child.stdout), {
      certificates: 2,
      passphraseLength: 24,
      pfx: true,
    });

    process.env.OHOS_CERTIFICATE_STORE_PATH = '';
    process.env.OHOS_KEYCHAIN_PATH = '';
    assert.deepEqual(api.exportSystemCertificates(), []);
    assert.deepEqual(await api.exportSystemCertificatesAsync(), []);
    assert.throws(
      () => api.exportCertificateAndPrivateKey({ subject: 'OpenHarmony Test Identity' }),
      /Could not find a matching certificate/,
    );
    await assert.rejects(
      api.exportCertificateAndPrivateKeyAsync({ subject: 'OpenHarmony Test Identity' }),
      /Could not find a matching certificate/,
    );

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        platform: process.platform,
        nativeAddon: prebuildRelative,
        certificates: certificates.length,
        systemCertificatesAsync: true,
        subjectLookup: true,
        sha1Thumbprint: true,
        sha256Thumbprint: true,
        pkcs12Export: true,
        asyncExport: true,
        certOnlyExport: true,
        pkcs12Keychain: true,
        storeTypeSelection: true,
        esm: true,
        emptyStore: true,
        validation: true,
        crossProcess: true,
      },
      assets: [],
    };
  } finally {
    for (const [name, value] of previousEnv) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(workDir, { recursive: true, force: true });
  }
}
