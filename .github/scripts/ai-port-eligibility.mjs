const openLicenses = new Set([
  '0BSD', 'AFL-3.0', 'AGPL-3.0-only', 'AGPL-3.0-or-later', 'Apache-1.1', 'Apache-2.0',
  'Artistic-2.0', 'BlueOak-1.0.0', 'BSD-1-Clause', 'BSD-2-Clause', 'BSD-3-Clause',
  'BSD-3-Clause-Clear', 'BSD-4-Clause', 'BSL-1.1', 'CC0-1.0', 'CDDL-1.0', 'CDDL-1.1',
  'CPL-1.0', 'curl', 'EPL-1.0', 'EPL-2.0', 'EUPL-1.1', 'EUPL-1.2', 'GPL-2.0-only',
  'GPL-2.0-or-later', 'GPL-3.0-only', 'GPL-3.0-or-later', 'HPND', 'ICU', 'ISC',
  'LGPL-2.0-only', 'LGPL-2.0-or-later', 'LGPL-2.1-only', 'LGPL-2.1-or-later',
  'LGPL-3.0-only', 'LGPL-3.0-or-later', 'Libpng', 'MIT', 'MIT-0', 'MPL-2.0',
  'MulanPSL-2.0', 'NCSA', 'OFL-1.1', 'OpenSSL', 'OSL-3.0', 'PostgreSQL', 'PSF-2.0',
  'Python-2.0', 'Ruby', 'Unlicense', 'UPL-1.0', 'W3C', 'WTFPL', 'X11', 'Zlib', 'ZPL-2.1',
].map((license) => license.toLowerCase()));
const openExceptions = new Set([
  'Autoconf-exception-3.0', 'Bison-exception-2.2', 'Classpath-exception-2.0',
  'GCC-exception-3.1', 'Linux-syscall-note', 'LLVM-exception', 'OpenSSL-exception',
].map((exception) => exception.toLowerCase()));

function reject(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function validLicenseExpression(expression) {
  const tokens = expression.trim().replace(/([()])/g, ' $1 ').split(/\s+/).filter(Boolean);
  let position = 0;
  function primary() {
    if (tokens[position] === '(') {
      position++;
      if (!parseExpression()) return false;
      if (tokens[position] !== ')') return false;
      position++;
      return true;
    }
    const token = tokens[position++];
    if (!token || ['AND', 'OR', 'WITH', ')'].includes(token.toUpperCase())) return false;
    let license = token.toLowerCase();
    const later = license.endsWith('+');
    if (later) license = license.slice(0, -1);
    if (/^(?:a|l)?gpl-\d+\.\d+$/.test(license)) license = `${license}-${later ? 'or-later' : 'only'}`;
    if (!openLicenses.has(license)) return false;
    if (tokens[position]?.toUpperCase() === 'WITH') {
      position++;
      const exception = tokens[position++];
      if (!exception || !openExceptions.has(exception.toLowerCase())) return false;
    }
    return true;
  }
  function parseExpression() {
    if (!primary()) return false;
    while (['AND', 'OR'].includes(tokens[position]?.toUpperCase())) {
      position++;
      if (!primary()) return false;
    }
    return true;
  }
  return tokens.length > 0 && parseExpression() && position === tokens.length;
}

export function assertOpenSourceLicense(manifest, upstream = manifest.name ?? 'package') {
  const declared = manifest.license ?? manifest.licenses;
  const expressions = (Array.isArray(declared) ? declared : [declared])
    .map((value) => typeof value === 'string' ? value : value?.type)
    .filter((value) => typeof value === 'string' && value.trim());
  const accepted = expressions.find((expression) => validLicenseExpression(expression));
  if (!accepted) {
    const detail = expressions.join(', ') || 'missing license';
    reject('license', `${upstream}: cannot verify an open-source license (${detail}); refusing to port`);
  }
  return accepted;
}

export function sourceRepositoryUrl(repository, upstream = 'package') {
  const declared = typeof repository === 'string' ? repository : repository?.url;
  if (!declared || typeof declared !== 'string') reject('source', `${upstream}: a public source repository is required`);
  let value = declared.trim().replace(/^git\+/, '');
  const shorthand = value.match(/^(github|gitlab|bitbucket):(.+)$/);
  if (shorthand) {
    const hosts = { github: 'github.com', gitlab: 'gitlab.com', bitbucket: 'bitbucket.org' };
    value = `https://${hosts[shorthand[1]]}/${shorthand[2]}`;
  } else if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value)) {
    value = `https://github.com/${value}`;
  } else {
    value = value.replace(/^git@github\.com:/, 'https://github.com/');
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    reject('source', `${upstream}: invalid source repository URL: ${declared}`);
  }
  if (['git:', 'ssh:', 'http:'].includes(url.protocol)) {
    url = new URL(`https://${url.host}${url.pathname}${url.search}${url.hash}`);
  }
  if (url.protocol !== 'https:') reject('source', `${upstream}: source repository must be publicly accessible over HTTPS`);
  url.username = '';
  url.password = '';
  url.port = '';
  url.hash = '';
  url.search = '';
  url.pathname = url.pathname.replace(/\.git\/?$/, '').replace(/\/+$/, '');
  if (!url.pathname || url.pathname === '/') reject('source', `${upstream}: invalid source repository URL: ${declared}`);
  return url.href;
}

