# win-sso for OpenHarmony

This port adds an OpenHarmony aarch64 backend to `win-sso`. The packaged
`native/prebuilds/openharmony-arm64/win-sso.node` addon is built from the
OpenHarmony source tree and uses `OH_OsAccount_GetName` when available for the
current account name. Windows keeps the upstream `node-gyp-build` loader path.

OpenHarmony does not expose the Windows SSPI credential store. `Negotiate`
uses the bundled MIT Kerberos GSS-API runtime when a Kerberos credential cache
is available and falls back to NTLM inside SPNEGO otherwise. NTLMv2 token
creation reads credentials from these environment variables:

- `WIN_SSO_USERNAME`: user name, optionally as `DOMAIN\user` or `user@realm`.
- `WIN_SSO_DOMAIN`: NetBIOS domain; defaults to `USERDOMAIN`, then the local
  workstation name.
- `WIN_SSO_PASSWORD` or `WIN_SSO_NT_HASH`: plaintext password or 32-character
  hexadecimal NT hash used to derive the NTLMv2 response key.
- `WIN_SSO_WORKSTATION`: optional workstation name override.

TLS channel binding application data passed through `peerCert` is included as
the `MsvAvChannelBindings` AV pair in NTLMv2 responses.

On-device verification should cover a real account lookup, an enterprise NTLM
or Kerberos challenge, and TLS channel binding against the target server.
