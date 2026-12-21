import assert from 'node:assert/strict';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import path from 'node:path';
import { runInNewContext } from 'node:vm';

const upstream = 'docling.rs';
const portPackage = '@ohos-npm-ports/docling.rs';
const nativeBinary = 'docling-rs.openharmony-arm64.node';

const BUNDLE = Buffer.from(
  'UEsDBBQAAAAIAJpiRV0EmNgkEgAAABAAAAAJAAAAZG9jcy9hLm1kU1Zw5OJKzCnISFQoSa0o4QIAUEsDBBQAAAAIAJpiRV0j33IACgAAAAgAAAAFAAAAYi5jc3ar0KnkMtQx4gIAUEsDBBQAAAAIAJpiRV1dm7CPBAAAAAIAAAAIAAAAdG9vbC5leGXzjQIAUEsDBBQAAAAIAJpiRV2/ec9PEAAAABAAAAALAAAAYnJva2VuLmRvY3jLyy9RSFSoyixQSAQycnIAUEsBAhQDFAAAAAgAmmJFXQSY2CQSAAAAEAAAAAkAAAAAAAAAAAAAAIABAAAAAGRvY3MvYS5tZFBLAQIUAxQAAAAIAJpiRV0j33IACgAAAAgAAAAFAAAAAAAAAAAAAACAATkAAABiLmNzdlBLAQIUAxQAAAAIAJpiRV1dm7CPBAAAAAIAAAAIAAAAAAAAAAAAAACAAWYAAAB0b29sLmV4ZVBLAQIUAxQAAAAIAJpiRV2/ec9PEAAAABAAAAALAAAAAAAAAAAAAACAAZAAAABicm9rZW4uZG9jeFBLBQYAAAAABAAEANkAAADJAAAAAAA=',
  'base64',
);
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const publicApi = [
  'convertFile',
  'convert',
  'convertFileAsync',
  'convertAsync',
  'convertArchiveFile',
  'convertArchive',
  'convertArchiveFileAsync',
  'convertArchiveAsync',
  'DocumentConverter',
  'Pipeline',
  'chunkFile',
  'chunkFileAsync',
  'chunk',
  'chunkAsync',
  'chunkDocument',
  'chunkDocumentAsync',
  'streamFileMarkdown',
  'streamFileChunks',
  'streamChunks',
  'streamDocumentChunks',
  'emailAttachments',
  'emailAttachmentsFile',
  'emailAttachmentsAsync',
  'emailAttachmentsFileAsync',
  'supportedFormats',
  'formatFromName',
  'detectFormat',
  'checkDependencies',
  'registerBackend',
  'registeredBackends',
  'unregisterBackend',
];

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding is empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
  assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
  assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
  assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
}

