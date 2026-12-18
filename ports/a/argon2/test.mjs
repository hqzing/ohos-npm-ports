import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';

const upstream = 'argon2';
const portPackage = '@ohos-npm-ports/argon2';

const password = 'password';
const salt = Buffer.alloc(16, 'salt');
const associatedData = Buffer.alloc(16, 'ad');
const secret = Buffer.alloc(16, 'secret');

const expected = {
  argon2d: '$argon2d$v=19$m=65536,t=3,p=4$c2FsdHNhbHRzYWx0c2FsdA$VtxJNl5Jr/yZ2UIhvfvL4sGPdDQyGCcy45Cs7rIdFq8',
  argon2i: '$argon2i$v=19$m=65536,t=3,p=4$c2FsdHNhbHRzYWx0c2FsdA$1Ccmp7ECb+Rb5XPjqRwEuAjCufY1xQDOJwnHrB+orZ4',
  argon2id: '$argon2id$v=19$m=65536,t=3,p=4$c2FsdHNhbHRzYWx0c2FsdA$rBWULD5jOGpQy32rLvGcmvQMVqIVNAmrCtekWvUA8bw',
  oldFormat: '$argon2i$m=4096,p=1,t=3$tbagT6b1YH33niCo9lVzuA$htv/k+OqWk1V9zD9k5DOBi2kcfcZ6Xu3tWmwEPV3/nc',
  rawArgon2d: '56dc49365e49affc99d94221bdfbcbe2c18f743432182732e390aceeb21d16af',
  rawArgon2i: 'd42726a7b1026fe45be573e3a91c04b808c2b9f635c500ce2709c7ac1fa8ad9e',
  rawArgon2id: 'ac15942c3e63386a50cb7dab2ef19c9af40c56a2153409ab0ad7a45af500f1bc',
  rawWithNull: '36a7210cec7059b701cc0fb482db02b72b29110c6a2857f8fcf3bf02822fa3e4',
  withAd: '$argon2id$v=19$m=65536,t=3,p=4,data=YWRhZGFkYWRhZGFkYWRhZA$c2FsdHNhbHRzYWx0c2FsdA$TEIIM4GBSUxvMLolL9ePXYP5G/qcr0vywQqqm/ILvsM',
  withNull: '$argon2id$v=19$m=65536,t=3,p=4$c2FsdHNhbHRzYWx0c2FsdA$NqchDOxwWbcBzA+0gtsCtyspEQxqKFf4/PO/AoIvo+Q',
  withSecret: '$argon2id$v=19$m=65536,t=3,p=4$c2FsdHNhbHRzYWx0c2FsdA$8dZyo1MdHgdzBm+VU7+tyW06dUO7B9FyaPImH5ejVOU',
};

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage('argon2/package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const packageDir = dirname(manifestPath);
  const packageRequire = createRequire(manifestPath);
  const resolvedBinding = packageRequire('node-gyp-build').resolve(packageDir);
  assert.ok(existsSync(resolvedBinding), `missing native binding: ${resolvedBinding}`);
  const bindingPath = relative(packageDir, resolvedBinding).split(sep).join('/');

  const argon2 = requirePackage('argon2');
  assert.equal(argon2.argon2d, 0);
  assert.equal(argon2.argon2i, 1);
  assert.equal(argon2.argon2id, 2);
  assert.equal(typeof argon2.hash, 'function');
  assert.equal(typeof argon2.verify, 'function');
  assert.equal(typeof argon2.needsRehash, 'function');

  if (process.platform === 'openharmony') {
    assert.equal(resolvedBinding, join(packageDir, 'prebuilds', 'openharmony-arm64', 'argon2.node'));
    const native = requirePackage(resolvedBinding);
    assert.equal(typeof native.hash, 'function');
    assert.equal(
      (await native.hash({
        data: Buffer.alloc(0),
        hashLength: 32,
        m: 65536,
        p: 4,
        password: Buffer.from(password),
        salt,
        secret: Buffer.alloc(0),
        t: 3,
        type: argon2.argon2id,
        version: 0x13,
      })).toString('hex'),
      expected.rawArgon2id,
    );
  }

  assert.equal(await argon2.hash(password, { salt, type: argon2.argon2i }), expected.argon2i);
  assert.equal(await argon2.hash(password, { salt, type: argon2.argon2d }), expected.argon2d);
  assert.equal(await argon2.hash(password, { salt, type: argon2.argon2id }), expected.argon2id);

  assert.equal((await argon2.hash(password, { raw: true, salt, type: argon2.argon2i })).toString('hex'), expected.rawArgon2i);
  assert.equal((await argon2.hash(password, { raw: true, salt, type: argon2.argon2d })).toString('hex'), expected.rawArgon2d);
  assert.equal((await argon2.hash(password, { raw: true, salt, type: argon2.argon2id })).toString('hex'), expected.rawArgon2id);
  assert.equal((await argon2.hash('pass\0word', { raw: true, salt })).toString('hex'), expected.rawWithNull);

  assert.equal(await argon2.hash('pass\0word', { salt }), expected.withNull);
  assert.equal(await argon2.hash(password, { salt, associatedData }), expected.withAd);
  assert.equal(await argon2.hash(password, { salt, secret }), expected.withSecret);

  const custom = await argon2.hash(password, {
    salt,
    hashLength: 16,
    memoryCost: 1024,
    parallelism: 2,
    timeCost: 2,
  });
  assert.match(custom, /^\$argon2id\$v=19\$m=1024,t=2,p=2\$/);
  assert.equal(Buffer.from(custom.split('$').at(-1), 'base64').length, 16);
  assert.equal(argon2.needsRehash(custom, { memoryCost: 1024, timeCost: 2, parallelism: 2 }), false);
  assert.equal(argon2.needsRehash(custom, { memoryCost: 2048, timeCost: 2, parallelism: 2 }), true);

  const oldVersion = await argon2.hash(password, {
    salt,
    memoryCost: 1024,
    parallelism: 1,
    timeCost: 1,
    version: 0x10,
  });
  assert.equal(argon2.needsRehash(oldVersion), true);
  assert.equal(
    argon2.needsRehash(oldVersion, { memoryCost: 1024, parallelism: 1, timeCost: 1, version: 0x10 }),
    false,
  );

  assert.equal(await argon2.verify(expected.argon2id, password), true);
  assert.equal(await argon2.verify(expected.argon2id, 'passworld'), false);
  assert.equal(await argon2.verify(expected.argon2i, password), true);
  assert.equal(await argon2.verify(expected.argon2d, password), true);
  assert.equal(await argon2.verify(expected.withNull, 'pass\0word'), true);
  assert.equal(await argon2.verify(expected.withAd, password), true);
  assert.equal(await argon2.verify(expected.withSecret, password, { secret }), true);
  assert.equal(await argon2.verify(expected.oldFormat, password), true);
  assert.equal(
    await argon2.verify('$2a$12$R9h/cIPz0gi.URNNX3kh2OPST9/PgBkqquzi.Ss7KIUgO2t0jWMUW', 'password'),
    false,
  );

  const randomHash = await argon2.hash(Buffer.from('OpenHarmony'), { memoryCost: 1024, timeCost: 1, parallelism: 1 });
  assert.equal(await argon2.verify(randomHash, Buffer.from('OpenHarmony')), true);
  assert.equal(await argon2.verify(randomHash, Buffer.from('openharmony')), false);

  await assert.rejects(argon2.hash(password, { hashLength: Number.MAX_SAFE_INTEGER }), RangeError);
  await assert.rejects(argon2.hash(password, { memoryCost: Number.MAX_SAFE_INTEGER }), RangeError);
  await assert.rejects(argon2.hash(password, { timeCost: Number.MAX_SAFE_INTEGER }), RangeError);
  await assert.rejects(argon2.hash(password, { parallelism: Number.MAX_SAFE_INTEGER }), RangeError);

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      binding: bindingPath,
      vectors: Object.keys(expected).length,
      options: true,
      needsRehash: true,
      verify: true,
    },
    assets: [],
  };
}
