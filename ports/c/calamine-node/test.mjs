import assert from 'node:assert/strict';
import { createReadStream } from 'node:fs';
import { lstatSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

const upstream = 'calamine-node';
const portPackage = '@ohos-npm-ports/calamine-node';
const nativeBinary = 'calamine-node.openharmony-arm64.node';
const nativeRelative = `native/${nativeBinary}`;

function crc32(data) {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc ^= data[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function zipStore(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBytes = Buffer.from(name);
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt16LE(0, 14);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, nameBytes, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }
  const centralDirectory = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralDirectory, end]);
}

function makeWorkbook() {
  const xml = (body) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${body}`;
  const worksheet = (body) => xml(
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
    + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
    + `${body}</worksheet>`,
  );
  return zipStore([
    ['[Content_Types].xml', xml(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet4.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet5.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
      + '</Types>',
    )],
    ['_rels/.rels', xml(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>'
      + '</Relationships>',
    )],
    ['xl/workbook.xml', xml(
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
      + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + '<sheets>'
      + '<sheet name="Data" sheetId="1" r:id="rId1"/>'
      + '<sheet name="Offset" sheetId="2" r:id="rId2"/>'
      + '<sheet name="Errors" sheetId="3" r:id="rId3"/>'
      + '<sheet name="Empty" sheetId="4" r:id="rId4"/>'
      + '<sheet name="Merged" sheetId="5" r:id="rId5"/>'
      + '</sheets>'
      + '<definedNames><definedName name="DataRange">Data!$A$1:$B$2</definedName></definedNames>'
      + '</workbook>',
    )],
    ['xl/_rels/workbook.xml.rels', xml(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>'
      + '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>'
      + '<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet4.xml"/>'
      + '<Relationship Id="rId5" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet5.xml"/>'
      + '<Relationship Id="rId6" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>'
      + '</Relationships>',
    )],
    ['xl/styles.xml', xml(
      '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>'
      + '<fills count="2"><fill><patternFill patternType="none"/></fill>'
      + '<fill><patternFill patternType="gray125"/></fill></fills>'
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'
      + '<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>'
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>'
      + '</styleSheet>',
    )],
    ['xl/worksheets/sheet1.xml', worksheet(
      '<dimension ref="A1:D3"/><sheetData>'
      + '<row r="1"><c r="A1" t="str"><v>中文</v></c><c r="B1"><v>42</v></c>'
      + '<c r="C1" t="b"><v>1</v></c><c r="D1" t="str"><v></v></c></row>'
      + '<row r="2"><c r="B2"><v>-3.25</v></c><c r="C2" t="str"><v>0007</v></c>'
      + '<c r="D2" t="b"><v>0</v></c></row>'
      + '<row r="3"><c r="A3" s="1"><v>44197.5</v></c><c r="B3"><f>2+3</f><v>5</v></c>'
      + '<c r="D3" t="str"><v>end</v></c></row>'
      + '</sheetData>',
    )],
    ['xl/worksheets/sheet2.xml', worksheet(
      '<dimension ref="C3:D4"/><sheetData>'
      + '<row r="3"><c r="C3" t="str"><v>offset</v></c></row>'
      + '<row r="4"><c r="D4"><v>8</v></c></row>'
      + '</sheetData>',
    )],
    ['xl/worksheets/sheet3.xml', worksheet(
      '<dimension ref="A1"/><sheetData>'
      + '<row r="1"><c r="A1" t="e"><v>#DIV/0!</v></c></row>'
      + '</sheetData>',
    )],
    ['xl/worksheets/sheet4.xml', worksheet('<dimension ref="A1"/><sheetData/>')],
    ['xl/worksheets/sheet5.xml', worksheet(
      '<dimension ref="A1:C3"/><sheetData>'
      + '<row r="1"><c r="A1" t="str"><v>anchor</v></c><c r="C1" t="str"><v>after</v></c></row>'
      + '<row r="2"><c r="C2"><v>9</v></c></row>'
      + '<row r="3"><c r="B3" t="str"><v>bottom</v></c></row>'
      + '</sheetData><mergeCells count="1"><mergeCell ref="A1:B2"/></mergeCells>',
    )],
  ]);
}

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const packageRoot = dirname(dirname(resolvePackage(upstream)));
  const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeRelative), 'published manifest must include the OpenHarmony binding');
    assert.equal('packageManager' in pkg, false, 'published manifest must not pin an unsupported package manager');
    assert.equal(Object.keys(pkg.scripts ?? {}).length, 0, 'published manifest must not retain build-only scripts');
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 8, 'desktop optional platform bindings must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.equal(range, version, `optionalDependencies["${name}"] must equal ${version}`);
    }
    const binaryPath = join(packageRoot, nativeRelative);
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header[5], 1, 'OpenHarmony binding must be little-endian');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
    const loader = readFileSync(join(packageRoot, 'native', 'binding.cjs'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"));
    assert.ok(loader.includes(`require('./${nativeBinary}')`));
  }

  const calamine = await importPackage(upstream);
  const required = requirePackage(upstream);
  for (const name of ['read', 'createReader', 'openFile', 'openBuffer', 'openStream', 'SpreadsheetError']) {
    assert.equal(typeof calamine[name], 'function', `missing export ${name}`);
  }
  assert.equal(typeof required.read, 'function');
  const { read, openFile, createReader, SpreadsheetError } = calamine;

  if (mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(loaded.length > 0, 'no native binding was loaded');
    if (process.platform === 'openharmony') {
      assert.ok(
        loaded.includes(join(packageRoot, nativeRelative)),
        `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
      );
    }
  }

  const tempRoot = await mkdtemp(join(tmpdir(), 'calamine-node-port-'));
  const fixturePath = join(tempRoot, 'sample.xlsx');
  const fixtureBytes = makeWorkbook();
  await writeFile(fixturePath, fixtureBytes);

  try {
    const all = await read(fixturePath);
    assert.equal(all.format, 'xlsx');
    assert.deepEqual(
      all.sheets.map(({ name, index, kind, visibility }) => ({ name, index, kind, visibility })),
      [
        { name: 'Data', index: 0, kind: 'worksheet', visibility: 'visible' },
        { name: 'Offset', index: 1, kind: 'worksheet', visibility: 'visible' },
        { name: 'Errors', index: 2, kind: 'worksheet', visibility: 'visible' },
        { name: 'Empty', index: 3, kind: 'worksheet', visibility: 'visible' },
        { name: 'Merged', index: 4, kind: 'worksheet', visibility: 'visible' },
      ],
    );
    assert.deepEqual(all.definedNames, [{ name: 'DataRange', formula: 'Data!$A$1:$B$2' }]);
    assert.deepEqual(all.sheets[0].origin, { row: 0, column: 0 });
    assert.equal(all.sheets[0].rowCount, 3);
    assert.equal(all.sheets[0].columnCount, 4);
    assert.deepEqual(all.sheets[0].mergedCells, []);
    assert.deepEqual(all.sheets[0].rows[0], ['中文', 42, true, '']);
    assert.deepEqual(all.sheets[0].rows[1], [null, -3.25, '0007', false]);
    assert.deepEqual(all.sheets[0].rows[2][0], {
      kind: 'datetime',
      value: 44197.5,
      calendar: [2021, 1, 1, 12, 0, 0, 0],
    });
    assert.equal(all.sheets[0].rows[2][1], 5);
    assert.equal(all.sheets[0].rows[2][2], null);
    assert.equal(all.sheets[0].rows[2][3], 'end');
    assert.deepEqual(all.sheets[1].origin, { row: 2, column: 2 });
    assert.deepEqual(all.sheets[1].rows, [['offset', null], [null, 8]]);
    assert.deepEqual(all.sheets[2].rows, [[{ kind: 'error', value: '#DIV/0!' }]]);
    assert.equal(all.sheets[3].origin, null);
    assert.deepEqual(all.sheets[3].rows, []);
    assert.deepEqual(all.sheets[4].mergedCells, [
      { start: { row: 0, column: 0 }, end: { row: 1, column: 1 } },
    ]);
    assert.deepEqual(all.sheets[4].rows, [
      ['anchor', null, 'after'],
      [null, null, 9],
      [null, 'bottom', null],
    ]);

    assert.deepEqual(await read(pathToFileURL(fixturePath)), all);
    assert.deepEqual(await read(fixtureBytes), all);
    const padded = Buffer.concat([Buffer.from('prefix'), fixtureBytes, Buffer.from('suffix')]);
    const view = new Uint8Array(padded.buffer, padded.byteOffset + 6, fixtureBytes.length);
    assert.deepEqual(await read(view), all);
    assert.deepEqual(await read(createReadStream(fixturePath)), all);
    const webStream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(fixtureBytes.subarray(0, 33)));
        controller.enqueue(new Uint8Array(fixtureBytes.subarray(33)));
        controller.close();
      },
    });
    assert.deepEqual(await read(webStream), all);
    const iterable = (async function* generate() {
      yield fixtureBytes.subarray(0, 17);
      yield fixtureBytes.subarray(17);
    })();
    assert.deepEqual(await read(iterable), all);

    const selected = await read(fixturePath, { sheets: ['Errors', 0, 2, 'Data'] });
    assert.deepEqual(selected.sheets.map((sheet) => sheet.name), ['Errors', 'Data']);
    assert.deepEqual(selected.sheets.map((sheet) => sheet.index), [2, 0]);
    const metadata = await read(fixturePath, { sheets: [] });
    assert.deepEqual(metadata.sheets, []);
    assert.deepEqual(metadata.definedNames, all.definedNames);
    await assert.rejects(
      read(fixturePath, { sheets: 'missing' }),
      (error) => error instanceof SpreadsheetError && error.code === 'ERR_SHEET',
    );

    const formulas = await read(fixturePath, { sheets: 'Data', content: 'formulas' });
    assert.deepEqual(formulas.sheets[0].origin, { row: 2, column: 1 });
    assert.deepEqual(formulas.sheets[0].rows, [['2+3']]);
    const vba = await read(fixturePath, { sheets: [], includeVba: true });
    assert.equal(vba.vbaProject, null);
    const plain = await read(fixturePath, { includeMergedCells: false });
    for (const sheet of plain.sheets) {
      assert.equal('mergedCells' in sheet, false);
    }
    assert.deepEqual(plain.sheets.map((sheet) => sheet.rows), all.sheets.map((sheet) => sheet.rows));

    await assert.rejects(
      read(fixturePath, { sheets: 'Data', maxCells: 11 }),
      (error) => error instanceof SpreadsheetError && error.code === 'ERR_CELL_LIMIT',
    );
    assert.equal((await read(fixturePath, { sheets: 'Data', maxCells: 12 })).sheets[0].rowCount, 3);
    const limitedReader = createReader({ maxInputBytes: 16 });
    await assert.rejects(
      limitedReader.read(fixturePath),
      (error) => error instanceof SpreadsheetError && error.code === 'ERR_INPUT_LIMIT',
    );
    const abortReason = new Error('cancelled by port test');
    const preAborted = new AbortController();
    preAborted.abort(abortReason);
    await assert.rejects(
      read(fixturePath, { signal: preAborted.signal }),
      (error) => error === abortReason,
    );

    const workbook = await openFile(fixturePath);
    let batchOffsets;
    try {
      assert.equal(workbook.closed, false);
      assert.deepEqual(
        workbook.sheets.map((sheet) => sheet.name),
        all.sheets.map((sheet) => sheet.name),
      );
      const mergedSheet = await workbook.readSheet('Merged');
      assert.deepEqual(mergedSheet, all.sheets[4]);
      batchOffsets = [];
      const batchedRows = [];
      for await (const batch of workbook.readBatches('Merged', { batchSize: 1 })) {
        batchOffsets.push(batch.offset);
        batchedRows.push(...batch.rows);
        assert.deepEqual(batch.mergedCells, mergedSheet.mergedCells);
      }
      assert.deepEqual(batchOffsets, [0, 1, 2]);
      assert.deepEqual(batchedRows, mergedSheet.rows);

      const busyIterator = workbook.readBatches('Merged', { batchSize: 1 });
      await busyIterator.next();
      await assert.rejects(
        workbook.readSheet('Data'),
        (error) => error instanceof SpreadsheetError && error.code === 'ERR_BUSY',
      );
      await busyIterator.return(undefined);

      const controller = new AbortController();
      const abortIterator = workbook.readBatches('Merged', {
        batchSize: 1,
        signal: controller.signal,
      });
      await abortIterator.next();
      controller.abort(abortReason);
      await assert.rejects(abortIterator.next(), (error) => error === abortReason);
      await abortIterator.return(undefined);

      const closing = workbook.close();
      assert.equal(workbook.close(), closing);
      await closing;
      assert.equal(workbook.closed, true);
    } finally {
      await workbook.close();
    }
    await assert.rejects(
      workbook.readSheet(),
      (error) => error instanceof SpreadsheetError && error.code === 'ERR_CLOSED',
    );

    const streamDirectory = join(tempRoot, 'spool');
    mkdirSync(streamDirectory);
    const streamReader = createReader({ tempDirectory: streamDirectory, concurrency: 2 });
    const [dataRead, offsetRead] = await Promise.all([
      streamReader.read(fixturePath, { sheets: 'Data' }),
      streamReader.read(fixturePath, { sheets: 'Offset' }),
    ]);
    assert.deepEqual(dataRead.sheets[0], all.sheets[0]);
    assert.deepEqual(offsetRead.sheets[0], all.sheets[1]);

    const fromBuffer = await streamReader.openBuffer(fixtureBytes);
    try {
      assert.deepEqual(await fromBuffer.readSheet('Offset'), all.sheets[1]);
    } finally {
      await fromBuffer.close();
    }
    const spooled = await streamReader.openStream(
      Readable.from([fixtureBytes.subarray(0, 64), fixtureBytes.subarray(64)]),
    );
    try {
      assert.deepEqual(await spooled.readSheet('Data'), all.sheets[0]);
      assert.equal(readdirSync(streamDirectory).length, 1);
    } finally {
      await spooled.close();
    }
    assert.deepEqual(readdirSync(streamDirectory), []);

    const failure = new Error('stream failed');
    const failingStream = (async function* fail() {
      yield new Uint8Array(4);
      throw failure;
    })();
    await assert.rejects(streamReader.openStream(failingStream), (error) => error === failure);
    assert.deepEqual(readdirSync(streamDirectory), []);
    const limitedStreamReader = createReader({ tempDirectory: streamDirectory, maxInputBytes: 8 });
    await assert.rejects(
      limitedStreamReader.openStream(Readable.from([new Uint8Array(9)])),
      (error) => error instanceof SpreadsheetError && error.code === 'ERR_INPUT_LIMIT',
    );
    assert.deepEqual(readdirSync(streamDirectory), []);

    return {
      result: {
        format: all.format,
        sheets: all.sheets,
        definedNames: all.definedNames,
        selected: selected.sheets.map((sheet) => sheet.name),
        metadataOnly: metadata.sheets.length === 0,
        formulas: formulas.sheets[0],
        options: { mergedOmitted: true, vbaNull: true },
        inputs: {
          path: true,
          url: true,
          buffer: true,
          view: true,
          nodeStream: true,
          webStream: true,
          iterable: true,
        },
        limits: { maxCells: true, maxInputBytes: true, aborted: true },
        lifecycle: {
          batchOffsets,
          closed: true,
          busy: true,
          idempotent: true,
          streamCleanup: true,
        },
        concurrency: true,
        requireExport: true,
      },
      assets: [],
    };
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
}
