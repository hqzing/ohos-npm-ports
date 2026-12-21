import { readFileSync, writeFileSync } from 'node:fs';

function replaceOnce(source, search, replacement, label) {
  const count = source.split(search).length - 1;
  if (count !== 1) {
    throw new Error(`${label}: expected exactly one occurrence, found ${count}`);
  }
  return source.replace(search, replacement);
}

export function patchBundle(file) {
  let source = readFileSync(file, 'utf8');

  source = replaceOnce(
    source,
    [
      'function resourceMonitorPlatformKey(platform, architecture) {',
      '\tif (platform !== "darwin" && platform !== "linux" && platform !== "win32" || architecture !== "arm64" && architecture !== "x64") return;',
      '\treturn `${platform}-${architecture}`;',
      '}',
    ].join('\n'),
    [
      'function resourceMonitorPlatformKey(platform, architecture) {',
      '\tif (platform !== "darwin" && platform !== "linux" && platform !== "win32" && platform !== "openharmony" || architecture !== "arm64" && architecture !== "x64") return;',
      '\treturn `${platform}-${architecture}`;',
      '}',
    ].join('\n'),
    'resource monitor platform key',
  );

  source = replaceOnce(
    source,
    [
      '\tif (platform === "win32") return architecture === "arm64" ? "aarch64-pc-windows-msvc" : architecture === "x64" ? "x86_64-pc-windows-msvc" : void 0;',
      '}',
    ].join('\n'),
    [
      '\tif (platform === "win32") return architecture === "arm64" ? "aarch64-pc-windows-msvc" : architecture === "x64" ? "x86_64-pc-windows-msvc" : void 0;',
      '\tif (platform === "openharmony") return architecture === "arm64" ? "aarch64-unknown-linux-ohos" : void 0;',
      '}',
    ].join('\n'),
    'resource monitor rust target',
  );

  source = replaceOnce(
    source,
    'const fallbackShell = platform === "darwin" ? "/bin/zsh" : platform === "linux" ? "/bin/bash" : void 0;',
    'const fallbackShell = platform === "darwin" ? "/bin/zsh" : platform === "linux" ? "/bin/bash" : platform === "openharmony" ? "/bin/sh" : void 0;',
    'login shell fallback',
  );

  source = replaceOnce(
    source,
    '\tif (platform === "linux") return `/proc/self/fd/${fd}`;',
    '\tif (platform === "linux" || platform === "openharmony") return `/proc/self/fd/${fd}`;',
    'bootstrap fd path',
  );

  source = replaceOnce(
    source,
    '\tif (platform !== "darwin" && platform !== "linux") return;',
    '\tif (platform !== "darwin" && platform !== "linux" && platform !== "openharmony") return;',
    'login shell PATH hydration',
  );

  source = replaceOnce(
    source,
    [
      '\tif (platform === "linux") {',
      '\t\tconst machineInfo = normalizeLabel(yield* readLinuxMachineInfo());',
    ].join('\n'),
    [
      '\tif (platform === "linux" || platform === "openharmony") {',
      '\t\tconst machineInfo = normalizeLabel(yield* readLinuxMachineInfo());',
    ].join('\n'),
    'friendly host label',
  );

  for (const needle of [
    'platform !== "openharmony"',
    'if (platform === "openharmony") return architecture === "arm64" ? "aarch64-unknown-linux-ohos" : void 0;',
    'platform === "openharmony" ? "/bin/sh" : void 0;',
    'platform === "linux" || platform === "openharmony"',
  ]) {
    if (!source.includes(needle)) throw new Error(`missing OpenHarmony bundle marker: ${needle}`);
  }
  writeFileSync(file, source, 'utf8');
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [file] = process.argv.slice(2);
  if (!file) {
    console.error('usage: patch-openharmony-bundle.mjs <main.mjs>');
    process.exit(2);
  }
  patchBundle(file);
  console.log(`Applied OpenHarmony bundle adaptations to ${file}`);
}
