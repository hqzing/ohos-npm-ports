// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream publishes native bindings only for Linux and macOS and explicitly rejects Windows.
import assert from 'node:assert/strict';
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const upstream = '@maleus/xlsx';
const portPackage = '@ohos-npm-ports/maleus-xlsx';
const nativeBinary = 'xlsx.openharmony-arm64.node';
const PERMISSIVE = { maxDecompressedBytes: 1 << 30, maxRows: 1 << 20 };
const PERMISSIVE_CELLS = { maxDecompressedBytes: 1 << 30, maxCells: 1 << 20 };

async function collect(stream) {
  const items = [];
  for await (const item of stream) {
    items.push(item);
  }
  return items;
}

export default async function test({ projectDir, mode, version, revision, requirePackage, importPackage }) {
  const packageDir = join(projectDir, 'node_modules', ...upstream.split('/'));
  const pkg = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    const binaryPath = join(packageDir, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assert.ok(
      readFileSync(binaryPath).subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])),
      'OpenHarmony binding is not an ELF file',
    );
  }

  const api = requirePackage(upstream);
  const esm = await importPackage(upstream);
  for (const name of [
    'peekSheets',
    'inspectWorkbook',
    'inspectSheet',
    'readRows',
    'readCells',
    'writeWorkbook',
    'parseRef',
    'toA1',
    'XlsxError',
    'XlsxRows',
    'XlsxCells',
    'XlsxWriteStream',
  ]) {
    assert.ok(name in api, `missing public export ${name}`);
  }
  assert.equal(typeof esm.readRows, 'function');

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.includes(join(packageDir, nativeBinary)),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );
  }

  // Pure A1 helpers.
  assert.equal(api.toA1({ row: 2, col: 1 }), 'B3');
  assert.deepEqual(api.parseRef('B3:C10'), {
    start: { row: 2, col: 1 },
    end: { row: 9, col: 2 },
  });
  assert.deepEqual(api.parseRef('$A$1:B$2'), api.parseRef('A1:B2'));
  const fullRange = api.parseRef('C2:XFD1048576');
  assert.equal(`${api.toA1(fullRange.start)}:${api.toA1(fullRange.end)}`, 'C2:XFD1048576');
  for (const bad of ['A:A', 'Sheet1!A1', 'A0', 'A1:B2:C3', '']) {
    assert.throws(
      () => api.parseRef(bad),
      (error) => error instanceof api.XlsxError && error.code === 'INVALID_VALUE',
      JSON.stringify(bad),
    );
  }
  assert.throws(
    () => api.toA1({ row: -1, col: 0 }),
    (error) => error instanceof api.XlsxError && error.code === 'INVALID_VALUE',
  );

  const scratch = mkdtempSync(join(projectDir, '.xlsx-port-test-'));
  try {
    const spillDir = join(scratch, 'spill');
    mkdirSync(spillDir);
    const workbook = join(scratch, 'round-trip.xlsx');
    const date = new Date('2024-03-25T00:00:00.000Z');
    await pipeline(
      Readable.from(
        [
          ['Ada', 42.5, true, date, '=1+1'],
          ['Grace', null, false, new Date('2024-03-25T12:00:00.000Z'), null],
          { sheet: 'Summary', values: ['Total', 2] },
        ],
        { objectMode: true },
      ),
      api.writeWorkbook({
        sheet: 'Data',
        columns: [
          { header: 'Name' },
          { header: 'Score' },
          { header: 'Active' },
          { header: 'Signed', type: 'date' },
          { header: 'Note' },
        ],
        sheets: { Summary: { columns: [{ header: 'Label' }, { header: 'Count' }] } },
        tempDir: spillDir,
      }),
      createWriteStream(workbook),
    );
    assert.ok(existsSync(workbook));

    const sheets = await api.peekSheets(workbook, { maxDecompressedBytes: 1 << 30 });
    assert.deepEqual(
      sheets.map(({ name, state }) => ({ name, state })),
      [
        { name: 'Data', state: 'visible' },
        { name: 'Summary', state: 'visible' },
      ],
    );

    const stream = api.readRows(workbook, PERMISSIVE);
    assert.deepEqual(
      (await stream.sheets()).map(({ name }) => name),
      ['Data', 'Summary'],
    );
    const rows = await collect(stream);
    assert.deepEqual(rows, [
      { row: 0, values: ['Name', 'Score', 'Active', 'Signed', 'Note'] },
      { row: 1, values: ['Ada', 42.5, true, '2024-03-25T00:00:00.000Z', '=1+1'] },
      { row: 2, values: ['Grace', null, false, '2024-03-25T12:00:00.000Z', null] },
    ]);

    const summary = await collect(api.readRows(workbook, { ...PERMISSIVE, sheet: 'Summary' }));
    assert.deepEqual(summary, [
      { row: 0, values: ['Label', 'Count'] },
      { row: 1, values: ['Total', 2] },
    ]);

    const cells = await collect(api.readCells(workbook, { ...PERMISSIVE_CELLS, sheet: 'Data' }));
    const byRef = new Map(cells.map((cell) => [api.toA1(cell), cell]));
    assert.equal(byRef.get('B2').type, 'number');
    assert.equal(byRef.get('B2').value, 42.5);
    assert.equal(byRef.get('C2').type, 'boolean');
    assert.equal(byRef.get('D2').type, 'date');
    assert.equal(byRef.get('D2').value, '2024-03-25T00:00:00.000Z');
    assert.equal(byRef.get('E2').type, 'string');
    assert.equal(byRef.get('E2').value, '=1+1');

    const inspection = await api.inspectWorkbook(workbook, { maxDecompressedBytes: 1 << 30 });
    assert.deepEqual(
      inspection.sheets.map(({ name, state }) => ({ name, state })),
      [
        { name: 'Data', state: 'visible' },
        { name: 'Summary', state: 'visible' },
      ],
    );
    assert.equal(inspection.date1904, false);
    assert.deepEqual(inspection.parts, {
      vbaProject: false,
      pivotTables: false,
      externalLinks: false,
      drawings: false,
    });
    assert.ok(inspection.styles.length >= 1);
    assert.ok(inspection.styles[0].numFmtRef >= 0);
    assert.deepEqual(inspection.definedNames, []);

    const sheetInfo = await api.inspectSheet(workbook, {
      sheet: 'Data',
      maxDecompressedBytes: 1 << 30,
    });
    assert.deepEqual(sheetInfo.mergeCells, []);
    assert.deepEqual(sheetInfo.tables, []);
    assert.deepEqual(sheetInfo.hiddenRows, []);
    assert.equal(sheetInfo.pictureCount, 0);

    // Mandatory budgets and native error codes.
    assert.throws(
      () => api.readRows(workbook, {}),
      (error) => error instanceof api.XlsxError && error.code === 'INVALID_OPTION',
    );
    assert.throws(
      () => api.writeWorkbook({ sheet: 'a/b' }),
      (error) => error instanceof api.XlsxError && error.code === 'INVALID_SHEET_NAME',
    );

    await assert.rejects(
      collect(api.readRows(workbook, { maxDecompressedBytes: 1 << 30, maxRows: 1 })),
      { name: 'XlsxError', code: 'ROW_BUDGET_EXCEEDED' },
    );
    await assert.rejects(
      collect(api.readCells(workbook, { maxDecompressedBytes: 1 << 30, maxCells: 1 })),
      { name: 'XlsxError', code: 'CELL_BUDGET_EXCEEDED' },
    );
    await assert.rejects(
      collect(api.readRows(workbook, { maxDecompressedBytes: 12 * 1024, maxRows: 100 })),
      { name: 'XlsxError', code: 'DECOMPRESSED_BUDGET_EXCEEDED' },
    );

    const badFile = join(scratch, 'not-an-archive.xlsx');
    writeFileSync(badFile, 'not a zip archive');
    await assert.rejects(
      collect(api.readRows(badFile, PERMISSIVE)),
      { name: 'XlsxError', code: 'NOT_AN_ARCHIVE' },
    );

    // An undeclared Date is refused instead of silently writing a serial.
    const undeclaredDate = join(scratch, 'undeclared-date.xlsx');
    await assert.rejects(
      pipeline(
        Readable.from([[date]], { objectMode: true }),
        api.writeWorkbook({ tempDir: spillDir }),
        createWriteStream(undeclaredDate),
      ),
      (error) => error instanceof api.XlsxError && error.code === 'INVALID_VALUE',
    );

    return {
      result: {
        exports: true,
        esm: true,
        sheets: sheets.map((sheet) => sheet.name),
        rows,
        summaryRows: summary,
        cellTypes: {
          b2: byRef.get('B2').type,
          c2: byRef.get('C2').type,
          d2: byRef.get('D2').type,
          e2: byRef.get('E2').type,
        },
        dateValue: byRef.get('D2').value,
        inspect: {
          date1904: inspection.date1904,
          parts: inspection.parts,
          styleCount: inspection.styles.length,
          definedNames: inspection.definedNames.length,
        },
        sheetInspect: {
          merges: sheetInfo.mergeCells.length,
          tables: sheetInfo.tables.length,
          pictures: sheetInfo.pictureCount,
        },
        refs: {
          b3c10: api.parseRef('B3:C10'),
          roundTrip: `${api.toA1(fullRange.start)}:${api.toA1(fullRange.end)}`,
        },
        errorCodes: [
          'INVALID_OPTION',
          'INVALID_SHEET_NAME',
          'ROW_BUDGET_EXCEEDED',
          'CELL_BUDGET_EXCEEDED',
          'DECOMPRESSED_BUDGET_EXCEEDED',
          'NOT_AN_ARCHIVE',
          'INVALID_VALUE',
        ],
        native: true,
      },
      assets: [],
    };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}
