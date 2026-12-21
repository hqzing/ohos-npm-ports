# xsai-apple-speech-transcription-native OpenHarmony port

Upstream `@xsai-apple-speech/transcription-native` loads a macOS-only Node-API
addon that wraps `SpeechAnalyzer`, `SpeechTranscriber`, and
`DictationTranscriber` from the Apple Speech framework on macOS 26 or later.

OpenHarmony does not provide the Apple Speech framework or a compatible native
transcription API to standalone Node.js processes. This port keeps the upstream
JavaScript provider, option parsing, stream lifecycle, type declarations, and
macOS optional-dependency layout, and adds a source-built OpenHarmony arm64
Node-API binding at the loader's OpenHarmony branch.

## Behavior on OpenHarmony

The OpenHarmony binding implements the complete raw addon contract used by the
upstream provider (`isAvailable`, `getLocales`, `load`, `generate`,
`startStream`, `writeStream`, `finishStream`, `cancelLoad`, `cancelOperation`,
and `cancelStream`) with the same argument validation. Because the Apple Speech
framework is unavailable:

- `isAvailable` resolves to `"false"`, so `provider.isAvailable()` returns a
  structured `{ available: false, reason: { code: "framework-unavailable" } }`
  result whose message names OpenHarmony.
- `getLocales`, `load`, `generate`, streaming startup, writing, and finishing
  reject with an error stating that Apple Speech transcription is unavailable on
  OpenHarmony.
- Cancellation methods resolve without side effects, and the JavaScript option
  validation, locale canonicalization, and abort handling remain upstream.

An application-supplied `addon` passed to `createAppleSpeechProvider({ addon })`
continues to work with the unchanged provider adapter.

## On-device verification

Container tests verify the installed package layout, the loaded OpenHarmony
addon, the structured unavailability contract, raw addon argument validation,
and the full provider API using an in-memory raw addon implementation. Real
Apple Speech transcription is not available on OpenHarmony and still requires a
macOS 26 device.
