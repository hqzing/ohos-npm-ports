import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import zlib from 'node:zlib';

const upstream = 'node-zopfli-es';
const portPackage = '@ohos-npm-ports/node-zopfli-es';

const formats = [
  ['deflate', zlib.inflateRawSync],
  ['zlib', zlib.inflateSync],
  ['gzip', zlib.gunzipSync],
];

function pipeThrough(stream, chunks) {
  return new Promise((resolve, reject) => {
    const output = [];
    stream.on('data', (chunk) => output.push(Buffer.from(chunk)));
    stream.on('end', () => resolve(Buffer.concat(output)));
    stream.on('error', reject);
    for (const chunk of chunks) stream.write(chunk);
    stream.end();
  });
}

function readElfHeader(file) {
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    readSync(fd, header, 0, header.length, 0);
  } finally {
    closeSync(fd);
  }
  return header;
}

export default async function test({
  importPackage,
  requirePackage,
  resolvePackage,
  helper,
  projectDir,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'lib/zopfli.js');
  assert.equal(pkg.type, 'module');
  assert.deepEqual(pkg.bin, { zopfli: 'bin/zopfli.js', zopflipng: 'bin/zopflipng.js' });

  if (mode === 'overrides') {
    assert.equal(pkg.gypfile, true);
    assert.deepEqual(pkg.scripts, { install: 'node lib/install.cjs' });
    assert.equal(Object.hasOwn(pkg, 'allowScripts'), false);
    assert.ok(Array.isArray(pkg.files));
    for (const entry of ['bin', 'lib', 'src', 'zopfli', 'binding.gyp']) {
      assert.ok(pkg.files.includes(entry), `published files must include ${entry}`);
    }
  }

  const bindingPath = join(packageDir, 'lib', 'binding', 'zopfli.node');
  const bindingStat = lstatSync(bindingPath);
  assert.ok(bindingStat.isFile() && !bindingStat.isSymbolicLink() && bindingStat.size > 0);
  if (process.platform === 'openharmony') {
    assert.equal(mode, 'overrides');
    assert.equal(existsSync(join(packageDir, 'build')), false, 'OpenHarmony install must not rebuild the addon');
    const header = readElfHeader(bindingPath);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46]);
    assert.equal(header[4], 2);
    assert.equal(header[5], 1);
    assert.equal(header.readUInt16LE(18), 183);
  }

  const packageRequire = createRequire(manifestPath);
  const binding = packageRequire('./lib/binding.cjs');
  for (const name of ['deflate', 'deflateSync', 'adler32', 'pngcompress']) {
    assert.equal(typeof binding[name], 'function', `missing binding export ${name}`);
  }
  assert.equal(binding.adler32(1, Buffer.from('abc')), 0x024d0127);

  const imported = await importPackage(upstream);
  const Zopfli = imported.default;
  assert.equal(typeof Zopfli, 'function');
  for (const name of [
    'compress',
    'deflate',
    'zlib',
    'gzip',
    'deflateSync',
    'zlibSync',
    'gzipSync',
    'createDeflate',
    'createZlib',
    'createGzip',
  ]) {
    assert.equal(typeof Zopfli[name], 'function', `missing static API ${name}`);
  }
  const required = requirePackage(upstream);
  assert.equal(typeof required.default, 'function');

  const input = Buffer.from('OpenHarmony zopfli functional verification payload\n'.repeat(64));
  const options = { numiterations: 1 };
  for (const [format, inflate] of formats) {
    const syncOutput = Zopfli[`${format}Sync`](input, options);
    assert.ok(Buffer.isBuffer(syncOutput));
    assert.ok(syncOutput.length < input.length, `${format} output should be compressed`);
    assert.deepEqual(inflate(syncOutput), input);

    const promiseOutput = await Zopfli[format](input, options);
    assert.deepEqual(inflate(promiseOutput), input);

    const callbackOutput = await new Promise((resolve, reject) => {
      Zopfli.compress(input, format, options, (error, output) => {
        if (error) reject(error);
        else resolve(output);
      });
    });
    assert.deepEqual(inflate(callbackOutput), input);

    const method = `create${format[0].toUpperCase()}${format.slice(1)}`;
    const streamOutput = await pipeThrough(Zopfli[method](options), [
      input.subarray(0, 700),
      input.subarray(700),
    ]);
    assert.deepEqual(inflate(streamOutput), input);
  }

  const constructedOutput = await pipeThrough(new Zopfli('gzip', options), [input]);
  assert.deepEqual(zlib.gunzipSync(constructedOutput), input);

  const noSplit = Zopfli.deflateSync(input, {
    numiterations: 1,
    blocksplitting: false,
    blocksplittingmax: 0,
  });
  assert.deepEqual(zlib.inflateRawSync(noSplit), input);
  const stringOutput = Zopfli.zlibSync('string input for zopfli', options);
  assert.equal(zlib.inflateSync(stringOutput).toString('utf8'), 'string input for zopfli');
  assert.ok(Zopfli.compress() instanceof Error);
  assert.ok(Zopfli.compress('') instanceof Error);

  const tools = await import(helper);
  const temporary = join(projectDir, '.port-tests');
  mkdirSync(temporary, { recursive: true });
  const workspace = mkdtempSync(join(temporary, 'zopfli-'));
  let pngVerified = false;
  let cliVerified = false;
  try {
    const pngInput = join(workspace, 'input.png');
    const pngOutput = join(workspace, 'output.png');
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    writeFileSync(pngInput, png);
    const code = binding.pngcompress(pngInput, pngOutput, {
      num_iterations: 1,
      num_iterations_large: 1,
      filter_strategies: [],
      auto_filter_strategy: 1,
      use_zopfli: 1,
    });
    assert.equal(code, 0);
    const compressedPng = readFileSync(pngOutput);
    assert.deepEqual(
      [...compressedPng.subarray(0, 8)],
      [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
    );
    assert.ok(compressedPng.subarray(-8).equals(Buffer.from('IEND\xaeB`\x82', 'latin1')));
    pngVerified = true;

    const cliInput = join(workspace, 'sample.txt');
    writeFileSync(cliInput, input);
    tools.cli(upstream, [cliInput], { cwd: workspace }, 'zopfli');
    assert.deepEqual(zlib.gunzipSync(readFileSync(`${cliInput}.gz`)), input);
    cliVerified = true;
  } finally {
    rmSync(workspace, { recursive: true, force: true });
  }

  return {
    result: {
      formats: formats.length,
      sync: true,
      asyncCallback: true,
      streams: true,
      options: true,
      adler32: true,
      png: pngVerified,
      cli: cliVerified,
      openharmonyPrebuilt: process.platform === 'openharmony',
    },
    assets: [],
  };
}
