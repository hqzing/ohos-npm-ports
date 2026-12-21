// @test-platforms: openharmony
// @test-platform-reason: The published port ships a prebuilt OpenHarmony arm64 binding without install-time compilation, while upstream compiles its native module only from source at install time and publishes no desktop prebuilds for override consumers.
import assert from 'node:assert/strict';
import {
  closeSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { inspect } from 'node:util';

const upstream = 'int64-napi';
const portPackage = '@ohos-npm-ports/int64-napi';
const nativeBinary = 'index.openharmony-arm64.node';
const nativeRelative = `native/${nativeBinary}`;
const exportedFunctions = [
  'add',
  'and',
  'comp',
  'divide',
  'eq',
  'gt',
  'gte',
  'lt',
  'lte',
  'mod',
  'multiply',
  'nand',
  'ne',
  'negative',
  'nor',
  'not',
  'or',
  'pow',
  'random',
  'rotateLeft',
  'rotateRight',
  'shiftLeft',
  'shiftRight',
  'shiftRightUnsigned',
  'subtract',
  'xnor',
  'xor',
];

function assertAarch64Elf(file) {
  const stat = lstatSync(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), `${file} must be a regular file`);
  assert.ok(stat.size > 0, `${file} must not be empty`);
  assert.equal(stat.mode & 0o111, 0, `${file} must not be executable`);
  const header = Buffer.alloc(20);
  const fd = openSync(file, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], `${file} must be ELF`);
  assert.equal(header[4], 2, `${file} must be 64-bit ELF`);
  assert.equal(header[5], 1, `${file} must be little-endian ELF`);
  assert.equal(header.readUInt16LE(18), 183, `${file} must target AArch64`);
}

