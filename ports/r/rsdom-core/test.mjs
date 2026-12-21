import assert from 'node:assert/strict';
import {
  closeSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@rsdom/core';
const portPackage = '@ohos-npm-ports/rsdom-core';
const nativeRelative = 'native/openharmony-arm64/jsdom-native.node';

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
}

export default async function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  resolvePackage,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.ok(
      Array.isArray(pkg.files) && pkg.files.includes(nativeRelative),
      'published files must include the OpenHarmony binding',
    );
    assert.equal(pkg.scripts?.prepare, undefined, 'source prepare script must not be published');
    assert.equal(pkg.scripts?.prepack, undefined, 'source prepack script must not be published');
    assert.equal(pkg.dependencies?.['@rsdom/core-wasm32-wasi'], version);
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 8, 'desktop platform bindings must remain optional');
    for (const [name, range] of Object.entries(optional)) {
      assert.ok(name.startsWith('@rsdom/core-'), `unexpected optional dependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must track the upstream version`);
    }
    assertAarch64Elf(join(packageRoot, ...nativeRelative.split('/')));
  }

  const api = requirePackage(upstream);
  const { JSDOM, VirtualConsole, CookieJar, toughCookie, requestInterceptor } = api;
  assert.equal(typeof JSDOM, 'function');
  assert.equal(typeof JSDOM.fragment, 'function');
  assert.equal(typeof JSDOM.fromFile, 'function');
  assert.equal(typeof JSDOM.fromURL, 'function');
  assert.equal(typeof VirtualConsole, 'function');
  assert.equal(typeof CookieJar, 'function');
  assert.equal(typeof toughCookie?.CookieJar, 'function');
  assert.equal(typeof requestInterceptor, 'function');

  const dom = new JSDOM(
    '<!DOCTYPE html><html><head><title>Port Test</title>'
      + '<style>#app > p { color: rgb(255, 0, 0); }</style></head>'
      + '<body><main id="app" data-kind="demo"><p class="lead">Hello <b>world</b></p>'
      + '<ul><li>alpha</li><li>beta</li></ul>'
      + '<input id="name" value="initial"></main></body></html>',
    {
      url: 'https://example.test/page',
      includeNodeLocations: true,
      pretendToBeVisual: true,
    },
  );
  const doc = dom.window.document;
  assert.equal(doc.title, 'Port Test');
  const app = doc.querySelector('#app');
  assert.ok(app, 'main element must parse');
  assert.equal(app.dataset.kind, 'demo');
  assert.equal(doc.querySelector('p.lead').textContent, 'Hello world');
  assert.deepEqual(
    [...doc.querySelectorAll('#app > ul > li')].map((item) => item.textContent),
    ['alpha', 'beta'],
  );
  assert.ok(app.matches('main#app[data-kind="demo"]'));
  assert.equal(doc.querySelector('b').closest('p').className, 'lead');
  assert.equal(doc.querySelector('main:has(li)'), app);
  assert.equal(dom.window.getComputedStyle(doc.querySelector('p')).color, 'rgb(255, 0, 0)');
  assert.equal(doc.getElementById('name').value, 'initial');
  doc.getElementById('name').value = 'changed';
  assert.equal(doc.getElementById('name').value, 'changed');

  let clickCount = 0;
  let eventPhase = null;
  const button = doc.createElement('button');
  button.textContent = 'Click';
  button.addEventListener('click', (event) => {
    clickCount += 1;
    eventPhase = event.eventPhase;
  });
  doc.body.appendChild(button);
  assert.equal(button.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })), true);
  assert.equal(clickCount, 1);
  assert.equal(eventPhase, 2);

  const mutationRecords = [];
  const observer = new dom.window.MutationObserver((records) => mutationRecords.push(...records));
  observer.observe(app, { attributes: true, childList: true, subtree: true });
  app.setAttribute('data-count', '2');
  const appended = doc.createElement('span');
  appended.textContent = 'added';
  app.appendChild(appended);
  await new Promise((resolve) => setTimeout(resolve, 0));
  observer.disconnect();
  assert.ok(mutationRecords.some((record) => record.type === 'attributes' && record.attributeName === 'data-count'));
  assert.ok(mutationRecords.some((record) => record.type === 'childList' && record.addedNodes.length === 1));

  assert.match(dom.serialize(), /<title>Port Test<\/title>/);
  assert.match(app.outerHTML, /data-count="2"/);
  const fragment = JSDOM.fragment('<span data-fragment="yes">fragment</span>');
  assert.equal(fragment.querySelector('span').textContent, 'fragment');
  assert.equal(fragment.querySelector('span').dataset.fragment, 'yes');
  const location = dom.nodeLocation(doc.querySelector('p.lead'));
  assert.equal(location.startTag.startLine, 1);
  assert.ok(location.startOffset >= 0 && location.endOffset > location.startOffset);
  dom.reconfigure({ url: 'https://example.test/other' });
  assert.equal(dom.window.location.href, 'https://example.test/other');
  assert.equal(doc.URL, 'https://example.test/other');

  const scriptDom = new JSDOM(
    '<!doctype html><body><div id="out"></div>'
      + '<script>document.getElementById("out").textContent = "ran:" + (typeof window);'
      + 'document.body.setAttribute("data-script", "ok");</script></body>',
    { runScripts: 'dangerously' },
  );
  assert.equal(scriptDom.window.document.getElementById('out').textContent, 'ran:object');
  assert.equal(scriptDom.window.document.body.getAttribute('data-script'), 'ok');

  let scriptError = null;
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (error) => {
    scriptError = error;
  });
  const errorDom = new JSDOM('<script>throw new Error("port-boom")</script>', {
    runScripts: 'dangerously',
    virtualConsole,
  });
  assert.ok(errorDom);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(scriptError, 'script error must be reported through the virtual console');
  assert.match(scriptError.message, /port-boom/);

  const xmlDom = new JSDOM(
    '<?xml version="1.0" encoding="UTF-8"?><root><item id="a">one</item><item id="b">two</item></root>',
    { contentType: 'application/xml' },
  );
  assert.equal(xmlDom.window.document.documentElement.localName, 'root');
  assert.deepEqual(
    [...xmlDom.window.document.querySelectorAll('item')].map((item) => item.textContent),
    ['one', 'two'],
  );

  const jar = new CookieJar();
  await jar.setCookie('session=abc; Path=/; HttpOnly', 'https://example.test/');
  await jar.setCookie('theme=dark; Path=/', 'https://example.test/');
  const cookies = await jar.getCookies('https://example.test/path');
  assert.equal(cookies.length, 2);
  const session = cookies.find((cookie) => cookie.key === 'session');
  assert.equal(session?.value, 'abc');
  assert.equal(session?.httpOnly, true);
  const theme = cookies.find((cookie) => cookie.key === 'theme');
  assert.equal(theme?.value, 'dark');
  assert.equal(theme?.httpOnly, false);
  const jarDom = new JSDOM('<!doctype html><p>cookies</p>', {
    cookieJar: jar,
    url: 'https://example.test/',
  });
  assert.equal(jarDom.cookieJar, jar);
  assert.equal(jarDom.window.document.cookie, 'theme=dark');

  const workDir = mkdtempSync(join(tmpdir(), 'rsdom-port-'));
  let byteEncoding = '';
  try {
    const utf8Path = join(workDir, 'page.html');
    writeFileSync(
      utf8Path,
      '<!doctype html><meta charset="utf-8"><title>From File</title><p id="file">café</p>\n',
      'utf8',
    );
    const fromFile = await JSDOM.fromFile(utf8Path);
    assert.equal(fromFile.window.document.title, 'From File');
    assert.equal(fromFile.window.document.getElementById('file').textContent, 'café');
    assert.match(fromFile.window.document.URL, /^file:\/\//);

    const latinPath = join(workDir, 'latin1.html');
    writeFileSync(
      latinPath,
      Buffer.concat([
        Buffer.from('<!doctype html><meta charset="windows-1252"><p id="latin">caf'),
        Buffer.from([0xe9]),
        Buffer.from('</p>'),
      ]),
    );
    const latin = await JSDOM.fromFile(latinPath);
    byteEncoding = latin.window.document.characterSet;
    assert.equal(byteEncoding, 'windows-1252');
    assert.equal(latin.window.document.getElementById('latin').textContent, 'café');

    const bytes = new JSDOM(
      Buffer.from('<!doctype html><p id="bytes">byte-parsed</p>', 'utf8'),
      { contentType: 'text/html; charset=utf-8' },
    );
    assert.equal(bytes.window.document.getElementById('bytes').textContent, 'byte-parsed');
  } finally {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  let openHarmonyBindingLoaded = false;
  if (mode === 'overrides' && process.platform === 'openharmony' && process.arch === 'arm64') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const binaryPath = join(packageRoot, ...nativeRelative.split('/'));
    const loaded = Object.keys(projectRequire.cache).map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file.endsWith(`/${nativeRelative}`)),
      `loader did not select the bundled OpenHarmony binding: ${loaded.filter((file) => file.endsWith('.node')).join(', ')}`,
    );
    const native = projectRequire(binaryPath);
    for (const name of [
      'nativeVersion',
      'parseCss',
      'parseXml',
      'takeXmlOps',
      'xmlOpsBufferLength',
      'parseHtmlDocument',
      'parseHtmlFragment',
      'decodeHtmlBytes',
      'sniffXmlEncoding',
      'sniffHtmlEncoding',
      'parseHtmlDocumentBytes',
    ]) {
      assert.equal(typeof native[name], 'function', `missing native export ${name}`);
    }
    assert.equal(native.nativeVersion(), '0.1.0');
    const parsed = native.parseHtmlDocument('<p>OpenHarmony</p>', true, false, false);
    assert.ok(ArrayBuffer.isView(parsed.ops) && parsed.ops.length > 0);
    assert.ok(parsed.strings.includes('OpenHarmony'));
    const fragmentResult = native.parseHtmlFragment('<b>fragment</b>', 'div', 1, false, false, true);
    assert.ok(ArrayBuffer.isView(fragmentResult.ops) && fragmentResult.strings.includes('fragment'));
    const xmlBuffer = new Uint32Array(native.xmlOpsBufferLength());
    const xmlExtra = native.parseXml('<root><item/></root>', undefined, xmlBuffer);
    assert.equal(typeof xmlExtra, 'string');
    const xmlOps = xmlBuffer[0] === 0 ? native.takeXmlOps() : xmlBuffer;
    assert.ok(xmlOps.length > 0 && xmlOps[0] > 0, 'native XML parser returned no instructions');
    const css = native.parseCss('a { color: red; }', 0);
    assert.ok(css && ArrayBuffer.isView(css.ops));
    assert.equal(native.decodeHtmlBytes(new Uint8Array([0x63, 0x61, 0x66, 0xe9]), 'windows-1252'), 'café');
    assert.equal(
      native.sniffHtmlEncoding(
        new Uint8Array(Buffer.from('<!doctype html><meta charset="windows-1252">')),
        undefined,
      ),
      'windows-1252',
    );
    openHarmonyBindingLoaded = true;
  }

  return {
    result: {
      platform: process.platform,
      arch: process.arch,
      domTitle: doc.title,
      computedColor: 'rgb(255, 0, 0)',
      scriptExecution: true,
      virtualConsoleErrors: 1,
      xmlItems: 2,
      byteEncoding,
      cookieCount: cookies.length,
      mutationRecords: mutationRecords.length,
      openHarmonyBindingLoaded,
    },
    assets: [],
  };
}
