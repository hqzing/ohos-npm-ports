import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@tzmedical/trident-sdk';
const portPackage = '@ohos-npm-ports/tzmedical-trident-sdk';

function assertElf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.size > 0, `${file} must be a regular non-empty file`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} must be ELF`);
  assert.equal(header[4], 2, `${file} must be 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

export default async function test({ requirePackage, resolvePackage, run, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const expectedName = mode === 'overrides' ? portPackage : upstream;
  const expectedVersion = mode === 'overrides' ? `${version}-${revision}` : version;
  assert.equal(pkg.name, expectedName);
  assert.equal(pkg.version, expectedVersion);

  const packageDir = dirname(manifestPath);
  if (mode === 'overrides') {
    assert.equal(pkg.main, 'index.js');
    assert.equal(pkg.bin['trident-sdk'], 'cli.js');
    assert.equal(pkg.gypfile, true);
    assert.equal(pkg.scripts.install, 'node-pre-gyp install --fallback-to-build -j max');
    assert.equal(pkg.binary.module_path, './lib/binding/napi-v{napi_build_version}/{platform}-{arch}');
    assert.deepEqual(pkg.binary.napi_versions, [8]);
    if (process.platform === 'openharmony') {
      assert.equal(existsSync(join(packageDir, 'build')), false, 'build/ must not be present on OpenHarmony');
      assert.equal(existsSync(join(packageDir, 'build-tmp-napi-v8')), false, 'node-pre-gyp build tree must not be present on OpenHarmony');
    }
    assert.equal(existsSync(join(packageDir, 'node_modules')), false, 'node_modules must not be published');

    const openharmonyNative = join(
      packageDir,
      'lib',
      'binding',
      'napi-v8',
      'openharmony-arm64',
      'trident-sdk.node',
    );
    assert.ok(existsSync(openharmonyNative), 'missing OpenHarmony arm64 prebuild');
    assertElf(openharmonyNative);

    const platformNative = join(
      packageDir,
      'lib',
      'binding',
      'napi-v8',
      `${process.platform}-${process.arch}`,
      'trident-sdk.node',
    );
    assert.ok(existsSync(platformNative), `missing ${process.platform}-${process.arch} binding`);
  }

  const sdk = requirePackage(upstream);
  assert.deepEqual(
    Object.keys(sdk).sort(),
    ['bak', 'batt', 'error', 'queue', 'scp', 'tza', 'tze', 'tzg', 'tzr', 'tzs', 'utils'],
  );

  if (mode === 'overrides') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    const expectedSuffix = `/lib/binding/napi-v8/${process.platform}-${process.arch}/trident-sdk.node`;
    assert.ok(
      loaded.some((file) => file.endsWith(expectedSuffix)),
      `loader did not select ${expectedSuffix}: ${loaded.join(', ')}`,
    );
  }

  const temporary = mkdtempSync(join(tmpdir(), 'trident-sdk-port-test-'));
  try {
    // Settings metadata, defaults, JSON and text round-trips.
    const meta = await sdk.tzs.metaJson('H3R', { includeMct: true });
    assert.equal(Object.keys(meta).length, 79);
    assert.equal(meta['0'].id, 'brady_bpm');
    assert.equal(meta['0'].min, 30);
    assert.equal(meta['0'].max, 100);
    assert.equal(meta['0'].defaultValue, 40);
    const metaHpr = await sdk.tzs.metaJson('HPR', { includeMct: true });
    assert.equal(Object.keys(metaHpr).length, 49);
    assert.equal(metaHpr['11'].id, 'store_raw_accel');

    const defaultSettings = await sdk.tzs.defaultJson('H3R', { includeMct: true });
    assert.equal(defaultSettings.format, 'TZSET');
    assert.equal(defaultSettings.deviceType, 'H3R  ');
    assert.equal(defaultSettings.firmwareVersion, 2.5);
    assert.equal(defaultSettings.settings.brady_bpm.data, 40);
    assert.equal(defaultSettings.settings.tachy_bpm.data, 140);
    assert.equal(Object.keys(defaultSettings.settings).length, 67);
    const settingsBuffer = await sdk.tzs.fromJson(defaultSettings);
    assert.ok(Buffer.isBuffer(settingsBuffer) && settingsBuffer.length === 556);
    const settingsParsed = await sdk.tzs.toJson(settingsBuffer, { zone: 'UTC' });
    const expectedSettings = structuredClone(defaultSettings);
    delete expectedSettings.crc;
    const settingsParsedWithoutCrc = structuredClone(settingsParsed);
    delete settingsParsedWithoutCrc.crc;
    assert.deepEqual(settingsParsedWithoutCrc, expectedSettings);
    const settingsText = await sdk.tzs.toText(settingsBuffer, { zone: 'UTC' });
    assert.match(settingsText, /^# Lines starting/);
    assert.match(settingsText, /file\.type=TZSET/);
    assert.match(settingsText, /^setting\.brady_bpm=40$/m);
    const settingsTextBuffer = await sdk.tzs.fromText(settingsText, { deviceType: 'H3R' });
    assert.ok(settingsTextBuffer.equals(settingsBuffer));
    const settingsViaUtils = await sdk.utils.toJson('config.tzs', settingsBuffer, { zone: 'UTC' });
    assert.deepEqual(settingsViaUtils, settingsParsed);

    // Actions JSON/text round-trip and utils dispatch.
    const actionsJson = {
      format: 'TZACT',
      deviceType: 'H3R',
      firmwareVersion: 2.5,
      deviceSerial: 'H3R1234567',
      fileId: 7,
      actions: [{ type: 'send_message', data: 'Hello Trident' }],
    };
    const actionsBuffer = await sdk.tza.fromJson(actionsJson);
    const actionsParsed = await sdk.tza.toJson(actionsBuffer, { zone: 'UTC' });
    assert.equal(actionsParsed.format, 'TZACT');
    assert.equal(actionsParsed.deviceType, 'H3R  ');
    assert.equal(actionsParsed.deviceSerial, 'H3R1234567');
    assert.equal(actionsParsed.firmwareVersion, 2.5);
    assert.equal(actionsParsed.fileId, 7);
    assert.deepEqual(actionsParsed.actions, [{ type: 'send_message', data: 'Hello Trident' }]);
    const actionsText = await sdk.tza.toText(actionsBuffer, { zone: 'UTC' });
    assert.match(actionsText, /^action\.send_message=Hello Trident$/m);
    assert.ok((await sdk.tza.fromText(actionsText)).equals(actionsBuffer));
    assert.ok((await sdk.utils.fromJson(actionsParsed)).equals(actionsBuffer));

    // Event file generation, parsing, text and directory finder.
    const eventJson = {
      format: 'TZEVT',
      deviceType: 'H3R',
      firmwareVersion: 2.5,
      deviceSerial: 'H3R1234567',
      patientId: 'PATIENT-1',
      datetime: '2024-10-27 09:00:00.000+00:00',
      sequence: 123,
      sample: 100,
      firstSequence: 120,
      ecgCount: 2,
      tag: 1,
      data: { intData: 5 },
    };
    const eventBuffer = await sdk.tze.fromJson(eventJson);
    const eventParsed = await sdk.tze.toJson(eventBuffer, { zone: 'UTC' });
    assert.equal(eventParsed.format, 'TZEVT');
    assert.equal(eventParsed.deviceSerial, 'H3R1234567');
    assert.equal(eventParsed.patientId, 'PATIENT-1');
    assert.equal(eventParsed.sequence, 123);
    assert.equal(eventParsed.sample, 100);
    assert.equal(eventParsed.firstSequence, 120);
    assert.equal(eventParsed.ecgCount, 2);
    assert.equal(eventParsed.tag, 1);
    assert.equal(eventParsed.name, 'ECG Recording Started');
    assert.equal(eventParsed.data.intData, 5);
    const eventText = await sdk.tze.toText(eventBuffer, { zone: 'UTC' });
    assert.match(eventText, /ECG Recording Started: 5/);
    writeFileSync(join(temporary, 'event.tze'), eventBuffer);
    const foundEvents = await sdk.tze.find(temporary, {
      tag: '1',
      skipCrc: '0',
      printHeader: '1',
      zone: 'UTC',
    });
    assert.match(foundEvents, /event\.tze/);
    assert.match(foundEvents, /ECG Recording Started: 5/);

    // Interval report generation, parsing, text and directory finder.
    const intervalJson = {
      format: 'TZINT',
      deviceType: 'H3R',
      firmwareVersion: 2.5,
      deviceSerial: 'H3R1234567',
      patientId: 'PATIENT-1',
      events: [{
        tag: 2,
        sequence: 123,
        sample: 100,
        datetime: '2024-10-27 09:00:00.000+00:00',
        data: { intData: 165 },
      }],
    };
    const intervalBuffer = await sdk.tzr.fromJson(intervalJson);
    const intervalParsed = await sdk.tzr.toJson(intervalBuffer, { zone: 'UTC' });
    assert.equal(intervalParsed.format, 'TZINT');
    assert.equal(intervalParsed.events.length, 1);
    assert.equal(intervalParsed.events[0].name, 'ECG Recording Stopped');
    assert.equal(intervalParsed.events[0].sequence, 123);
    assert.equal(intervalParsed.events[0].sample, 100);
    assert.equal(intervalParsed.events[0].data.intData, 165);
    const intervalText = await sdk.tzr.toText(intervalBuffer, { zone: 'UTC' });
    assert.match(intervalText, /ECG Recording Stopped: 165/);
    writeFileSync(join(temporary, 'interval.tzr'), intervalBuffer);
    const foundIntervals = await sdk.tzr.find(temporary, {
      tag: '2',
      skipCrc: '0',
      printHeader: '1',
      zone: 'UTC',
    });
    assert.match(foundIntervals, /interval\.tzr/);
    assert.match(foundIntervals, /ECG Recording Stopped: 165/);

    // SCP-ECG generation, parsing, text, updateFile and retrieveFile.
    const scpJson = {
      format: 'SCPECG',
      deviceType: 'H3R',
      deviceSerial: 'H3R1234567',
      patientId: 'PATIENT-1',
      sequence: '00000010',
      firmwareVersion: '2.5',
      startTime: '2024-10-27 09:00:00.000+00:00',
      hpFilter: '0',
      lpFilter: '40',
      avm: '200',
      samplePeriod: '2',
      leadCount: '2',
      leads: [
        { leadName: 'I', data: [1, 2, 3, 4, 5] },
        { leadName: 'II', data: [2, 4, 6, 8, 10] },
      ],
    };
    const scpBuffer = await sdk.scp.fromJson(scpJson);
    assert.ok(Buffer.isBuffer(scpBuffer) && scpBuffer.length === 32768);
    const scpParsed = await sdk.scp.toJson(scpBuffer, { zone: 'UTC' });
    assert.equal(scpParsed.format, 'SCPECG');
    assert.equal(scpParsed.patientId, 'PATIENT-1');
    assert.equal(scpParsed.deviceSerial, 'H3R1234567');
    assert.equal(scpParsed.sequence, '00000010');
    assert.equal(scpParsed.avm, '200');
    assert.equal(scpParsed.samplePeriod, '2');
    assert.deepEqual(scpParsed.leads[0].data, [1, 2, 3, 4, 5]);
    assert.deepEqual(scpParsed.leads[1].data, [2, 4, 6, 8, 10]);
    const scpText = await sdk.scp.toText(scpBuffer, { zone: 'UTC' });
    assert.match(scpText, /Section 6/);
    assert.match(scpText, /File Length: 32768/);
    const scpDir = join(temporary, 'device');
    mkdirSync(scpDir);
    writeFileSync(join(scpDir, 'scpecg.bin'), Buffer.alloc(32768, 0xaa));
    await sdk.scp.updateFile(scpDir, 0, scpBuffer);
    const retrievedScp = await sdk.scp.retrieveFile(scpDir, 0);
    assert.ok(retrievedScp.equals(scpBuffer));

    // Backup and battery text formats.
    const backupText = [
      '# Trident backup',
      'file.type=TZBAK',
      'file.device_id=H3R',
      'file.firmware_version=25',
      'bak.tza_file_id=7',
      'bak.total_samples=1000',
      'bak.sequence=12',
      'bak.last_samples=500',
      'bak.last_suspend=0',
      'bak.last_bulk_sequence=0',
      'bak.patient_id=PATIENT-1',
      'bak.stopped_epoch=0',
      'bak.last_scp_epoch=0',
      'bak.start_sequence=10',
      'bak.first_scp_epoch=0',
      'bak.last_file_samples=0',
      'bak.full_tag_epoch=0',
      '',
    ].join('\n');
    const backupBuffer = await sdk.bak.fromText(backupText);
    assert.ok(Buffer.isBuffer(backupBuffer) && backupBuffer.length === 424);
    const backupRendered = await sdk.bak.toText(backupBuffer, { deviceType: 'H3R', zone: 'UTC' });
    assert.match(backupRendered, /^file\.type=TZBAK$/m);
    assert.match(backupRendered, /^bak\.total_samples=1000$/m);
    assert.match(backupRendered, /^bak\.patient_id=PATIENT-1$/m);
    assert.match(backupRendered, /^bak\.start_sequence=10$/m);

    const batteryText = 'fuel_gauge_type=MAX17047\nfull_cap=2500\ncycles=3\n';
    const batteryBuffer = await sdk.batt.fromText(batteryText);
    assert.ok(Buffer.isBuffer(batteryBuffer) && batteryBuffer.length === 26);
    const batteryRendered = await sdk.batt.toText(batteryBuffer, { zone: 'UTC' });
    assert.match(batteryRendered, /^file\.type=TZBATT$/m);
    assert.match(batteryRendered, /^fuel_gauge_type=MAX17047$/m);
    assert.match(batteryRendered, /^full_cap=2500$/m);
    assert.match(batteryRendered, /^cycles=3$/m);

    // Error log parser (custom lines and the bundled upstream fixture).
    const logText = [
      '2020/12/18 02:33:44 (-480) - v2.0 - HTTP Error Code(404): /actions/H3R3000039',
      '2020/12/18 02:34:00 (-480) - v2.0 - Device Booting (0) - Battery - aged(117) cycles(308) soc(3)',
      '',
    ].join('\n');
    const errorParsed = await sdk.error.toJson(Buffer.from(logText), { zone: '-480' });
    assert.equal(errorParsed.length, 2);
    assert.equal(errorParsed[0].datetime, '2020-12-18 02:33:44.000+00:00');
    assert.equal(errorParsed[0].timezoneOffset, -480);
    assert.deepEqual(errorParsed[0].error, { httpCode: '404', source: '/actions/H3R3000039' });
    assert.deepEqual(errorParsed[1].battery, { age: 1.17, chargeCycles: 3.08, percentCharge: 3 });
    const fixtureLog = readFileSync(join(packageDir, 'error', 'error_to_json', 'h3r_error.log'));
    const fixtureErrors = await sdk.error.toJson(fixtureLog, { zone: '-240' });
    assert.equal(fixtureErrors.length, 986);
    assert.deepEqual(
      await sdk.utils.toJson('device.log', fixtureLog, { zone: '-240' }),
      fixtureErrors,
    );
    assert.throws(() => sdk.utils.toJson('unknown.bin', Buffer.from('data')), /Unsupported file type/);

    // Wireless queue generation and parsing.
    const queueDir = join(temporary, 'queue');
    mkdirSync(queueDir);
    const queueInput = [{
      uriPath: '/events/H3R1234567/H3R1234567_00000010_001.tze',
      sequence: 10,
      scpFiles: [{ sequence: 10 }],
    }];
    const queueGenerated = await sdk.queue.fromJson(queueInput, { outPath: queueDir });
    assert.match(queueGenerated.toString(), /Queue files successfully written/);
    assert.ok(existsSync(join(queueDir, 'wireless.bak')));
    const queueParsed = await sdk.queue.toJson(queueDir, {
      serialNumber: 'H3R1234567',
      tzmrCompat: '0',
      flatten: '1',
    });
    assert.equal(queueParsed.length, 2);
    assert.equal(queueParsed[0].method, 'PUT');
    assert.equal(queueParsed[0].uriPath, '/ecgs/H3R1234567/H3R1234567_00000010.scp');
    assert.equal(queueParsed[0].sequence, 10);
    assert.equal(queueParsed[1].uriPath, '/events/H3R1234567/H3R1234567_00000010_001.tze');

    // Installed CLI commands.
    const cliPath = join(packageDir, 'cli.js');
    const cliEnv = { NO_UPDATE_NOTIFIER: '1', CI: '1' };
    const cliRun = (args) => run(process.execPath, [cliPath, ...args], { capture: true, env: cliEnv }).stdout;
    assert.equal(cliRun(['--version']).trim(), expectedVersion);
    const cliMeta = JSON.parse(cliRun(['metaJson', 'H3R', '-f', 'tzs']));
    assert.equal(cliMeta['0'].id, 'brady_bpm');
    const cliDefaults = JSON.parse(cliRun(['defaultJson', 'H3R', '-f', 'tzs']));
    assert.equal(cliDefaults.format, 'TZSET');
    assert.equal(cliDefaults.settings.brady_bpm.data, 40);
    const actionsJsonFile = join(temporary, 'actions.json');
    writeFileSync(actionsJsonFile, JSON.stringify(actionsJson));
    const cliActionsFile = join(temporary, 'cli-actions.tza');
    cliRun(['fromJson', actionsJsonFile, cliActionsFile]);
    const cliActions = JSON.parse(cliRun(['toJson', cliActionsFile, '-z', 'UTC']));
    assert.deepEqual(cliActions.actions, actionsParsed.actions);
    const cliScpFile = join(temporary, 'retrieved.scp');
    cliRun(['retrieveFile', '-f', 'scp', '-s', '0', scpDir, cliScpFile]);
    assert.ok(readFileSync(cliScpFile).equals(scpBuffer));

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        exports: Object.keys(sdk).sort(),
        settings: {
          metaEntries: Object.keys(meta).length,
          hprMetaEntries: Object.keys(metaHpr).length,
          defaultEntries: Object.keys(defaultSettings.settings).length,
          format: settingsParsed.format,
          brady: settingsParsed.settings.brady_bpm.data,
          tachy: settingsParsed.settings.tachy_bpm.data,
          textRoundTrip: settingsTextBuffer.equals(settingsBuffer),
        },
        actions: actionsParsed.actions,
        event: {
          name: eventParsed.name,
          tag: eventParsed.tag,
          sequence: eventParsed.sequence,
          sample: eventParsed.sample,
          ecgCount: eventParsed.ecgCount,
          data: eventParsed.data.intData,
        },
        interval: {
          name: intervalParsed.events[0].name,
          sequence: intervalParsed.events[0].sequence,
          sample: intervalParsed.events[0].sample,
          data: intervalParsed.events[0].data.intData,
        },
        scp: {
          length: scpBuffer.length,
          sequence: scpParsed.sequence,
          avm: scpParsed.avm,
          samplePeriod: scpParsed.samplePeriod,
          lead0: scpParsed.leads[0].data,
          lead1: scpParsed.leads[1].data,
          fileRoundTrip: retrievedScp.equals(scpBuffer),
        },
        error: {
          custom: errorParsed.map((entry) => ({
            datetime: entry.datetime,
            timezoneOffset: entry.timezoneOffset,
            firmwareVersion: entry.firmwareVersion,
            message: entry.message,
            ...(entry.error ? { error: entry.error } : {}),
            ...(entry.battery ? { battery: entry.battery } : {}),
          })),
          fixtureEntries: fixtureErrors.length,
        },
        backup: {
          length: backupBuffer.length,
          hasType: /^file\.type=TZBAK$/m.test(backupRendered),
          hasPatient: /^bak\.patient_id=PATIENT-1$/m.test(backupRendered),
        },
        battery: {
          length: batteryBuffer.length,
          hasGauge: /^fuel_gauge_type=MAX17047$/m.test(batteryRendered),
          hasCapacity: /^full_cap=2500$/m.test(batteryRendered),
        },
        queue: queueParsed.map(({ method, uriPath, filePath, sequence }) => ({
          method,
          uriPath,
          filePath,
          sequence,
        })),
        cli: {
          versionMatches: cliRun(['--version']).trim() === expectedVersion,
          metaId: cliMeta['0'].id,
          defaultFormat: cliDefaults.format,
          actions: cliActions.actions,
          scpRoundTrip: readFileSync(cliScpFile).equals(scpBuffer),
        },
      },
      assets: [],
    };
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}
