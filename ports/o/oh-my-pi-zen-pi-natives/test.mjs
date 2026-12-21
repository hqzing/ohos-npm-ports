// @test-platforms: openharmony
// @test-platform-reason: Upstream publishes no OpenHarmony binding and its loader relies on Bun-only APIs (import.meta.dir, Bun.isMainThread), so the desktop baseline package cannot run under the Node consumer runtime; the override is validated on OpenHarmony with its bundled source-built addon.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const upstream = '@oh-my-pi-zen/pi-natives';
const portPackage = '@ohos-npm-ports/oh-my-pi-zen-pi-natives';
const nativeFilename = 'pi_natives.openharmony-arm64.node';
const onePixelPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

export default async function test({ importPackage, resolvePackage, mode, version, revision }) {
  const entry = resolvePackage(upstream);
  const packageDir = path.resolve(path.dirname(entry), '..');
  const pkg = JSON.parse(readFileSync(path.join(packageDir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const loaderPath = path.join(packageDir, 'native', 'loader-state.js');
  const loaderSource = readFileSync(loaderPath, 'utf8');
  assert.ok(loaderSource.includes('"openharmony-arm64"'), 'loader must recognize openharmony-arm64');
  assert.ok(loaderSource.includes('fileURLToPath(import.meta.url)'), 'loader must resolve package paths under Node');
  assert.ok(!loaderSource.includes('import.meta.dir'), 'loader must not require Bun import.meta.dir');
  assert.ok(loaderSource.includes('releaseMatchesPackageVersion'), 'loader must accept the npm-ports revision suffix');

  const api = await importPackage(upstream);
  assert.equal(api.__piNativesBuildVersion(), version);
  const { nativeAddonStatus } = await import(pathToFileURL(loaderPath).href);
  const status = nativeAddonStatus();
  assert.ok(status, 'native addon status must be recorded');
  assert.equal(status.version, version);
  assert.equal(status.stale, false);
  assert.equal(path.resolve(status.path), path.join(packageDir, 'native', nativeFilename));

  assert.equal(api.visibleWidth('hello', 8), 5);
  assert.equal(api.visibleWidth('\x1b[31mred\x1b[0m', 8), 3);
  assert.equal(api.normalizePtyDimensions(5, 500).cols, 20);
  assert.equal(api.normalizePtyDimensions(5, 500).rows, 200);
  assert.equal(api.normalizePtyDimensions(1000, 2).cols, 400);
  assert.equal(api.normalizePtyDimensions(1000, 2).rows, 5);
  assert.ok(api.countTokens('hello world') > 0, 'token counting must return a positive count');

  const markdown = await api.renderHtml('<h1>OpenHarmony</h1><p>Hello <strong>native</strong></p>');
  assert.match(markdown, /OpenHarmony/);
  assert.match(markdown, /Hello/);

  const sixel = api.encodeSixel(onePixelPng, 2, 2, 0x000000);
  assert.ok(sixel.startsWith('\x1bP9;1;0q'), 'SIXEL output must have a DCS header');
  assert.ok(sixel.endsWith('\x1b\\'), 'SIXEL output must have a string terminator');
  const asyncSixel = await api.encodeSixelAsync(onePixelPng, 2, 2, 0x000000);
  assert.ok(asyncSixel.startsWith('\x1bP9;1;0q'));
  assert.ok(asyncSixel.endsWith('\x1b\\'));

  const directory = mkdtempSync(path.join(tmpdir(), 'pi-natives-test-'));
  try {
    writeFileSync(path.join(directory, 'alpha.txt'), 'alpha\nTODO first\n');
    writeFileSync(path.join(directory, 'beta.txt'), 'beta\nnothing here\n');
    const result = await api.grep({ pattern: 'TODO', path: directory, hidden: true, gitignore: false });
    assert.equal(result.totalMatches, 1);
    assert.equal(result.matches.length, 1);
    assert.equal(result.matches[0].lineNumber, 2);
    assert.match(result.matches[0].line, /TODO first/);
    return {
      result: {
        buildVersion: api.__piNativesBuildVersion(),
        visibleWidth: 5,
        renderHtml: true,
        sixel: true,
        grepMatches: result.totalMatches,
      },
      assets: [],
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
