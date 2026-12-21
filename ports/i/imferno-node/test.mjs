import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const upstream = '@imferno/node';
const portPackage = '@ohos-npm-ports/imferno-node';
const nativeName = 'imferno-node.openharmony-arm64.node';
const fixtureNames = [
  'ASSETMAP.xml',
  'CPL_67be5fc8-87f1-4172-8d52-819ca14c7a20.xml',
  'PKL_52f61ec0-1517-49b7-a8e2-941c0200c69a.xml',
];
const exportedFunctions = [
  'getVersion',
  'buildReport',
  'buildReportFromPath',
  'buildReportFromUri',
  'formatReport',
  'parsePackage',
  'parsePackageFromPath',
  'validate',
  'validatePath',
  'validateUri',
  'listRules',
];

export default async function test({ requirePackage, resolvePackage, mode, version, revision, projectDir }) {
  const packageDir = dirname(resolvePackage(upstream));
  const pkgPath = join(packageDir, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.module, 'index.mjs');
  assert.equal(pkg.types, 'index.d.ts');

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeName), 'package files must include the OpenHarmony binding');
    const nativePath = join(packageDir, nativeName);
    assert.ok(existsSync(nativePath), 'OpenHarmony binding is missing from the port package');
    const header = Buffer.alloc(20);
    const descriptor = openSync(nativePath, 'r');
    try {
      readSync(descriptor, header, 0, header.length, 0);
    } finally {
      closeSync(descriptor);
    }
    assert.equal(header[0], 0x7f);
    assert.equal(header[1], 0x45);
    assert.equal(header[2], 0x4c);
    assert.equal(header[3], 0x46);
    assert.equal(header[4], 2);
    assert.equal(header[5], 1);
    assert.equal(header.readUInt16LE(16), 3);
    assert.equal(header.readUInt16LE(18), 183);
  }

  const fixtureDir = fileURLToPath(new URL('./fixtures/HT/IMP/', import.meta.url));
  const files = Object.fromEntries(fixtureNames.map((name) => [name, readFileSync(join(fixtureDir, name), 'utf8')]));

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const cjs = requirePackage(upstream);
  if (process.platform === 'openharmony') {
    const nativePath = join(packageDir, nativeName);
    const loadedNative = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => realpathSync(file));
    assert.ok(loadedNative.includes(realpathSync(nativePath)), 'OpenHarmony loader did not load the packaged binding');
  }

  for (const name of exportedFunctions) {
    assert.equal(typeof cjs[name], 'function', `missing CJS export ${name}`);
  }
  assert.equal(typeof cjs.codes, 'object');
  const { codes } = requirePackage(`${upstream}/codes`);
  assert.equal(codes.ST2067_2_2020.FileNotFound, 'ST2067-2:2020:8.3/FileNotFound');
  assert.equal(codes.Imferno.UnreferencedAsset, 'IMFERNO:Package/UnreferencedAsset');
  assert.deepEqual(cjs.codes, codes);

  const esm = await import(pathToFileURL(join(packageDir, 'index.mjs')).href);
  for (const name of exportedFunctions) {
    assert.equal(typeof esm[name], 'function', `missing ESM export ${name}`);
  }
  const esmCodes = (await import(pathToFileURL(join(packageDir, 'codes.mjs')).href)).codes;
  assert.deepEqual(esmCodes, codes);
  assert.equal(esm.codes.ST2067_2_2020.AssetMap, codes.ST2067_2_2020.AssetMap);

  const libraryVersion = cjs.getVersion();
  assert.match(libraryVersion, /^\d+\.\d+\.\d+/);
  assert.equal(esm.getVersion(), libraryVersion);

  const rules = cjs.listRules();
  assert.ok(Array.isArray(rules));
  assert.ok(rules.length > 100);
  const ruleCodes = new Set(rules.map((rule) => rule.code));
  assert.ok(ruleCodes.has(codes.ST2067_2_2020.AssetMap));
  assert.ok(ruleCodes.has(codes.Imferno.UnreferencedAsset));

  const validationResult = cjs.validate(files);
  assert.equal(validationResult.validation.is_compliant, true);
  assert.deepEqual(validationResult.validation.errors, []);
  assert.equal(validationResult.package.assetMap.id, '49e02e84-fee5-430a-8f0d-0063ff9f0e46');
  assert.equal(validationResult.package.assetMap.volumeCount, 1);
  assert.equal(Object.keys(validationResult.package.compositionPlaylists).length, 1);
  assert.equal(Object.keys(validationResult.package.packingLists).length, 1);

  const parsed = cjs.parsePackage(files);
  assert.equal(parsed.assetMap.annotationText, 'Untitled Project');
  assert.equal(parsed.assetMap.issuer, 'Blackmagic Design');
  assert.equal(parsed.assetMap.assetList.assets.length, 4);

  const report = cjs.buildReport(files);
  assert.equal(report.package.assetMapId, '49e02e84-fee5-430a-8f0d-0063ff9f0e46');
  assert.equal(report.package.assetCount, 4);
  assert.equal(report.package.cplCount, 1);
  assert.equal(report.package.pklCount, 1);
  assert.equal(report.cpls.length, 1);
  assert.equal(report.cpls[0].id, '67be5fc8-87f1-4172-8d52-819ca14c7a20');
  assert.equal(report.cpls[0].title, 'Untitled Project');
  assert.equal(report.cpls[0].segmentCount, 1);
  assert.deepEqual(report.cpls[0].sequences.map((sequence) => sequence.type).sort(), ['MainAudio', 'MainImage']);
  assert.equal(report.validation.is_compliant, true);

  const formatted = cjs.formatReport(report);
  assert.ok(formatted.includes('ASSETMAP.xml'));
  assert.ok(formatted.includes('4 assets mapped'));
  assert.ok(formatted.includes('Valid'));

  const invalidPackage = cjs.validate({ 'random.xml': '<foo/>' });
  assert.equal(invalidPackage.validation.is_compliant, false);
  assert.ok(invalidPackage.validation.critical.some((finding) => finding.code === 'IMFERNO:Package/ParseError'));
  assert.throws(() => cjs.parsePackage({ 'random.xml': '<foo/>' }), /Missing required file: ASSETMAP.xml/);
  assert.throws(() => cjs.buildReport({ 'random.xml': '<foo/>' }), /Missing required file: ASSETMAP.xml/);
  assert.throws(() => cjs.validate(files, { coreSpec: 'v9999' }), /Unsupported coreSpec/);

  const temporaryRoot = mkdtempSync(join(projectDir, 'imferno-imp-'));
  try {
    for (const name of fixtureNames) {
      writeFileSync(join(temporaryRoot, name), files[name]);
    }

    const pathResult = cjs.validatePath(temporaryRoot, { skipDiskChecks: true });
    assert.equal(pathResult.validation.is_compliant, true);
    assert.deepEqual(pathResult.validation.errors, []);
    assert.equal(pathResult.package.assetMap.id, '49e02e84-fee5-430a-8f0d-0063ff9f0e46');

    const parsedPath = cjs.parsePackageFromPath(temporaryRoot);
    assert.equal(parsedPath.assetMap.annotationText, 'Untitled Project');

    const pathReport = cjs.buildReportFromPath(temporaryRoot, { skipDiskChecks: true });
    assert.equal(pathReport.package.assetMapId, '49e02e84-fee5-430a-8f0d-0063ff9f0e46');
    assert.equal(pathReport.validation.is_compliant, true);
    assert.ok(cjs.formatReport(pathReport).includes('ASSETMAP.xml'));

    const diskResult = cjs.validatePath(temporaryRoot);
    assert.equal(diskResult.validation.is_compliant, false);
    const allFindings = [...diskResult.validation.critical, ...diskResult.validation.errors, ...diskResult.validation.warnings];
    const missingEssence = allFindings.filter((finding) => finding.code === codes.ST2067_2_2020.FileNotFound);
    assert.equal(missingEssence.length, 2);

    const uriResult = cjs.validateUri(temporaryRoot, { skipDiskChecks: true });
    assert.equal(uriResult.validation.is_compliant, true);
    if (process.platform !== 'win32') {
      const fileUri = pathToFileURL(`${temporaryRoot}/`).href;
      const fileUriResult = cjs.validateUri(fileUri, { skipDiskChecks: true });
      assert.equal(fileUriResult.validation.is_compliant, true);
      const uriReport = cjs.buildReportFromUri(fileUri, { skipDiskChecks: true });
      assert.equal(uriReport.package.assetMapId, '49e02e84-fee5-430a-8f0d-0063ff9f0e46');
      assert.equal(uriReport.validation.is_compliant, true);
    }
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      libraryVersion,
      ruleCount: rules.length,
      assetMapId: validationResult.package.assetMap.id,
      assetCount: report.package.assetCount,
      cplCount: report.package.cplCount,
      cplId: report.cpls[0].id,
      cplTitle: report.cpls[0].title,
      sequenceTypes: report.cpls[0].sequences.map((sequence) => sequence.type).sort(),
      validationCompliant: validationResult.validation.is_compliant,
      missingEssenceErrors: 2,
      esmExports: exportedFunctions.length,
      codesConsistent: true,
      formattedReport: true,
    },
    assets: [],
  };
}
