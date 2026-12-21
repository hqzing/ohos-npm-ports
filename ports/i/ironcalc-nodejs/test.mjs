// @test-platforms: openharmony
// @test-platform-reason: Upstream 0.9.1 declares musl optional dependencies at an unpublished version, so the upstream baseline cannot complete npm ci on desktop; functional verification targets the source-built OpenHarmony arm64 binding while desktop installs keep the upstream platform bindings.
import assert from 'node:assert/strict';
import {
  closeSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@ironcalc/nodejs';
const portPackage = '@ohos-npm-ports/ironcalc-nodejs';
const nativeBinary = 'nodejs.openharmony-arm64.node';

const expectedExports = [
  'CellType',
  'Model',
  'UserModel',
  'columnNameFromNumber',
  'columnNumberFromName',
  'getAllTimezones',
  'getSupportedLocales',
  'quoteName',
];

function assertAarch64Elf(binaryPath) {
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = Buffer.alloc(20);
  const fd = openSync(binaryPath, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding is not ELF');
  assert.equal(header[4], 2, 'binding is not 64-bit ELF');
  assert.equal(header[5], 1, 'binding is not little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding is not AArch64 ELF');
  assert.ok(
    readFileSync(binaryPath).includes(Buffer.from('napi_register_module_v1')),
    'binding does not register an N-API module',
  );
}

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageDir = dirname(manifestPath);
  const binaryPath = join(packageDir, nativeBinary);

  if (mode === 'overrides') {
    assert.equal(pkg.main, 'index.js');
    assert.equal(pkg.types, 'index.d.ts');
    assert.ok(Array.isArray(pkg.files), 'published files must be an array');
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.ok(pkg.files.includes('index.js'), 'published files must include the loader');
    assert.equal(pkg.scripts, undefined, 'build-only scripts must be removed');
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 11, 'published optional platform bindings must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.equal(range, version, `optionalDependencies["${name}"] must equal ${version}`);
    }
    for (const name of [
      '@ironcalc/nodejs-linux-arm64-musl',
      '@ironcalc/nodejs-linux-x64-musl',
      '@ironcalc/nodejs-linux-arm-musleabihf',
    ]) {
      assert.equal(Object.hasOwn(optional, name), false, `unpublished optional dependency ${name} must be removed`);
    }
    assertAarch64Elf(binaryPath);
  }

  const addon = requirePackage(upstream);
  const {
    Model,
    UserModel,
    CellType,
    columnNameFromNumber,
    columnNumberFromName,
    quoteName,
    getAllTimezones,
    getSupportedLocales,
  } = addon;
  assert.deepEqual(Object.keys(addon).sort(), expectedExports);
  if (mode === 'overrides' && process.platform === 'openharmony') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file === binaryPath || file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
  }

  // UserModel and raw Model smoke tests.
  const userModel = new UserModel('Workbook1', 'en', 'UTC', 'en');
  userModel.setUserInput(0, 1, 1, '=1+1');
  assert.equal(userModel.getFormattedCellValue(0, 1, 1), '2');
  const optionalArgs = new UserModel('Workbook1');
  optionalArgs.setUserInput(0, 1, 1, '=2*3');
  assert.equal(optionalArgs.getFormattedCellValue(0, 1, 1), '6');

  const raw = new Model('Workbook1');
  raw.updateCellWithNumber(0, 1, 1, 3.5);
  raw.updateCellWithText(0, 1, 2, 'Hello');
  raw.updateCellWithBool(0, 1, 3, true);
  raw.updateCellWithFormula(0, 1, 4, '=A1*2');
  raw.evaluate();
  assert.equal(raw.getCellValue(0, 1, 1), 3.5);
  assert.equal(raw.getCellValue(0, 1, 2), 'Hello');
  assert.equal(raw.getCellValue(0, 1, 3), true);
  assert.equal(raw.getCellValue(0, 1, 4), 7);
  assert.equal(raw.getCellValueByRef('Sheet1!A1'), 3.5);
  assert.equal(raw.getCellFormula(0, 1, 4), '=A1*2');
  assert.equal(raw.getCellValue(0, 2, 1), null);
  assert.equal(raw.isEmptyCell(0, 2, 1), true);

  // Cell types, styles, named styles, defined names, and conditional formatting.
  const typed = new UserModel('Workbook1');
  typed.setUserInput(0, 1, 1, '42');
  typed.setUserInput(0, 1, 2, 'Hello');
  typed.setUserInput(0, 1, 3, 'true');
  assert.equal(typed.getCellType(0, 1, 1), CellType.Number);
  assert.equal(typed.getCellType(0, 1, 2), CellType.Text);
  assert.equal(typed.getCellType(0, 1, 3), CellType.LogicalValue);

  typed.updateRangeStyle(0, 1, 1, 2, 2, 'font.b', 'true');
  assert.equal(typed.getCellStyle(0, 1, 1).font.b, true);
  typed.setAreaWithBorder(0, 1, 1, 2, 2, {
    item: { style: 'thin', color: '#FF0000' },
    type: 'All',
  });
  assert.deepEqual(typed.getCellStyle(0, 1, 1).border.top, {
    style: 'thin',
    color: '#FF0000',
  });

  const namedStyle = typed.getCellStyle(0, 1, 1);
  namedStyle.font.i = true;
  typed.createNamedStyle('italics', namedStyle, null);
  assert.equal(typed.getNamedStyleList().includes('italics'), true);
  assert.equal(typed.getNamedStyle('italics').font.i, true);

  typed.newDefinedName('myname', null, 'Sheet1!$A$1');
  typed.newDefinedName('localname', 0, 'Sheet1!$B$2');
  const names = typed.getDefinedNameList();
  assert.equal(names.length, 2);
  assert.equal(names[0].name, 'myname');
  assert.equal(names[0].formula, 'Sheet1!$A$1');
  assert.equal('scope' in names[0], false);
  assert.equal(names[1].name, 'localname');
  assert.equal(names[1].scope, 0);

  typed.addConditionalFormatting(0, 'A1:B10', {
    type: 'CellIs',
    operator: 'GreaterThan',
    formula: '5',
    formula2: null,
    format: { fill: { color: '#FF0000' } },
    stop_if_true: false,
  });
  const rules = typed.getConditionalFormattingList(0);
  assert.equal(rules.length, 1);
  assert.equal(rules[0].cf_rule.type, 'CellIs');
  assert.deepEqual(typed.getDxfForConditionalFormatting(0, 0).fill, {
    color: '#FF0000',
  });

  // Sheets, theme colors, undo/redo, serialization, and collaboration diffs.
  const sheetsModel = new UserModel('Workbook1');
  sheetsModel.newSheet();
  sheetsModel.renameSheet(1, 'Data');
  sheetsModel.setSheetColor(1, '#00FF00');
  const sheets = sheetsModel.getWorksheetsProperties();
  assert.equal(sheets.length, 2);
  assert.equal(sheets[1].name, 'Data');
  assert.equal(sheets[1].color, '#00FF00');
  sheetsModel.setSheetColor(0, [4, 0.2]);
  assert.deepEqual(sheetsModel.getWorksheetsProperties()[0].color, [4, 0.2]);
  assert.match(sheetsModel.resolveColor([4, 0.2]), /^#[0-9A-F]{6}$/i);
  assert.equal(sheetsModel.resolveColor(null), '');
  assert.throws(() => sheetsModel.setSheetColor(0, '#ZZZ'));

  const undoModel = new UserModel('Workbook1');
  assert.equal(undoModel.canUndo(), false);
  undoModel.setUserInput(0, 1, 1, '42');
  assert.equal(undoModel.canUndo(), true);
  undoModel.undo();
  assert.equal(undoModel.getFormattedCellValue(0, 1, 1), '');
  assert.equal(undoModel.canRedo(), true);
  undoModel.redo();
  assert.equal(undoModel.getFormattedCellValue(0, 1, 1), '42');

  const bytesModel = new UserModel('Workbook1');
  bytesModel.setUserInput(0, 1, 1, '=6*7');
  const clone = UserModel.fromBytes(bytesModel.toBytes());
  assert.equal(clone.getFormattedCellValue(0, 1, 1), '42');

  const collabModel = new UserModel('Workbook1');
  const peer = UserModel.fromBytes(collabModel.toBytes());
  collabModel.setUserInput(0, 1, 1, '=6*7');
  peer.applyExternalDiffs(collabModel.flushSendQueue());
  assert.equal(peer.getFormattedCellValue(0, 1, 1), '42');

  // Cell links, including single-step label styling undo.
  const linked = new UserModel('Workbook1');
  const external = { type: 'External', target: 'https://www.ironcalc.com/', tooltip: null };
  const internal = { type: 'Internal', location: 'Sheet1!A30', tooltip: 'Jump!' };
  assert.equal(linked.getCellLink(0, 2, 2), null);
  linked.setCellLink(0, 2, 2, external);
  assert.deepEqual(linked.getCellLink(0, 2, 2), external);
  linked.setCellLink(0, 5, 1, { type: 'Internal', location: 'Sheet1!A30', tooltip: 'Jump!' });
  assert.deepEqual(linked.getLinks(0), [
    { row: 2, column: 2, dynamic: false, ...external },
    { row: 5, column: 1, dynamic: false, ...internal },
  ]);
  linked.undo();
  linked.undo();
  assert.equal(linked.getCellLink(0, 2, 2), null);
  linked.redo();
  assert.deepEqual(linked.getCellLink(0, 2, 2), external);
  linked.deleteCellLink(0, 2, 2);
  assert.equal(linked.getCellLink(0, 2, 2), null);
  assert.throws(() => linked.setCellLink(0, 0, 1, external));

  const labelled = new UserModel('Workbook1');
  labelled.setCellLink(0, 2, 2, { type: 'External', target: 'https://www.ironcalc.com/' }, 'IronCalc');
  assert.equal(labelled.getFormattedCellValue(0, 2, 2), 'IronCalc');
  assert.equal(labelled.getCellStyle(0, 2, 2).font.u, true);
  labelled.undo();
  assert.equal(labelled.getCellLink(0, 2, 2), null);
  assert.equal(labelled.getFormattedCellValue(0, 2, 2), '');
  assert.ok(!labelled.getCellStyle(0, 2, 2).font.u);
  assert.equal(labelled.canUndo(), false);
  labelled.redo();
  assert.equal(labelled.getFormattedCellValue(0, 2, 2), 'IronCalc');
  assert.equal(labelled.getCellStyle(0, 2, 2).font.u, true);
  assert.deepEqual(labelled.getCellLink(0, 2, 2), {
    type: 'External',
    target: 'https://www.ironcalc.com/',
    tooltip: null,
  });

  // Utility functions and XLSX file roundtrip.
  assert.equal(columnNameFromNumber(28), 'AB');
  assert.equal(columnNumberFromName('AB'), 28);
  assert.equal(quoteName('My Sheet'), "'My Sheet'");
  assert.equal(getAllTimezones().includes('Europe/Berlin'), true);
  assert.equal(getSupportedLocales().includes('en'), true);

  const directory = mkdtempSync(join(tmpdir(), 'ironcalc-port-'));
  try {
    const workbook = join(directory, 'roundtrip.xlsx');
    const exported = new UserModel('Workbook1', 'en', 'UTC', 'en');
    exported.setUserInput(0, 1, 1, '=6*7');
    exported.setUserInput(0, 1, 2, 'hello');
    exported.saveToXlsx(workbook);
    assert.ok(lstatSync(workbook).size > 0, 'saved XLSX must not be empty');
    const loaded = UserModel.fromXlsx(workbook, 'en', 'UTC', 'en');
    assert.equal(loaded.getFormattedCellValue(0, 1, 1), '42');
    assert.equal(loaded.getFormattedCellValue(0, 1, 2), 'hello');
    const rawLoaded = Model.fromXlsx(workbook, 'en', 'UTC', 'en');
    assert.equal(rawLoaded.getCellValue(0, 1, 1), 42);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      binding: nativeBinary,
      exports: expectedExports.length,
      formulas: true,
      styles: true,
      definedNames: true,
      conditionalFormatting: true,
      sheets: true,
      undoRedo: true,
      serialization: true,
      collaboration: true,
      cellLinks: true,
      xlsx: true,
      utils: true,
    },
    assets: [],
  };
}
