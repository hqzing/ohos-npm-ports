// @test-platforms: openharmony
// @test-platform-reason: Upstream is a macOS-only Keychain addon, so this port replaces CoreFoundation/Security/CommonCrypto with an OpenHarmony arm64 N-API addon backed by the OpenHarmony certificate and identity store implementation; functional verification targets OpenHarmony.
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
import { dirname, join } from 'node:path';

const upstream = '@mongodb-js/macos-export-certificate-and-key';
const portPackage = '@ohos-npm-ports/mongodb-js-macos-export-certificate-and-key';
const prebuildRelative = join('prebuilds', 'openharmony-arm64', 'macos_export_certificate_and_key.node');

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

export default async function test({
  mode,
  version,
  revision,
  projectDir,
  requirePackage,
  resolvePackage,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.typings, 'index.d.ts');

  if (mode === 'overrides') {
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.gypfile, false);
    assert.equal(pkg.scripts?.install, undefined, 'install script must not trigger node-gyp');
    assert.equal(pkg.dependencies?.['node-addon-api'], undefined);
    assert.equal(typeof pkg.dependencies?.bindings, 'string');
    assert.deepEqual(pkg.files, ['index.d.ts', 'index.js', 'README.md', 'prebuilds']);
    assert.equal(existsSync(join(packageRoot, 'src')), false);
    assert.equal(existsSync(join(packageRoot, 'binding.gyp')), false);
    assert.match(readFileSync(join(packageRoot, 'README.md'), 'utf8'), /OpenHarmony/);
    assertAarch64Elf(join(packageRoot, prebuildRelative));
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api, 'function');
  assert.equal(api.exportCertificateAndPrivateKey, api);
  assert.equal(typeof api.exportCertificateAndPrivateKeyAsync, 'function');
  assert.equal(typeof api.exportSystemCertificates, 'function');
  assert.equal(typeof api.exportSystemCertificatesAsync, 'function');
  if (mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const prebuildPath = join(packageRoot, prebuildRelative);
    assert.ok(
      Object.keys(projectRequire.cache).some((file) => file === prebuildPath),
      `loader did not select packaged OpenHarmony addon: ${prebuildPath}`,
    );
  }

  const previousEnv = new Map(ENV_NAMES.map((name) => [name, process.env[name]]));
  const workDir = mkdtempSync(join(tmpdir(), 'mongodb-export-ohos-'));
  try {
    const certificateDir = join(workDir, 'certificates');
    const pemKeychainDir = join(workDir, 'keychain-pem');
    const p12KeychainDir = join(workDir, 'keychain-p12');
    mkdirSync(certificateDir);
    mkdirSync(pemKeychainDir);
    mkdirSync(p12KeychainDir);
    writeFileSync(join(certificateDir, 'roots.pem'), `${ROOT_CERT}${IDENTITY_CERT}`);
    writeFileSync(join(certificateDir, 'duplicate.pem'), IDENTITY_CERT);
    writeFileSync(join(pemKeychainDir, 'identity.pem'), `${IDENTITY_CERT}${IDENTITY_KEY}`);
    writeFileSync(join(p12KeychainDir, 'identity.p12'), IDENTITY_P12);

    const identityCertificate = new X509Certificate(IDENTITY_CERT);
    const rootCertificate = new X509Certificate(ROOT_CERT);
    const sha1Thumbprint = createHash('sha1').update(identityCertificate.raw).digest();
    const sha256Thumbprint = createHash('sha256').update(identityCertificate.raw).digest();

    process.env.OHOS_CERTIFICATE_STORE_PATH = certificateDir;
    process.env.OHOS_KEYCHAIN_PATH = pemKeychainDir;
    delete process.env.OHOS_KEYCHAIN_PASSPHRASE;

    const certificates = api.exportSystemCertificates();
    assert.equal(certificates.length, 2);
    const certificateFingerprints = new Set(
      certificates.map((pem) => {
        assert.match(pem, /^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\n$/);
        return createHash('sha256').update(new X509Certificate(pem).raw).digest('hex');
      }),
    );
    assert.deepEqual(certificateFingerprints, new Set([
      createHash('sha256').update(rootCertificate.raw).digest('hex'),
      createHash('sha256').update(identityCertificate.raw).digest('hex'),
    ]));

    const asyncCertificates = await api.exportSystemCertificatesAsync();
    assert.equal(asyncCertificates.length, 2);
    assert.deepEqual(
      asyncCertificates.map((pem) => new X509Certificate(pem).fingerprint256).sort(),
      certificates.map((pem) => new X509Certificate(pem).fingerprint256).sort(),
    );

    for (const lookup of [
      { subject: 'OpenHarmony Test Identity' },
      { subject: '/C=CN/O=OpenHarmony Port Tests/CN=OpenHarmony Test Identity' },
      { subject: 'CN=OpenHarmony Test Identity,O=OpenHarmony Port Tests,C=CN' },
      { thumbprint: sha1Thumbprint },
      { thumbprint: new Uint8Array(sha256Thumbprint) },
    ]) {
      const result = api(lookup);
      assert.match(result.passphrase, /^[0-9a-f]{24}$/);
      verifyPfx(result.pfx, result.passphrase, identityCertificate.raw);
    }

    const namedResult = api.exportCertificateAndPrivateKey({ subject: 'OpenHarmony Test Identity' });
    verifyPfx(namedResult.pfx, namedResult.passphrase, identityCertificate.raw);
    const asyncResult = await api.exportCertificateAndPrivateKeyAsync({
      thumbprint: sha256Thumbprint,
    });
    assert.match(asyncResult.passphrase, /^[0-9a-f]{24}$/);
    verifyPfx(asyncResult.pfx, asyncResult.passphrase, identityCertificate.raw);

    assert.throws(
      () => api({ subject: 'OpenHarmony Test Root' }),
      /Could not find a matching certificate/,
    );
    assert.throws(
      () => api({ thumbprint: Buffer.alloc(3) }),
      /Could not find a matching certificate/,
    );
    await assert.rejects(
      api.exportCertificateAndPrivateKeyAsync({ subject: 'missing' }),
      /Could not find a matching certificate/,
    );

    process.env.OHOS_KEYCHAIN_PATH = p12KeychainDir;
    process.env.OHOS_KEYCHAIN_PASSPHRASE = 'open-harmony';
    const p12Result = api({ thumbprint: sha1Thumbprint });
    verifyPfx(p12Result.pfx, p12Result.passphrase, identityCertificate.raw);
    process.env.OHOS_KEYCHAIN_PASSPHRASE = 'wrong-passphrase';
    assert.throws(
      () => api({ subject: 'OpenHarmony Test Identity' }),
      /Could not find a matching certificate/,
    );
    delete process.env.OHOS_KEYCHAIN_PASSPHRASE;

    process.env.OHOS_CERTIFICATE_STORE_PATH = '';
    process.env.OHOS_KEYCHAIN_PATH = '';
    assert.deepEqual(api.exportSystemCertificates(), []);
    assert.deepEqual(await api.exportSystemCertificatesAsync(), []);
    assert.throws(
      () => api({ subject: 'OpenHarmony Test Identity' }),
      /Could not find a matching certificate/,
    );

    assert.throws(() => api({}), /Need to specify either `subject` or `thumbprint`/);
    assert.throws(
      () => api({ subject: 'OpenHarmony Test Identity', thumbprint: sha1Thumbprint }),
      /Cannot specify both `subject` and `thumbprint`/,
    );
    assert.throws(() => api({ subject: 42 }), /`subject` needs to be a string/);
    assert.throws(() => api({ thumbprint: [1, 2, 3] }), /`thumbprint` needs to be a Uint8Array/);

    return {
      result: {
        native: true,
        certificates: certificates.length,
        systemCertificatesAsync: true,
        subjectLookup: true,
        sha1Thumbprint: true,
        sha256Thumbprint: true,
        pkcs12Export: true,
        asyncExport: true,
        pkcs12Keychain: true,
        emptyStore: true,
        validation: true,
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
