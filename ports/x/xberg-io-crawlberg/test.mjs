import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@xberg-io/crawlberg';
const portPackage = '@ohos-npm-ports/xberg-io-crawlberg';
const slotPackage = '@ohos-npm-ports/xberg-io-crawlberg-openharmony-arm64';
const nativeBinary = 'crawlberg-node.openharmony-arm64.node';

function listen(handler) {
  return new Promise((resolve, reject) => {
    const server = createServer(handler);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function close(server) {
  return new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  });
}

export default async function test({ requirePackage, importPackage, resolvePackage, projectDir, mode, version, revision }) {
  const manifestPath = join(dirname(resolvePackage(upstream)), 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.equal(pkg.optionalDependencies[slotPackage], `${version}-${revision}`);
    for (const [name, range] of Object.entries(pkg.optionalDependencies)) {
      if (name.startsWith('@xberg-io/crawlberg-')) assert.equal(range, version, name);
    }
  }

  const cjs = requirePackage(upstream);
  const esm = await importPackage(upstream);
  assert.equal(esm.default, cjs);
  for (const api of [cjs, esm]) {
    for (const name of [
      'createEngine',
      'scrape',
      'crawl',
      'mapUrls',
      'batchScrape',
      'batchCrawl',
      'generateCitations',
      'crawlConfigDefault',
      'contentConfigDefault',
      'browserConfigDefault',
      'ssrfPolicyDefault',
      'ssrfPolicyFromEnv',
    ]) {
      assert.equal(typeof api[name], 'function', name);
    }
  }
  assert.equal(cjs.LinkType.Internal, 'internal');
  assert.equal(cjs.LinkType.External, 'external');
  assert.equal(cjs.AssetCategory.Image, 'image');

  const citations = cjs.generateCitations(
    'Read [Example](https://example.com) and ![logo](https://example.com/logo.png).',
  );
  assert.equal(citations.content, 'Read Example[1] and ![logo](https://example.com/logo.png).');
  assert.deepEqual(citations.references, [{ index: 1, url: 'https://example.com', text: 'Example' }]);
  assert.equal(typeof cjs.crawlConfigDefault(), 'object');
  assert.equal(typeof cjs.crawlConfigDefault().respectRobotsTxt, 'boolean');
  assert.equal(typeof cjs.ssrfPolicyDefault().denyPrivate, 'boolean');

  const previousAllowPrivate = process.env.CRAWLBERG_ALLOW_PRIVATE_NETWORK;
  process.env.CRAWLBERG_ALLOW_PRIVATE_NETWORK = 'true';
  const server = await listen((request, response) => {
    if (request.url === '/robots.txt') {
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      response.end('User-agent: *\nAllow: /\n');
      return;
    }
    if (request.url === '/child') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(
        '<!doctype html><html lang="en"><head><title>Child Page</title></head>' +
          '<body><main><h1>Child</h1><p>Nested page content.</p></main></body></html>',
      );
      return;
    }
    if (request.url === '/') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end(
        '<!doctype html><html lang="en"><head>' +
          '<title>OpenHarmony Crawlberg</title>' +
          '<meta name="description" content="Installed package smoke test">' +
          '</head><body><main>' +
          '<h1>OpenHarmony Crawlberg</h1>' +
          '<p>Scrape <strong>markdown</strong> and follow <a href="/child">Child</a>.</p>' +
          '</main></body></html>',
      );
      return;
    }
    response.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    response.end('not found');
  });

  let summary;
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const engine = cjs.createEngine({
      maxDepth: 1,
      maxPages: 4,
      respectRobotsTxt: false,
      rateLimitMs: 0,
      requestTimeout: 10000,
      ssrfDenyPrivateExplicit: false,
    });
    assert.equal(typeof engine.crawlStream, 'function');

    const scraped = await cjs.scrape(engine, `${base}/`);
    assert.equal(scraped.statusCode, 200);
    assert.equal(scraped.metadata.title, 'OpenHarmony Crawlberg');
    assert.equal(scraped.metadata.description, 'Installed package smoke test');
    assert.match(scraped.markdown.content, /OpenHarmony Crawlberg/);
    assert.match(scraped.markdown.content, /\*\*markdown\*\*/);
    assert.match(scraped.markdown.content, /\[Child\]\([^)]*\/child\)/);
    const childLink = scraped.links.find((link) => link.url === `${base}/child`);
    assert.ok(childLink, 'expected internal child link');
    assert.equal(childLink.linkType, 'internal');
    assert.equal(childLink.text, 'Child');

    const batch = await esm.batchScrape(engine, [`${base}/`, `${base}/child`]);
    assert.equal(batch.totalCount, 2);
    assert.equal(batch.completedCount, 2);
    assert.equal(batch.failedCount, 0);
    assert.deepEqual(
      batch.results.map((entry) => entry.result.metadata.title).sort(),
      ['Child Page', 'OpenHarmony Crawlberg'].sort(),
    );

    const crawled = await cjs.crawl(engine, `${base}/`);
    assert.equal(crawled.error ?? '', '');
    const pageUrls = (crawled.pages ?? []).map((page) => page.url).sort();
    assert.deepEqual(pageUrls, [`${base}/`, `${base}/child`].sort());
    assert.ok(crawled.pages.every((page) => page.statusCode === 200));
    const childPage = crawled.pages.find((page) => page.url === `${base}/child`);
    assert.equal(childPage.metadata.title, 'Child Page');
    assert.match(childPage.markdown.content, /Nested page content/);

    let nativeSlotLoaded = false;
    if (process.platform === 'openharmony') {
      assert.equal(mode, 'overrides');
      const slotRoot = dirname(resolvePackage(slotPackage));
      const slotManifestPath = join(slotRoot, 'package.json');
      const slotManifest = JSON.parse(readFileSync(slotManifestPath, 'utf8'));
      assert.equal(slotManifest.name, slotPackage);
      assert.equal(slotManifest.version, `${version}-${revision}`);
      assert.deepEqual(slotManifest.os, ['openharmony']);
      assert.deepEqual(slotManifest.cpu, ['arm64']);
      const binaryPath = join(slotRoot, nativeBinary);
      assert.ok(statSync(binaryPath).size > 0);
      assert.equal(readFileSync(binaryPath).subarray(0, 4).toString('hex'), '7f454c46');
      const projectRequire = createRequire(join(projectDir, 'package.json'));
      const loadedBindings = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
      assert.ok(
        loadedBindings.includes(binaryPath),
        `OpenHarmony loader did not load ${binaryPath}: ${loadedBindings.join(', ')}`,
      );
      const slot = requirePackage(slotPackage);
      assert.equal(slot.generateCitations('[Slot](https://slot.example)').content, 'Slot[1]');
      nativeSlotLoaded = true;
    }

    summary = {
      title: scraped.metadata.title,
      description: scraped.metadata.description,
      links: scraped.links.length,
      batchCompleted: batch.completedCount,
      crawledPages: crawled.pages.length,
      citations: citations.references.length,
      nativeSlotLoaded,
    };
  } finally {
    await close(server);
    if (previousAllowPrivate === undefined) delete process.env.CRAWLBERG_ALLOW_PRIVATE_NETWORK;
    else process.env.CRAWLBERG_ALLOW_PRIVATE_NETWORK = previousAllowPrivate;
  }

  return { result: summary, assets: [] };
}
