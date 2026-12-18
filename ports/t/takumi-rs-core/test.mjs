import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const upstream = '@takumi-rs/core';
const portPackage = '@ohos-npm-ports/takumi-rs-core';

function pngSize(buffer) {
  assert.deepEqual([...buffer.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

export default async function test({ requirePackage, importPackage, projectDir, mode, version, revision }) {
  const pkg = JSON.parse(readFileSync(join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'baseline' ? upstream : portPackage);
  assert.equal(pkg.version, mode === 'baseline' ? version : `${version}-${revision}`);

  const cjs = requirePackage(upstream);
  const esm = await importPackage(upstream);
  assert.equal(typeof cjs.Renderer, 'function');
  assert.equal(typeof esm.Renderer, 'function');
  assert.equal(typeof cjs.setGlyphCacheMaxBytes, 'function');
  assert.equal(typeof esm.defaultFallbacks, 'function');

  const renderer = new cjs.Renderer();
  const node = {
    type: 'container',
    style: {
      width: 240,
      height: 120,
      backgroundColor: '#ffffff',
      justifyContent: 'center',
      alignItems: 'center',
    },
    children: [
      {
        type: 'text',
        text: 'Takumi OpenHarmony',
        style: { color: '#112233', fontSize: 24 },
      },
    ],
  };

  const measured = await renderer.measure(node);
  assert.equal(measured.width, 240);
  assert.equal(measured.height, 120);
  assert.deepEqual(measured.transform, [1, 0, 0, 1, 0, 0]);
  const collectRuns = (measuredNode) => [
    ...(measuredNode.runs ?? []),
    ...(measuredNode.children ?? []).flatMap(collectRuns),
  ];
  const runs = collectRuns(measured);
  assert.ok(runs.length > 0);
  assert.ok(runs.every((run) => run.width > 0));
  const measuredText = runs.map((run) => run.text).join(' ');
  assert.equal(measuredText, 'Takumi OpenHarmony');

  const png = await renderer.render(node, { width: 240, height: 120, format: 'png' });
  assert.ok(Buffer.isBuffer(png));
  assert.deepEqual(pngSize(png), { width: 240, height: 120 });
  assert.ok(png.length > 100);

  const esmRenderer = new esm.Renderer();
  const svg = await esmRenderer.renderSvg(node, { width: 240, height: 120 });
  assert.equal(typeof svg, 'string');
  assert.match(svg, /^<svg[ >]/);
  assert.match(svg, /width="240"/);
  assert.match(svg, /height="120"/);
  assert.ok(svg.includes('</svg>'));

  const jpeg = await renderer.render(node, { width: 240, height: 120, format: 'jpeg', quality: 80 });
  assert.deepEqual([...jpeg.subarray(0, 3)], [0xff, 0xd8, 0xff]);

  return {
    result: {
      name: pkg.name,
      measured: { width: measured.width, height: measured.height },
      text: measuredText,
      png: pngSize(png),
      svg: true,
      jpeg: true,
    },
    assets: [],
  };
}
