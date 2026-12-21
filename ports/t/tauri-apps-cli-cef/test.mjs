import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@tauri-apps/cli-cef';
const portPackage = '@ohos-npm-ports/tauri-apps-cli-cef';
const slotPackage = '@ohos-npm-ports/tauri-apps-cli-cef-openharmony-arm64';

export default function test({ requirePackage, resolvePackage, run, projectDir, mode, version, revision }) {
  const pkg = requirePackage(`${upstream}/package.json`);
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const root = dirname(resolvePackage(`${upstream}/package.json`));

  const main = requirePackage(upstream);
  assert.equal(typeof main.run, 'function');
  assert.equal(typeof main.logError, 'function');
  const binding = requirePackage(`${upstream}/index.js`);
  assert.equal(typeof binding.run, 'function');
  assert.equal(typeof binding.logError, 'function');

  if (process.platform === 'openharmony') {
    assert.equal(mode, 'overrides');
    assert.equal(pkg.optionalDependencies?.[slotPackage], `${version}-${revision}`);
    const slot = requirePackage(`${slotPackage}/package.json`);
    assert.equal(slot.name, slotPackage);
    assert.equal(slot.version, `${version}-${revision}`);
    assert.equal(slot.main, 'cli.openharmony-arm64.node');
    assert.deepEqual(slot.os, ['openharmony']);
    assert.deepEqual(slot.cpu, ['arm64']);
    const slotBinding = requirePackage(slotPackage);
    assert.equal(typeof slotBinding.run, 'function');
    assert.equal(typeof slotBinding.logError, 'function');
  }

  const cli = join(root, 'tauri.js');
  const versionResult = run(process.execPath, [cli, '--version'], { capture: true, cwd: projectDir });
  assert.equal(versionResult.stdout.trim(), `tauri-cli ${version}`, versionResult.stdout + versionResult.stderr);

  const work = mkdtempSync(join(projectDir, '.tauri-cli-cef-test-'));
  try {
    const svg = join(work, 'app-icon.svg');
    writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" rx="12" fill="#4a90d9"/></svg>\n');
    const icons = join(work, 'icons');
    run(process.execPath, [cli, 'icon', svg, '--output', icons, '--png', '32,128'], { capture: true, cwd: work });
    for (const file of ['32x32.png', '128x128.png']) {
      const path = join(icons, file);
      assert.ok(existsSync(path), file);
      assert.equal(readFileSync(path).subarray(1, 4).toString('ascii'), 'PNG', file);
    }

    const app = join(work, 'app');
    mkdirSync(app, { recursive: true });
    run(process.execPath, [
      cli, 'init', '--ci',
      '--app-name', 'PortFixture',
      '--window-title', 'PortFixture',
      '--frontend-dist', '../dist',
      '--dev-url', 'http://localhost:1420',
      '--before-dev-command', '',
      '--before-build-command', '',
    ], { capture: true, cwd: app });
    const config = JSON.parse(readFileSync(join(app, 'src-tauri', 'tauri.conf.json'), 'utf8'));
    assert.equal(config.productName, 'PortFixture');
    assert.equal(config.build.frontendDist, '../dist');
    assert.match(readFileSync(join(app, 'src-tauri', 'Cargo.toml'), 'utf8'), /tauri-build/);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }

  return { result: { cli: versionResult.stdout.trim(), pngIcons: 2, init: true }, assets: [] };
}
