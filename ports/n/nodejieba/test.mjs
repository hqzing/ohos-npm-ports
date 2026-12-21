import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = 'nodejieba';
const portPackage = '@ohos-npm-ports/nodejieba';
const sentence = '我是拖拉机学院手扶拖拉机专业的。不用多久，我就会升职加薪，当上CEO，走上人生巅峰。';

export default function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageDir = dirname(manifestPath);

  if (mode === 'overrides') {
    assert.equal(pkg.main, './index.js');
    assert.equal(pkg.typings, 'types/index.d.ts');
    assert.equal(pkg.gypfile, false);
    assert.equal(pkg.binary, undefined);
    assert.ok(Array.isArray(pkg.files));
    for (const entry of ['index.js', 'types', 'submodules/cppjieba/dict', 'prebuilds', 'test']) {
      assert.ok(pkg.files.includes(entry), `published files must include ${entry}`);
    }
    assert.ok(!pkg.files.includes('binding.gyp'), 'binding.gyp must not be published');
    for (const script of ['preinstall', 'install', 'postinstall', 'prepare', 'prepublishOnly', 'rebuild']) {
      assert.equal(pkg.scripts?.[script], undefined, `unexpected lifecycle script: ${script}`);
    }
    for (const dependency of ['@mapbox/node-pre-gyp', 'node-addon-api']) {
      assert.equal(pkg.dependencies?.[dependency], undefined, `unexpected runtime dependency: ${dependency}`);
    }
    const prebuild = join(packageDir, 'prebuilds', `${process.platform}-${process.arch}`, 'nodejieba.node');
    assert.ok(existsSync(prebuild), `missing prebuild for ${process.platform}-${process.arch}`);
    const stat = lstatSync(prebuild);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'native prebuild must be a regular file');
    if (process.platform === 'openharmony') {
      const header = readFileSync(prebuild).subarray(0, 20);
      assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46', 'OpenHarmony prebuild must be ELF');
      assert.equal(header[4], 2, 'OpenHarmony prebuild must be 64-bit ELF');
      assert.equal(header[5], 1, 'OpenHarmony prebuild must be little-endian');
      assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony prebuild must target AArch64');
    }
  }

  const nodejieba = requirePackage(upstream);
  assert.equal(typeof nodejieba.cut, 'function');

  for (const key of ['DEFAULT_DICT', 'DEFAULT_HMM_DICT', 'DEFAULT_USER_DICT', 'DEFAULT_IDF_DICT', 'DEFAULT_STOP_WORD_DICT']) {
    assert.equal(typeof nodejieba[key], 'string', `${key} must be a path string`);
    assert.ok(existsSync(nodejieba[key]), `missing bundled dictionary: ${nodejieba[key]}`);
  }

  assert.deepEqual(nodejieba.cut('南京市长江大桥'), ['南京市', '长江大桥']);
  assert.deepEqual(nodejieba.cut('南京市长江大桥', true), ['南京市', '长江大桥']);
  assert.deepEqual(nodejieba.cutHMM('南京长江大桥'), ['南京长', '江大桥']);
  assert.deepEqual(nodejieba.cutAll('南京市长江大桥'), ['南京', '南京市', '京市', '市长', '长江', '长江大桥', '大桥']);
  assert.deepEqual(nodejieba.cutForSearch('南京市长江大桥'), ['南京', '京市', '南京市', '长江', '大桥', '长江大桥']);
  assert.deepEqual(nodejieba.cutForSearch('南京市长江大桥', true), ['南京', '京市', '南京市', '长江', '大桥', '长江大桥']);
  assert.deepEqual(nodejieba.cutSmall('南京市长江大桥', 3), ['南京市', '长江', '大桥']);
  assert.deepEqual(nodejieba.cut('访问www.baidu.com进行搜索', true), ['访问', 'www', '.', 'baidu', '.', 'com', '进行', '搜索']);
  assert.deepEqual(nodejieba.cut('今天天气很好，🙋 我们去郊游。'), ['今天天气', '很', '好', '，', '🙋', ' ', '我们', '去', '郊游', '。']);
  assert.deepEqual(nodejieba.cut(sentence), ['我', '是', '拖拉机', '学院', '手扶拖拉机', '专业', '的', '。', '不用', '多久', '，', '我', '就', '会', '升职', '加薪', '，', '当', '上', 'C', 'E', 'O', '，', '走上', '人生', '巅峰', '。']);
  assert.deepEqual(nodejieba.cut(sentence, true), ['我', '是', '拖拉机', '学院', '手扶拖拉机', '专业', '的', '。', '不用', '多久', '，', '我', '就', '会', '升职', '加薪', '，', '当上', 'CEO', '，', '走上', '人生', '巅峰', '。']);

  assert.deepEqual(nodejieba.tag('红掌拨清波'), [
    { word: '红掌', tag: 'n' },
    { word: '拨', tag: 'v' },
    { word: '清波', tag: 'n' },
  ]);
  assert.deepEqual(nodejieba.tag('区块链'), [{ word: '区块链', tag: 'nz' }]);
  const sentenceTags = nodejieba.tag(sentence);
  assert.equal(sentenceTags.length, 24);
  assert.deepEqual(sentenceTags[18], { word: 'CEO', tag: 'eng' });
  assert.deepEqual(sentenceTags[23], { word: '。', tag: 'x' });

  const extracted = nodejieba.extract(sentence, 5);
  assert.equal(extracted.length, 5);
  assert.deepEqual([...extracted.map((entry) => entry.word)].sort(), ['CEO', '升职', '加薪', '手扶拖拉机', '巅峰'].sort());
  for (let index = 0; index < extracted.length; index += 1) {
    assert.equal(typeof extracted[index].weight, 'number');
    assert.ok(extracted[index].weight > 0);
    if (index > 0) assert.ok(extracted[index - 1].weight >= extracted[index].weight);
  }

  const textRank = nodejieba.textRankExtract(sentence, 5);
  assert.equal(textRank.length, 5);
  assert.deepEqual([...textRank.map((entry) => entry.word)].sort(), ['当上', '不用', '多久', '加薪', '升职'].sort());
  for (let index = 0; index < textRank.length; index += 1) {
    assert.equal(typeof textRank[index].weight, 'number');
    assert.ok(textRank[index].weight > 0);
    if (index > 0) assert.ok(textRank[index - 1].weight >= textRank[index].weight);
  }

  assert.deepEqual(nodejieba.cut('男默女泪'), ['男', '默', '女', '泪']);
  assert.equal(nodejieba.insertWord('男默女泪'), true);
  assert.deepEqual(nodejieba.cut('男默女泪'), ['男默女泪']);

  const temporary = mkdtempSync(join(tmpdir(), 'nodejieba-port-test-'));
  try {
    const userDict = join(temporary, 'userdict.utf8');
    writeFileSync(userDict, '红掌拨清波\n');
    assert.equal(nodejieba.load({ userDict }), true);
    assert.deepEqual(nodejieba.cut('红掌拨清波'), ['红掌拨清波']);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
  assert.equal(nodejieba.load(), true);
  assert.deepEqual(nodejieba.cut('南京市长江大桥'), ['南京市', '长江大桥']);

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const expected = join(packageDir, 'prebuilds', 'openharmony-arm64', 'nodejieba.node').replaceAll('\\', '/');
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(loaded.includes(expected), `loader did not select the OpenHarmony prebuild: ${loaded.join(', ')}`);
  }

  return {
    result: {
      cut: ['南京市', '长江大桥'],
      cutSmall: ['南京市', '长江', '大桥'],
      tag: '区块链:nz',
      extractedWords: [...extracted.map((entry) => entry.word)].sort(),
      textRankWords: [...textRank.map((entry) => entry.word)].sort(),
      insertedWord: '男默女泪',
      customUserDict: '红掌拨清波',
    },
    assets: [],
  };
}
