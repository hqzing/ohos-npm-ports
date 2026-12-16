import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assertOpenSourceLicense,
  checkPortEligibility,
  sourceRepositoryUrl,
} from '../.github/scripts/ai-port-eligibility.mjs';

function fakeFetch(manifest, source = {}) {
  const calls = [];
  const fetch = async (url) => {
    calls.push(url);
    if (url === 'https://registry.npmjs.org/demo/latest') {
      return { ok: true, json: async () => manifest };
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

test('eligible packages pass license and public-source preflight without download checks', async () => {
  const { fetch, calls } = fakeFetch(manifest);
  const result = await checkPortEligibility('demo', { fetch, includeManifest: true });
  assert.deepEqual(calls, [
    'https://registry.npmjs.org/demo/latest',
    'https://github.com/example/demo',
  ]);
  assert.equal(result.version, '1.2.3');
  assert.equal(result.license, 'MIT');
  assert.equal(result.repository, 'https://github.com/example/demo');
  assert.equal(result.manifest.name, 'demo');
  assert.ok(!calls.some((url) => url.includes('downloads')));
});

test('closed packages stop before any source or AI work', async () => {
  const { fetch, calls } = fakeFetch({ ...manifest, license: 'UNLICENSED' });
  await assert.rejects(checkPortEligibility('demo', { fetch }), (error) => {
    assert.equal(error.code, 'license');
    assert.match(error.message, /UNLICENSED/);
    return true;
  });
  assert.deepEqual(calls, ['https://registry.npmjs.org/demo/latest']);
});

test('missing, private, and login-redirected repositories are rejected', async () => {
  const missing = fakeFetch({ ...manifest, repository: undefined });
  await assert.rejects(checkPortEligibility('demo', { fetch: missing.fetch }), /public source repository is required/);
  const privateSource = fakeFetch(manifest, { ok: false, status: 404 });
  await assert.rejects(checkPortEligibility('demo', { fetch: privateSource.fetch }), (error) => {
    assert.equal(error.code, 'source');
    assert.match(error.message, /not publicly accessible/);
    return true;
  });
  const login = fakeFetch(manifest, { url: 'https://github.com/login?return_to=example' });
  await assert.rejects(checkPortEligibility('demo', { fetch: login.fetch }), /not publicly accessible/);
});

test('temporary source failures remain retryable instead of being treated as closed source', async () => {
  const unavailable = fakeFetch(manifest, { ok: false, status: 503 });
  await assert.rejects(checkPortEligibility('demo', { fetch: unavailable.fetch }), (error) => {
    assert.equal(error.code, 'registry');
    assert.match(error.message, /retry later/);
    return true;
  });
});

test('registry metadata must match the requested package', async () => {
  const { fetch } = fakeFetch({ ...manifest, name: 'another-package' });
  await assert.rejects(checkPortEligibility('demo', { fetch }), (error) => {
    assert.equal(error.code, 'registry');
    assert.match(error.message, /mismatched metadata/);
    return true;
  });
});
