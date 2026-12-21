import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const upstream = '@fastgpt-sdk/anydoc';
const portPackage = '@ohos-npm-ports/fastgpt-sdk-anydoc';

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function makeZip(entries) {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    const checksum = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0x0021, 12);
    local.writeUInt32LE(checksum, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBytes, data);

    const directory = Buffer.alloc(46);
    directory.writeUInt32LE(0x02014b50, 0);
    directory.writeUInt16LE(20, 4);
    directory.writeUInt16LE(20, 6);
    directory.writeUInt16LE(0x0800, 8);
    directory.writeUInt16LE(0, 10);
    directory.writeUInt16LE(0, 12);
    directory.writeUInt16LE(0x0021, 14);
    directory.writeUInt32LE(checksum, 16);
    directory.writeUInt32LE(data.length, 20);
    directory.writeUInt32LE(data.length, 24);
    directory.writeUInt16LE(nameBytes.length, 28);
    directory.writeUInt16LE(0, 30);
    directory.writeUInt16LE(0, 32);
    directory.writeUInt16LE(0, 34);
    directory.writeUInt16LE(0, 36);
    directory.writeUInt32LE(0, 38);
    directory.writeUInt32LE(offset, 42);
    central.push(directory, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const directoryData = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directoryData.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...chunks, directoryData, end]);
}

const DOT_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function makeDocx() {
  return makeZip([
    ['[Content_Types].xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Default Extension="png" ContentType="image/png"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`],
    ['_rels/.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`],
    ['word/_rels/document.xml.rels', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/dot.png"/>
</Relationships>`],
    ['word/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr/></w:rPrDefault></w:docDefaults><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style></w:styles>`],
    ['word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>
<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>OpenHarmony AnyDoc</w:t></w:r></w:p>
<w:p><w:r><w:t xml:space="preserve">Hello </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>OpenHarmony</w:t></w:r><w:r><w:t xml:space="preserve"> from docx.</w:t></w:r></w:p>
<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Format</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Status</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>docx</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>ready</w:t></w:r></w:p></w:tc></w:tr></w:tbl>
<w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:extent cx="100000" cy="100000"/><wp:docPr id="1" name="Dot" descr="tiny dot"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:blipFill><a:blip r:embed="rId2"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>
</w:body></w:document>`],
    ['word/media/dot.png', DOT_PNG],
  ]);
}

function makePdf(lines) {
  const content = lines
    .map((line, index) => `BT /F1 12 Tf 72 ${720 - index * 24} Td (${line.replace(/[\\()]/g, '\\$&')}) Tj ET`)
    .join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}\nendstream`,
  ];
  let output = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(output, 'latin1'));
    output += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = Buffer.byteLength(output, 'latin1');
  output += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let index = 1; index <= objects.length; index += 1) {
    output += `${String(offsets[index]).padStart(10, '0')} 00000 n \n`;
  }
  output += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(output, 'latin1');
}

export default async function test({ requirePackage, importPackage, run, projectDir, mode, version, revision }) {
  const packageRoot = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  if (mode === 'overrides') {
    assert.ok(pkg.files.includes('anydoc.openharmony-arm64.node'));
    assert.ok(existsSync(join(packageRoot, 'anydoc.openharmony-arm64.node')));
  }

  const anydoc = requirePackage(upstream);
  const esm = await importPackage(upstream);
  const esmAnyDoc = esm.default ?? esm;
  for (const name of ['toMarkdown', 'toMarkdownBytes', 'toDocument', 'formatFromBytes', 'formatFromExtension', 'formatFromPath']) {
    assert.equal(typeof anydoc[name], 'function', name);
    assert.equal(typeof esmAnyDoc[name], 'function', `esm ${name}`);
  }
  assert.equal(anydoc.Format.docx, 'docx');
  assert.equal(anydoc.formatFromExtension('.docx'), 'docx');
  assert.equal(anydoc.formatFromPath('/tmp/report.csv'), 'csv');
  assert.equal(anydoc.formatFromBytes(Buffer.from('not a document')), null);

  const work = mkdtempSync(join(tmpdir(), 'anydoc-ohos-test-'));
  try {
    const docx = makeDocx();
    assert.equal(anydoc.formatFromBytes(docx), 'docx');

    const markdown = await anydoc.toMarkdownBytes(docx, 'docx');
    assert.match(markdown, /^# OpenHarmony AnyDoc/m);
    assert.match(markdown, /\*\*OpenHarmony\*\* from docx\./);
    assert.match(markdown, /\| Format \| Status \|/);
    assert.match(markdown, /\| docx \| ready \|/);

    const document = await anydoc.toDocument(docx, 'docx');
    assert.equal(document.blocks[0].kind, 'heading');
    assert.equal(document.blocks[0].level, 1);
    assert.equal(document.blocks[1].kind, 'paragraph');
    assert.equal(document.blocks[2].kind, 'table');
    const image = document.assets.find((asset) => asset.mediaType === 'image/png');
    assert.ok(image);
    assert.ok(Buffer.isBuffer(image.data));
    assert.equal(image.data.length, DOT_PNG.length);

    const reference = await anydoc.toMarkdownBytes(docx, 'docx', { embeddedImageMode: 'reference' });
    assert.equal(reference.assets.length, 1);
    assert.match(reference.markdown, /!\[tiny dot\]\(asset:0\)/);

    const csv = Buffer.from('Kind,Value\nPercent,15.5%\nCurrency,1234.5\n', 'utf8');
    assert.equal(anydoc.formatFromBytes(csv), null);
    const table = await anydoc.toMarkdownBytes(csv, 'csv');
    assert.match(table, /\| Kind \| Value \|/);
    assert.match(table, /\| Percent \| 15\.5% \|/);

    const pdf = makePdf(['AnyDoc OpenHarmony', 'Second line']);
    assert.equal(anydoc.formatFromBytes(pdf), 'pdf');
    const pdfMarkdown = await anydoc.toMarkdownBytes(pdf, 'pdf');
    assert.match(pdfMarkdown, /AnyDoc OpenHarmony/);
    assert.match(pdfMarkdown, /Second line/);

    const docxPath = join(work, 'input.docx');
    const outputPath = join(work, 'output.md');
    writeFileSync(docxPath, docx);
    assert.match(await anydoc.toMarkdown(docxPath), /^# OpenHarmony AnyDoc/m);
    await assert.rejects(anydoc.toMarkdown(join(work, 'missing.docx')), (error) => error.code === 'io');
    await assert.rejects(
      anydoc.toMarkdownBytes(Buffer.from('not a document'), 'docx'),
      (error) => error.code === 'malformed',
    );

    const cliPath = join(packageRoot, 'cli.js');
    const cli = run(process.execPath, [cliPath, docxPath, '-o', outputPath], { capture: true });
    assert.equal(cli.code, 0);
    assert.equal(cli.stderr, '');
    assert.match(readFileSync(outputPath, 'utf8'), /^# OpenHarmony AnyDoc/m);
    const versionRun = run(process.execPath, [cliPath, '--version'], { capture: true });
    assert.equal(versionRun.stdout.trim(), pkg.version);
    const csvRun = run(process.execPath, [cliPath, '-', '--format', 'csv'], {
      input: csv.toString('utf8'),
      capture: true,
    });
    assert.equal(csvRun.code, 0);
    assert.match(csvRun.stdout, /\| Percent \| 15\.5% \|/);

    return {
      result: {
        formats: ['docx', 'csv', 'pdf'],
        heading: document.blocks[0].kind,
        table: document.blocks[2].kind,
        assets: reference.assets.length,
        cli: true,
      },
      assets: [],
    };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