function verifyOpenHarmonyLoader(root) {
  const source = readFileSync(join(root, 'native.js'), 'utf8');
  assert.match(source, /case 'openharmony':/);
  assert.ok(source.includes(`require('./${nativeBinary}')`));
  let selected;
  const fakeBinding = new Proxy({}, {
    get: (_, name) => (name === '__esModule' ? false : () => {}),
  });
  const module = { exports: {} };
  runInNewContext(source, {
    process: { platform: 'openharmony', arch: 'arm64', env: {} },
    module,
    exports: module.exports,
    require(id) {
      if (id === 'fs' || id === 'node:fs') {
        return {
          existsSync: (target) => target === join('/installed/package', nativeBinary),
          readFileSync: () => '',
        };
      }
      if (id === 'path' || id === 'node:path') return path;
      if (id === `./${nativeBinary}`) {
        selected = id;
        return fakeBinding;
      }
      throw new Error(`unexpected require: ${id}`);
    },
    __dirname: '/installed/package',
    console,
  });
  assert.equal(selected, `./${nativeBinary}`);
  assert.equal(typeof module.exports.convert, 'function');
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = join(projectDir, 'node_modules', ...upstream.split('/'), 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const root = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed');
    assertAarch64Elf(join(root, nativeBinary));
    verifyOpenHarmonyLoader(root);
    const depsSource = readFileSync(join(root, 'deps.js'), 'utf8');
    assert.match(depsSource, /process\.platform === 'openharmony'/);
  }

  const api = requirePackage(upstream);
  const esm = await importPackage(upstream);
  for (const name of publicApi) {
    assert.equal(typeof api[name], 'function', `missing public API ${name}`);
  }
  assert.equal(typeof esm.convert, 'function');

  const md = '# Title\n\nHello **world**.\n\n- one\n- two\n';
  const markdown = api.convert({ name: 'doc', data: Buffer.from(md), format: 'md' });
  assert.equal(markdown.status, 'success');
  assert.deepEqual(markdown.errors, []);
  assert.equal(markdown.format, 'md');
  assert.match(markdown.content, /# Title/);
  assert.match(markdown.content, /Hello/);

  const jsonResult = api.convert({ name: 'doc.md', data: Buffer.from(md) }, { to: 'json' });
  const document = JSON.parse(jsonResult.content);
  assert.equal(document.schema_name, 'DoclingDocument');
  assert.ok(Array.isArray(document.texts) && document.texts.length > 0);
  assert.ok(JSON.stringify(document.texts).includes('Hello'));

  const html = api.convert({
    name: 'page.html',
    data: Buffer.from('<html><body><h1>Heading</h1><p>Body <strong>bold</strong></p></body></html>'),
  });
  assert.equal(html.status, 'success');
  assert.match(html.content, /Heading/);
  assert.match(html.content, /bold/);

  const csv = api.convert({ name: 'table.csv', data: Buffer.from('name,value\nalpha,1\nbeta,2\n') });
  assert.match(csv.content, /\|/);
  assert.match(csv.content, /alpha/);
  assert.match(csv.content, /beta/);

  const pandoc = JSON.parse(api.convert({ name: 'doc', data: Buffer.from(md), format: 'md' }, { to: 'pandoc' }).content);
  assert.deepEqual(pandoc['pandoc-api-version'], [1, 23, 1, 1]);
  assert.equal(pandoc.blocks[0].t, 'Header');

  const scratch = mkdtempSync(join(tmpdir(), 'docling-rs-port-'));
  try {
    const notesFile = join(scratch, 'notes.md');
    writeFileSync(notesFile, md);
    const fileResult = api.convertFile(notesFile);
    assert.equal(fileResult.inputName, 'notes');
    assert.match(fileResult.content, /# Title/);
    const asyncFileResult = await api.convertFileAsync(notesFile, { to: 'json' });
    assert.equal(JSON.parse(asyncFileResult.content).schema_name, 'DoclingDocument');
    const asyncBytesResult = await api.convertAsync({ name: 'doc', data: Buffer.from(md), format: 'md' });
    assert.match(asyncBytesResult.content, /# Title/);

    let streamedFile = '';
    for await (const piece of api.streamFileMarkdown(notesFile)) streamedFile += piece;
    assert.equal(streamedFile, fileResult.content);

    const converter = new api.DocumentConverter({ strict: true });
    assert.match(converter.convert({ name: 'a.md', data: Buffer.from('# A\n') }).content, /# A/);
    assert.match(converter.convert({ name: 'b.md', data: Buffer.from('# B\n') }).content, /# B/);
    const restricted = new api.DocumentConverter({ allowedFormats: ['csv'] });
    assert.throws(() => restricted.convert({ name: 'x.md', data: Buffer.from(md) }));
    assert.throws(() => api.convert({ name: 'x', data: Buffer.from(md), format: 'nope' }));

    const rtf2 = (data) => {
      const lines = data.toString('utf8').split('\n');
      if (lines[0] !== '{\\rtf2}') throw new Error('not rtf2');
      return lines.slice(1).filter(Boolean)
        .map((line) => line.replace(/^\\h1 /, '# ').replace(/^\\p /, ''))
        .join('\n\n');
    };
    const rtf2Bytes = Buffer.from('{\\rtf2}\n\\h1 Notes\n\\p Plain text, in a format of its own.\n');
    const backendName = api.registerBackend({
      extensions: ['.RTF2'],
      mimeTypes: ['application/x-rtf2'],
      sniff: (data) => data.subarray(0, 7).toString() === '{\\rtf2}',
      convert: rtf2,
    });
    try {
      assert.equal(backendName, 'rtf2');
      assert.deepEqual(api.registeredBackends(), [
        { name: 'rtf2', extensions: ['rtf2'], mimeTypes: ['application/x-rtf2'], sniff: true, priority: 0 },
      ]);
      const plugin = api.convert({ name: 'notes.rtf2', data: rtf2Bytes });
      assert.equal(plugin.format, 'plugin');
      assert.equal(plugin.inputName, 'notes');
      assert.match(plugin.content, /# Notes/);
      assert.match(plugin.content, /Plain text/);
      assert.equal(api.convert({ name: 'upload', data: rtf2Bytes }).content, plugin.content);
      assert.equal(
        JSON.parse(api.convert({ name: 'notes.rtf2', data: rtf2Bytes }, { to: 'json' }).content).schema_name,
        'DoclingDocument',
      );
      const pluginChunks = await api.chunkAsync({ name: 'notes.rtf2', data: rtf2Bytes });
      assert.ok(pluginChunks.some((entry) => entry.text.includes('Plain text')));
      const pluginFile = join(scratch, 'notes.rtf2');
      writeFileSync(pluginFile, rtf2Bytes);
      assert.equal(api.convertFile(pluginFile).content, plugin.content);
      assert.equal((await api.convertFileAsync(pluginFile)).content, plugin.content);
    } finally {
      assert.equal(api.unregisterBackend('rtf2'), true);
    }
    assert.equal(api.unregisterBackend('rtf2'), false);
    assert.deepEqual(api.registeredBackends(), []);

    const chunkMd = '# Guide\n\n## Setup\n\nInstall the tools.\n\n- clone\n- build\n\n## Usage\n\nRun it.\n';
    const chunks = api.chunk({ name: 'guide.md', data: Buffer.from(chunkMd) });
    assert.ok(chunks.length >= 3);
    const setup = chunks.find((entry) => entry.text.includes('Install'));
    assert.deepEqual(setup.headings, ['Guide', 'Setup']);
    assert.ok(setup.docItems.length >= 1);
    assert.match(setup.docItems[0], /^#\//);
    assert.equal(setup.contextualized, 'Guide\nSetup\nInstall the tools.');
    const list = chunks.find((entry) => entry.text.includes('clone'));
    assert.equal(list.text, '- clone\n- build');
    assert.deepEqual(await api.chunkAsync({ name: 'guide.md', data: Buffer.from(chunkMd) }), chunks);
    const documentChunks = api.chunkDocument(jsonResult.content);
    assert.ok(documentChunks.length >= 1);
    assert.deepEqual(await api.chunkDocumentAsync(jsonResult.content), documentChunks);

    const streamedChunks = [];
    for await (const entry of api.streamChunks({ name: 'guide.md', data: Buffer.from(chunkMd) })) {
      streamedChunks.push(entry);
    }
    assert.deepEqual(streamedChunks, chunks);
    const streamedDocumentChunks = [];
    for await (const entry of api.streamDocumentChunks(jsonResult.content)) {
      streamedDocumentChunks.push(entry);
    }
    assert.deepEqual(streamedDocumentChunks, documentChunks);
    let firstChunk = null;
    for await (const entry of api.streamChunks({ name: 'guide.md', data: Buffer.from(chunkMd) })) {
      firstChunk = entry;
      break;
    }
    assert.ok(firstChunk && typeof firstChunk.text === 'string');
    await assert.rejects(async () => {
      for await (const entry of api.streamChunks({ name: 'x', data: Buffer.from(md), format: 'nope' })) {
        void entry;
      }
    });
    assert.throws(
      () => api.chunk({ name: 'g.md', data: Buffer.from(chunkMd) }, { chunker: 'semantic' }),
      /unknown chunker/,
    );

    const eml = [
      'From: a@x.com', 'Subject: S', 'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="bb"', '', '--bb',
      'Content-Type: text/plain', '', 'Body.',
      '--bb', 'Content-Type: text/plain; charset=iso-8859-1',
      'Content-Disposition: attachment; filename="note.txt"',
      'Content-Transfer-Encoding: base64', '', Buffer.from('caf\xe9', 'latin1').toString('base64'),
      '--bb', 'Content-Type: application/pdf',
      'Content-Disposition: inline; filename="report.pdf"',
      'Content-Transfer-Encoding: base64', '', Buffer.from('%PDF-1.4 one').toString('base64'),
      '--bb', 'Content-Type: application/pdf',
      'Content-Disposition: attachment; filename="report.pdf"',
      'Content-Transfer-Encoding: base64', '', Buffer.from('%PDF-1.4 two').toString('base64'),
      '--bb--', '',
    ].join('\r\n');
    const attachments = api.emailAttachments({ name: 'm.eml', data: Buffer.from(eml) });
    assert.deepEqual(
      attachments.map((entry) => [entry.name, entry.inline]),
      [['note.txt', false], ['report.pdf', false], ['report-2.pdf', false]],
    );
    assert.equal(attachments[0].contentType, 'text/plain');
    assert.equal(attachments[0].format, 'md');
    assert.equal(attachments[0].size, attachments[0].data.length);
    assert.equal(attachments[2].data.toString(), '%PDF-1.4 two');
    const emlFile = join(scratch, 'm.eml');
    writeFileSync(emlFile, eml);
    assert.deepEqual(api.emailAttachmentsFile(emlFile), attachments);
    assert.deepEqual(await api.emailAttachmentsFileAsync(emlFile), attachments);

    const archiveItems = api.convertArchive({ name: 'bundle.zip', data: BUNDLE });
    assert.deepEqual(
      archiveItems.map((entry) => [entry.path, entry.outcome]),
      [
        ['docs/a.md', 'converted'],
        ['b.csv', 'converted'],
        ['tool.exe', 'skipped'],
        ['broken.docx', 'failed'],
      ],
    );
    assert.ok(archiveItems[0].result.content.includes('alpha text'));
    assert.equal(archiveItems[2].error, 'unsupported file type');
    assert.ok(archiveItems[3].error.includes('docx'));
    assert.equal(archiveItems[3].result ?? null, null);
    const bundleFile = join(scratch, 'bundle.zip');
    writeFileSync(bundleFile, BUNDLE);
    const archiveViaFile = await api.convertArchiveFileAsync(bundleFile, { to: 'json' });
    assert.equal(archiveViaFile.length, 4);
    assert.ok(JSON.parse(archiveViaFile[0].result.content).texts.length > 0);
    assert.throws(() => api.convertArchive({ name: 'x.zip', data: Buffer.from('plain') }));

    const formats = api.supportedFormats();
    assert.ok(formats.includes('md'));
    assert.ok(formats.includes('html'));
    assert.ok(formats.includes('pdf'));
    assert.equal(api.detectFormat(Buffer.from('%PDF-1.7\n')), 'pdf');
    assert.equal(api.detectFormat(Buffer.from('WEBVTT\n\n00:00.000 --> 00:01.000\nhi')), 'vtt');
    assert.equal(api.detectFormat(Buffer.from('just words')), null);
    assert.equal(api.formatFromName('report.pdf'), 'pdf');
    assert.equal(api.formatFromName('page.html'), 'html');
    assert.equal(api.formatFromName('mystery.zzz'), null);

    const dependencyDir = join(scratch, 'no-models');
    mkdirSync(dependencyDir, { recursive: true });
    const dependencyStatus = api.checkDependencies({ dir: dependencyDir });
    assert.equal(typeof dependencyStatus.ready, 'boolean');
    assert.ok(Array.isArray(dependencyStatus.missing));
    assert.equal(dependencyStatus.layout, false);
    assert.equal(dependencyStatus.ready, false);
    if (mode === 'overrides' && process.platform === 'openharmony' && !process.env.ORT_DYLIB_PATH) {
      assert.equal(dependencyStatus.onnxRuntime, false, 'OpenHarmony build must require dynamic ONNX Runtime');
      assert.ok(dependencyStatus.missing.includes('onnxruntime/libonnxruntime.so'));
    }
    if (!dependencyStatus.ready) {
      assert.throws(
        () => api.convert({ name: 'doc.pdf', data: Buffer.from('%PDF-1.4') }),
        /download_dependencies\.sh/,
      );
      await assert.rejects(api.convertFileAsync(join(scratch, 'missing.pdf')), /download_dependencies\.sh/);
      assert.throws(
        () => api.convert({ name: 'scan.png', data: Buffer.from([0]) }),
        /download_dependencies\.sh/,
      );
      const pipeline = new api.Pipeline();
      assert.throws(() => pipeline.convertFile('x.pdf'), /download_dependencies\.sh/);
      await assert.rejects(pipeline.convertFileAsync('x.pdf'), /download_dependencies\.sh/);
      await assert.rejects(pipeline.streamFileMarkdown('x.pdf').next(), /download_dependencies\.sh/);
    }

    assert.throws(
      () => api.convert({ name: 'x.md', data: Buffer.from(md) }, { pipeline: 'magic' }),
      /unknown pipeline/,
    );
    assert.throws(() => new api.Pipeline({ pipeline: 'vlm' }), /loads no models/);
    assert.throws(
      () => api.convert(
        { name: 'doc.pdf', data: Buffer.from('%PDF-1.4') },
        { pipeline: 'VLM', vlmEndpoint: 'http://127.0.0.1:1/v1', vlmModel: 'm' },
      ),
      /unknown pipeline 'VLM'/,
    );

    let seenRequest = null;
    const server = createServer((request, response) => {
      const body = [];
      request.on('data', (piece) => body.push(piece));
      request.on('end', () => {
        seenRequest = {
          body: JSON.parse(Buffer.concat(body).toString('utf8')),
          authorization: request.headers.authorization,
        };
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: '<heading level="1">OpenHarmony</heading><text>Dynamic ONNX Runtime builds still convert VLM images.</text>',
            },
          }],
        }));
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const endpoint = `http://127.0.0.1:${server.address().port}/v1`;
    try {
      const vlmResult = await api.convertAsync(
        { name: 'scan.png', data: PNG, format: 'image' },
        {
          pipeline: 'vlm',
          vlmEndpoint: endpoint,
          vlmModel: 'mock-docling',
          vlmMaxTokens: 512,
          vlmApiKey: 'local-test-key',
        },
      );
      assert.equal(vlmResult.status, 'success');
      assert.match(vlmResult.content, /# OpenHarmony/);
      assert.match(vlmResult.content, /Dynamic ONNX Runtime builds still convert VLM images/);
      assert.equal(seenRequest.body.model, 'mock-docling');
      assert.equal(seenRequest.authorization, 'Bearer local-test-key');
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        markdown: true,
        json: true,
        html: true,
        csv: true,
        pandoc: true,
        fileAndStream: true,
        backends: true,
        chunking: chunks.length,
        archives: archiveItems.length,
        attachments: attachments.length,
        vlm: true,
      },
      assets: [],
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
