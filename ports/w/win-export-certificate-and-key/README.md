# win-export-certificate-and-key OpenHarmony port

Upstream `win-export-certificate-and-key` is a Windows-only addon built on the
Win32 certificate store and `wincrypt` APIs. This port ships a source-built
OpenHarmony arm64 N-API addon that keeps the upstream JavaScript API
(`exportCertificateAndPrivateKey`, `exportCertificateAndPrivateKeyAsync`,
`exportSystemCertificates`, and `exportSystemCertificatesAsync`) and replaces
the Windows CA store with an OpenHarmony certificate and identity store
implementation based on the OpenSSL library exported by the Node.js runtime.

## Certificate store

`exportSystemCertificates` and `exportSystemCertificatesAsync` return PEM
certificates from the OpenHarmony system trust store and user certificate
directories. `CERT_SYSTEM_STORE_CURRENT_USER` and
`CERT_SYSTEM_STORE_CURRENT_USER_GROUP_POLICY` select the user paths, while the
other upstream Windows store type constants select the system paths. The
default search paths are:

- `/system/etc/ssl/certs/cacert.pem`
- `/system/etc/security/certificates`
- `/system/etc/security/cacerts`
- `/etc/ssl/certs/cacert.pem`
- `/etc/security/certificates`
- `/etc/security/cacerts`
- `$HOME/.local/share/ohos/certificates`
- `$HOME/.config/ohos/certificates`

Set `OHOS_CERTIFICATE_STORE_PATH` to a colon-separated list of files and
directories to override the default search paths for every store type.
Certificates are deduplicated by their SHA-256 fingerprint and both PEM and DER
files are accepted.

## Identity store

OpenHarmony HUKS-protected application keys are not directly readable by a
standalone Node.js process. Identities are therefore loaded from an
OpenHarmony keychain directory containing unencrypted PEM bundles (a
certificate and its matching private key) or PKCS#12 files. The default search
paths are `$HOME/.local/share/ohos/keychain` and
`$HOME/.config/ohos/keychain` for current-user stores, and
`/system/etc/security/ohos/keychain` and `/etc/security/ohos/keychain` for
machine stores; set `OHOS_KEYCHAIN_PATH` to override them with a
colon-separated list of files and directories. Set `OHOS_KEYCHAIN_PASSPHRASE`
for encrypted PEM keys or password-protected PKCS#12 files; it defaults to an
empty passphrase.

`exportCertificateAndPrivateKey` matches an identity by `subject` (full subject
line, RFC 2253 form, or common name) or by a 20-byte SHA-1 or 32-byte SHA-256
DER `thumbprint`, then exports a PKCS#12 bundle encrypted with the generated
passphrase. When `requirePrivKey` is explicitly `false`, a matching system
certificate without a private key is exported as a certificate-only PKCS#12
bundle. A missing or non-matching identity raises
`Could not find a matching certificate`.

## On-device verification

Container tests load the installed package, verify the packaged OpenHarmony
addon is selected, exercise the filesystem certificate and identity stores with
generated fixtures, validate synchronous and asynchronous PKCS#12 export and
parsing, and check argument validation. Loading certificates or keys from a
real device's protected certificate manager or HUKS still requires on-device
verification in the target application environment.