export default async function test({
  requirePackage,
  importPackage,
  resolvePackage,
  projectDir,
  mode,
  version,
  revision,
}) {
  const entryPath = resolvePackage(upstream);
  const packageDir = dirname(dirname(entryPath));
  const manifestPath = join(packageDir, 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.type, 'module');
  assert.equal(pkg.exports, './lib/index.js');
  assert.equal(pkg.types, './lib/index.d.ts');

  const entrySource = readFileSync(entryPath, 'utf8');
  assert.ok(entrySource.includes('from "../native/index.cjs"'), 'ESM entry must load the native loader');

  if (mode === 'overrides') {
    assert.equal(pkg.scripts, undefined, 'upstream build and install scripts must be removed');
    assert.equal(pkg.dependencies?.['@napi-rs/cli'], undefined, '@napi-rs/cli must not be a consumer dependency');
    assert.ok(Array.isArray(pkg.files), 'published files must be explicit');
    for (const entry of [
      'lib',
      'src/**/*.rs',
      'build.rs',
      'Cargo.toml',
      'Cargo.lock',
      'native/index.cjs',
      'native/index.d.cts',
      nativeRelative,
    ]) {
      assert.ok(pkg.files.includes(entry), `published files must include ${entry}`);
    }
    const loader = readFileSync(join(packageDir, 'native', 'index.cjs'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(
      loader.includes(`require('./${nativeBinary}')`),
      'loader must probe the packaged OpenHarmony binding',
    );
    const declarations = readFileSync(join(packageDir, 'native', 'index.d.cts'), 'utf8');
    assert.match(declarations, /export declare class Int64/);
    assert.match(declarations, /export declare function add\(/);
    assertAarch64Elf(join(packageDir, nativeRelative));
  }

  const api = await importPackage(upstream);
  assert.equal(typeof api.Int64, 'function');
  assert.equal(typeof api.Ordering, 'object');
  for (const name of exportedFunctions) {
    assert.equal(typeof api[name], 'function', `missing export ${name}`);
  }
  assert.deepEqual(
    [api.Ordering.Less, api.Ordering.Equal, api.Ordering.Greater],
    [-1, 0, 1],
  );
  assert.deepEqual(
    Object.getOwnPropertyNames(api.Ordering).sort(),
    ['Equal', 'Greater', 'Less'],
  );

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const expected = realpathSync(join(packageDir, nativeRelative));
    const loaded = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => {
        try {
          return realpathSync(file);
        } catch {
          return file;
        }
      });
    assert.ok(
      loaded.includes(expected),
      `loader did not select the packaged OpenHarmony binding: ${loaded.join(', ')}`,
    );
  }

  assert.equal(new api.Int64().toDecimal(), '0');
  assert.equal(new api.Int64(42).toDecimal(), '42');
  assert.equal(new api.Int64(-42).toString(), '-42');
  assert.equal(inspect(new api.Int64(-42)), '-42');
  for (const [input, expected] of [
    ['123', '123'],
    ['0b1010', '10'],
    ['0o17', '15'],
    ['0x1f', '31'],
    ['0Xff', '255'],
    ['-100', '-100'],
  ]) {
    assert.equal(new api.Int64(input).toDecimal(), expected, `string conversion for ${input}`);
  }
  assert.equal(
    new api.Int64(Buffer.from([0xfe, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])).toDecimal(),
    '-2',
  );
  assert.equal(new api.Int64(new api.Int64(-7)).toDecimal(), '-7');

  const formatted = new api.Int64(255);
  assert.equal(formatted.toBinary(), '11111111');
  assert.equal(formatted.toBinary(true), `0b${'0'.repeat(56)}11111111`);
  assert.equal(formatted.toOctal(), '377');
  assert.equal(formatted.toOctal(true), `0o${'0'.repeat(19)}377`);
  assert.equal(formatted.toHex(), 'ff');
  assert.equal(formatted.toHex(true), '0x00000000000000ff');
  assert.equal(formatted.toHex(false, true), 'FF');
  assert.equal(formatted.toHex(true, true), '0x00000000000000FF');
  assert.deepEqual([...formatted.toBuffer()], [255, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(
    [...new api.Int64(-2).toBuffer()],
    [254, 255, 255, 255, 255, 255, 255, 255],
  );
  assert.equal(new api.Int64(9007199254740991).toNumber(), 9007199254740991);
  assert.equal(new api.Int64(-9007199254740991).toNumber(), -9007199254740991);
  assert.throws(
    () => new api.Int64(9007199254740992).toNumber(),
    { name: 'RangeError', message: /bigger than 9007199254740991/ },
  );
  assert.throws(
    () => new api.Int64(-9007199254740992).toNumber(),
    { name: 'RangeError', message: /smaller than -9007199254740991/ },
  );

  assert.equal(api.add(1, 2).toDecimal(), '3');
  assert.equal(api.add('0x1', Buffer.from([2, 0, 0, 0, 0, 0, 0, 0])).toDecimal(), '3');
  assert.equal(api.subtract(1, 2).toDecimal(), '-1');
  assert.equal(api.multiply(2, 6).toDecimal(), '12');
  assert.equal(api.divide(6, 4).toDecimal(), '1');
  assert.equal(api.divide(-7, 2).toDecimal(), '-3');
  assert.equal(api.mod(6, 4).toDecimal(), '2');
  assert.equal(api.mod(-7, 2).toDecimal(), '-1');
  assert.equal(api.pow(2, 10).toDecimal(), '1024');
  assert.equal(api.pow(2, 63).toDecimal(), '-9223372036854775808');
  assert.equal(api.shiftLeft(5, 2).toDecimal(), '20');
  assert.equal(api.shiftRight(-2, 1).toDecimal(), '-1');
  assert.equal(api.shiftRightUnsigned(-1, 60).toDecimal(), '15');
  assert.equal(api.rotateLeft('0x0010000000000800', 20).toHex(true), '0x0000000080000100');
  assert.equal(api.rotateRight('0x0000000080000100', 20).toHex(true), '0x0010000000000800');
  assert.equal(api.and('0x000000000000FFFF', '0x0123456789ABCDEF').toHex(true), '0x000000000000cdef');
  assert.equal(api.or('0x0000FFFF0000FFFF', '0x7FFF0000FFFF0000').toHex(true), '0x7fffffffffffffff');
  assert.equal(api.xor('0x0000FFFF0000FFFF', '0x7FFF0000FFFF0000').toHex(true), '0x7fffffffffffffff');
  assert.equal(api.nand('0x000000000000FFFF', '0x0123456789ABCDEF').toHex(true), '0xffffffffffff3210');
  assert.equal(api.nor('0x0000FFFF0000FFFF', '0x7FFF0000FFFF0000').toHex(true), '0x8000000000000000');
  assert.equal(api.xnor('0x0000FFFF0000FFFF', '0x7FFF0000FFFF0000').toHex(true), '0x8000000000000000');
  assert.equal(api.not(0).toDecimal(), '-1');
  assert.equal(api.not(-1).toDecimal(), '0');
  assert.equal(api.negative(5).toDecimal(), '-5');
  assert.equal(api.negative('-9223372036854775808').toDecimal(), '-9223372036854775808');
  assert.equal(api.add('9223372036854775807', 1).toDecimal(), '-9223372036854775808');
  assert.equal(api.subtract('-9223372036854775808', 1).toDecimal(), '9223372036854775807');
  assert.equal(api.multiply('9223372036854775807', 2).toDecimal(), '-2');

  assert.equal(api.eq('42', '0x2a'), true);
  assert.equal(api.eq(42, 43), false);
  assert.equal(api.ne('42', '0x2b'), true);
  assert.equal(api.ne(42, 42), false);
  assert.equal(api.gt(3, 2), true);
  assert.equal(api.gt(2, 2), false);
  assert.equal(api.gte(2, 2), true);
  assert.equal(api.gte(1, 2), false);
  assert.equal(api.lt(1, 2), true);
  assert.equal(api.lt(2, 2), false);
  assert.equal(api.lte(2, 2), true);
  assert.equal(api.lte(3, 2), false);
  assert.equal(api.comp(1, 2), api.Ordering.Less);
  assert.equal(api.comp(2, 2), api.Ordering.Equal);
  assert.equal(api.comp(3, 2), api.Ordering.Greater);

  for (let attempt = 0; attempt < 32; attempt += 1) {
    const forward = Number(api.random(10, 20).toDecimal());
    assert.ok(forward >= 10 && forward <= 20, `random out of range: ${forward}`);
    const reversed = Number(api.random(20, 10).toDecimal());
    assert.ok(reversed >= 10 && reversed <= 20, `reversed random out of range: ${reversed}`);
  }
  assert.equal(api.random(7, 7).toDecimal(), '7');

  const mutate = (value, method, ...args) => new api.Int64(value)[method](...args).toDecimal();
  assert.equal(mutate(10, 'add', 5), '15');
  assert.equal(mutate(10, 'subtract', 5), '5');
  assert.equal(mutate(10, 'multiply', 5), '50');
  assert.equal(mutate(10, 'divide', 4), '2');
  assert.equal(mutate(10, 'mod', 4), '2');
  assert.equal(mutate(2, 'pow', 10), '1024');
  assert.equal(mutate(5, 'shiftLeft', 2), '20');
  assert.equal(mutate(-2, 'shiftRight', 1), '-1');
  assert.equal(mutate(-1, 'shiftRightUnsigned', 60), '15');
  assert.equal(
    new api.Int64('0x0010000000000800').rotateLeft(20).toHex(true),
    '0x0000000080000100',
  );
  assert.equal(
    new api.Int64('0x0000000080000100').rotateRight(20).toHex(true),
    '0x0010000000000800',
  );
  assert.equal(mutate(0b1100, 'and', 0b1010), '8');
  assert.equal(mutate(0b1100, 'or', 0b0011), '15');
  assert.equal(mutate(0b1100, 'xor', 0b1010), '6');
  assert.equal(mutate(0b1100, 'nand', 0b1010), '-9');
  assert.equal(mutate(0b1100, 'nor', 0b0011), '-16');
  assert.equal(mutate(0b1100, 'xnor', 0b1010), '-7');
  assert.equal(mutate(0, 'not'), '-1');
  assert.equal(mutate(5, 'negative'), '-5');

  const accumulator = new api.Int64(1);
  assert.equal(accumulator.add(1), accumulator);
  assert.equal(accumulator.multiply(3), accumulator);
  assert.equal(accumulator.subtract(3), accumulator);
  assert.equal(accumulator.divide(3).toDecimal(), '1');
  assert.equal(accumulator.set('0x10').multiply(3).toDecimal(), '48');
  assert.equal(
    accumulator.set(Buffer.from([1, 0, 0, 0, 0, 0, 0, 0])).add(2).toDecimal(),
    '3',
  );
  assert.equal(accumulator.set(new api.Int64(5)).subtract(2).toDecimal(), '3');

  const compared = new api.Int64(5);
  assert.equal(compared.eq('0x5'), true);
  assert.equal(compared.ne(6), true);
  assert.equal(compared.gt(4), true);
  assert.equal(compared.gte(5), true);
  assert.equal(compared.lt(6), true);
  assert.equal(compared.lte(5), true);
  assert.equal(compared.comp(5), api.Ordering.Equal);

  const original = new api.Int64(7);
  const clone = original.clone();
  assert.notEqual(clone, original);
  clone.add(1);
  assert.equal(original.toDecimal(), '7');
  assert.equal(clone.toDecimal(), '8');

  assert.throws(
    () => api.divide(1, 0),
    { name: 'RangeError', message: /divisor must not be zero/ },
  );
  assert.throws(
    () => api.mod(1, 0),
    { name: 'RangeError', message: /divisor must not be zero/ },
  );
  assert.throws(
    () => api.pow(2, -1),
    { name: 'RangeError', message: /exponent.*smaller than zero/ },
  );
  assert.throws(
    () => api.pow(2, 4294967296),
    { name: 'RangeError', message: /exponent.*bigger than 4294967295/ },
  );
  assert.throws(
    () => api.shiftLeft(1, -1),
    { name: 'RangeError', message: /bit count for shift.*smaller than zero/ },
  );
  assert.throws(
    () => api.rotateRight(1, -1),
    { name: 'RangeError', message: /bit count for rotation.*smaller than zero/ },
  );
  assert.throws(
    () => new api.Int64('not-a-number'),
    { name: 'TypeError', message: /invalid digit/ },
  );
  assert.throws(
    () => new api.Int64(Buffer.alloc(7)),
    { name: 'TypeError', message: /not 8/ },
  );
  assert.throws(
    () => new api.Int64({}),
    { name: 'TypeError', message: /object/ },
  );
  assert.throws(
    () => new api.Int64('0xFFFFFFFFFFFFFFFF'),
    { name: 'TypeError', message: /too large/ },
  );

  return {
    result: {
      exports: exportedFunctions.length,
      ordering: [api.Ordering.Less, api.Ordering.Equal, api.Ordering.Greater],
      conversions: {
        decimal: '42',
        binary: formatted.toBinary(true),
        octal: formatted.toOctal(true),
        hex: formatted.toHex(true),
        littleEndianBuffer: [...new api.Int64(-2).toBuffer()],
      },
      arithmetic: {
        add: api.add(1, 2).toDecimal(),
        subtract: api.subtract(1, 2).toDecimal(),
        multiply: api.multiply(2, 6).toDecimal(),
        divide: api.divide(6, 4).toDecimal(),
        mod: api.mod(6, 4).toDecimal(),
        pow: api.pow(2, 10).toDecimal(),
      },
      bitwise: {
        and: api.and('0x000000000000FFFF', '0x0123456789ABCDEF').toHex(true),
        or: api.or('0x0000FFFF0000FFFF', '0x7FFF0000FFFF0000').toHex(true),
        xor: api.xor('0x0000FFFF0000FFFF', '0x7FFF0000FFFF0000').toHex(true),
      },
      shifts: {
        left: api.shiftLeft(5, 2).toDecimal(),
        right: api.shiftRight(-2, 1).toDecimal(),
        rightUnsigned: api.shiftRightUnsigned(-1, 60).toDecimal(),
        rotateLeft: api.rotateLeft('0x0010000000000800', 20).toHex(true),
        rotateRight: api.rotateRight('0x0000000080000100', 20).toHex(true),
      },
      comparisons: [
        api.comp(1, 2),
        api.comp(2, 2),
        api.comp(3, 2),
      ],
      wrapping: true,
      mutation: true,
      clone: true,
      randomBounded: true,
      rangeErrors: 6,
      typeErrors: 4,
      nativeBinding: true,
    },
    assets: [],
  };
}