async function requestJson(url, upstream, fetchImpl, resource = 'npm metadata') {
  let response;
  try {
    response = await fetchImpl(url, { signal: AbortSignal.timeout(30000) });
  } catch (error) {
    reject('registry', `${upstream}: ${resource} request failed: ${error.message}`);
  }
  if (!response.ok) reject('registry', `${upstream}: ${resource} request returned HTTP ${response.status}`);
  try {
    return await response.json();
  } catch {
    reject('registry', `${upstream}: ${resource} response was not valid JSON`);
  }
}

function recentPublication(packument, version, upstream, now) {
  const publishedAt = packument.time?.[version];
  const timestamp = Date.parse(publishedAt ?? '');
  if (!publishedAt || !Number.isFinite(timestamp)) {
    reject('activity', `${upstream}: cannot verify the publication date of ${version}`);
  }
  const cutoff = new Date(now);
  cutoff.setUTCFullYear(cutoff.getUTCFullYear() - 1);
  if (timestamp < cutoff.getTime()) {
    reject('activity', `${upstream}: latest version ${version} was published on ${publishedAt}, more than one year ago; refusing to port`);
  }
  return publishedAt;
}

async function downloadStatistics(upstream, fetchImpl) {
  const result = await requestJson(
    `https://api.npmjs.org/downloads/point/last-week/${encodeURIComponent(upstream)}`,
    upstream,
    fetchImpl,
    'npm download statistics',
  );
  if (result.package !== upstream || !Number.isInteger(result.downloads) || result.downloads < 0) {
    reject('registry', `${upstream}: invalid npm weekly download statistics`);
  }
  return { count: result.downloads, start: result.start, end: result.end };
}

async function assertPublicSource(repository, upstream, fetchImpl) {
  let response;
  try {
    response = await fetchImpl(repository, { redirect: 'follow', signal: AbortSignal.timeout(30000) });
    await response.body?.cancel();
  } catch (error) {
    reject('registry', `${upstream}: public source repository request failed: ${error.message}`);
  }
  if (response.status === 429 || response.status >= 500) {
    reject('registry', `${upstream}: source repository returned HTTP ${response.status}; retry later`);
  }
  const finalUrl = new URL(response.url || repository);
  const login = /(?:^|\/)(?:login|sign_in|users\/sign_in)(?:\/|$)/.test(finalUrl.pathname);
  if (!response.ok || finalUrl.protocol !== 'https:' || login) {
    reject('source', `${upstream}: source repository is not publicly accessible: ${repository}`);
  }
}

export async function checkPortEligibility(upstream, {
  fetch: fetchImpl = fetch,
  includeManifest = false,
  minimumWeeklyDownloads = 1000,
  now = () => new Date(),
} = {}) {
  if (!/^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/.test(upstream)) reject('input', `Invalid upstream npm package: ${upstream}`);
  const manifest = await requestJson(`https://registry.npmjs.org/${encodeURIComponent(upstream)}/latest`, upstream, fetchImpl);
  if (manifest.name !== upstream || typeof manifest.version !== 'string' || !manifest.version) {
    reject('registry', `${upstream}: registry returned incomplete or mismatched metadata`);
  }
  const license = assertOpenSourceLicense(manifest, upstream);
  const repository = sourceRepositoryUrl(manifest.repository, upstream);
  const packument = await requestJson(`https://registry.npmjs.org/${encodeURIComponent(upstream)}`, upstream, fetchImpl);
  const publishedAt = recentPublication(packument, manifest.version, upstream, now());
  const weeklyDownloads = minimumWeeklyDownloads === null ? null : await downloadStatistics(upstream, fetchImpl);
  if (weeklyDownloads && weeklyDownloads.count < minimumWeeklyDownloads) {
    reject('downloads', `${upstream}: only ${weeklyDownloads.count} downloads in the preceding seven days; at least ${minimumWeeklyDownloads} required`);
  }
  await assertPublicSource(repository, upstream, fetchImpl);
  return {
    upstream,
    version: manifest.version,
    license,
    repository,
    publishedAt,
    ...(weeklyDownloads ? { weeklyDownloads } : {}),
    ...(includeManifest ? { manifest } : {}),
  };
}
