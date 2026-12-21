import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertOpenSourceLicense,
  checkPortEligibility,
  sourceRepositoryUrl,
} from '../.github/scripts/ai-port-eligibility.mjs';

function fakeFetch(manifest, source = {}, {
  downloads = 1000,
  publishedAt = '2026-06-01T00:00:00.000Z',
} = {}) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    if (url === 'https://registry.npmjs.org/demo/latest') {
      return { ok: true, json: async () => manifest };
    }
    if (url === 'https://registry.npmjs.org/demo') {
      return { ok: true, json: async () => ({ time: { [manifest.version]: publishedAt } }) };
    }
    if (url === 'https://api.npmjs.org/downloads/point/last-week/demo') {
      return { ok: true, json: async () => ({ package: 'demo', downloads, start: '2026-12-09', end: '2026-12-15' }) };
    }
    if (url === 'https://github.com/example/demo') {
      return {
        ok: source.ok ?? true,
        status: source.status ?? 200,
        url: source.url ?? url,
        body: null,
      };
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  return { fetch, calls };
}

const manifest = {
  name: 'demo',
  version: '1.2.3',
  license: 'MIT',
  repository: { url: 'git+https://github.com/example/demo.git' },
};
const now = () => new Date('2026-12-16T00:00:00.000Z');

test('license validation accepts open SPDX expressions and rejects closed or ambiguous terms', () => {
  for (const license of ['MIT', 'mit', '(MIT OR Apache-2.0) AND ISC', 'GPL-3.0+', 'MPL-2.0']) {
    assert.equal(assertOpenSourceLicense({ name: 'demo', license }), license);
  }
  assert.equal(assertOpenSourceLicense({ license: { type: 'ISC' } }), 'ISC');
  for (const license of ['UNLICENSED', 'BUSL-1.1', 'SEE LICENSE IN LICENSE', 'MIT OR LicenseRef-Proprietary', 'MIT OR', '']) {
    assert.throws(() => assertOpenSourceLicense({ name: 'demo', license }), (error) => {
      assert.equal(error.code, 'license');
      assert.match(error.message, /refusing to port/);
      return true;
    });
  }
});

test('repository normalization produces an anonymous HTTPS source URL', () => {
  for (const repository of [
    'git+https://github.com/example/demo.git',
    'git+ssh://git@github.com/example/demo.git',
    'git@github.com:example/demo.git',
    'github:example/demo',
    'example/demo',
  ]) {
    assert.equal(sourceRepositoryUrl(repository), 'https://github.com/example/demo');
  }
  assert.equal(sourceRepositoryUrl({ url: 'https://gitlab.com/example/demo.git#main' }), 'https://gitlab.com/example/demo');
  assert.throws(() => sourceRepositoryUrl(undefined, 'demo'), /public source repository is required/);
});

test('eligible packages pass all mechanical preflight checks', async () => {
  const { fetch, calls } = fakeFetch(manifest);
  const result = await checkPortEligibility('demo', { now, fetch, includeManifest: true });
  assert.deepEqual(calls, [
    'https://registry.npmjs.org/demo/latest',
    'https://registry.npmjs.org/demo',
    'https://api.npmjs.org/downloads/point/last-week/demo',
    'https://github.com/example/demo',
  ]);
  assert.equal(result.version, '1.2.3');
  assert.equal(result.license, 'MIT');
  assert.equal(result.repository, 'https://github.com/example/demo');
  assert.equal(result.publishedAt, '2026-06-01T00:00:00.000Z');
  assert.equal(result.weeklyDownloads.count, 1000);
  assert.equal(result.manifest.name, 'demo');
});

test('closed packages stop before any source or AI work', async () => {
  const { fetch, calls } = fakeFetch({ ...manifest, license: 'UNLICENSED' });
  await assert.rejects(checkPortEligibility('demo', { now, fetch }), (error) => {
    assert.equal(error.code, 'license');
    assert.match(error.message, /UNLICENSED/);
    return true;
  });
  assert.deepEqual(calls, ['https://registry.npmjs.org/demo/latest']);
});

test('fewer than 1000 weekly downloads are rejected before source access', async () => {
  const { fetch, calls } = fakeFetch(manifest, {}, { downloads: 999 });
  await assert.rejects(checkPortEligibility('demo', { now, fetch }), (error) => {
    assert.equal(error.code, 'downloads');
    assert.match(error.message, /at least 1000 required/);
    return true;
  });
  assert.ok(!calls.includes('https://github.com/example/demo'));
});

test('a latest version older than one year is rejected', async () => {
  const { fetch, calls } = fakeFetch(manifest, {}, { publishedAt: '2025-12-15T23:59:59.999Z' });
  await assert.rejects(checkPortEligibility('demo', { now, fetch }), (error) => {
    assert.equal(error.code, 'activity');
    assert.match(error.message, /more than one year ago/);
    return true;
  });
  assert.ok(!calls.some((url) => url.includes('downloads')));
});

test('a latest version published exactly one year ago passes', async () => {
  const publishedAt = '2025-12-16T00:00:00.000Z';
  const { fetch } = fakeFetch(manifest, {}, { publishedAt });
  const result = await checkPortEligibility('demo', { now, fetch });
  assert.equal(result.publishedAt, publishedAt);
});

test('download statistics can remain a separate scanner-side filter', async () => {
  const { fetch, calls } = fakeFetch(manifest);
  const result = await checkPortEligibility('demo', { now, fetch, minimumWeeklyDownloads: null });
  assert.equal(result.weeklyDownloads, undefined);
  assert.ok(!calls.some((url) => url.includes('downloads')));
});

test('missing, private, and login-redirected repositories are rejected', async () => {
  const missing = fakeFetch({ ...manifest, repository: undefined });
  await assert.rejects(checkPortEligibility('demo', { now, fetch: missing.fetch }), /public source repository is required/);
  const privateSource = fakeFetch(manifest, { ok: false, status: 404 });
  await assert.rejects(checkPortEligibility('demo', { now, fetch: privateSource.fetch }), (error) => {
    assert.equal(error.code, 'source');
    assert.match(error.message, /not publicly accessible/);
    return true;
  });
  const login = fakeFetch(manifest, { url: 'https://github.com/login?return_to=example' });
  await assert.rejects(checkPortEligibility('demo', { now, fetch: login.fetch }), /not publicly accessible/);
});

test('temporary source failures remain retryable instead of being treated as closed source', async () => {
  const unavailable = fakeFetch(manifest, { ok: false, status: 503 });
  await assert.rejects(checkPortEligibility('demo', { now, fetch: unavailable.fetch }), (error) => {
    assert.equal(error.code, 'registry');
    assert.match(error.message, /retry later/);
    return true;
  });
});

test('registry metadata must match the requested package', async () => {
  const { fetch } = fakeFetch({ ...manifest, name: 'another-package' });
  await assert.rejects(checkPortEligibility('demo', { now, fetch }), (error) => {
    assert.equal(error.code, 'registry');
    assert.match(error.message, /mismatched metadata/);
    return true;
  });
});
