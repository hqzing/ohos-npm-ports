import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = '@node-rs/jieba';
const portPackage = '@ohos-npm-ports/node-rs-jieba';
const nativeBinary = 'jieba.openharmony-arm64.node';
const sentence = '我是拖拉机学院手扶拖拉机专业的。不用多久，我就会升职加薪，走上人生巅峰。';
const expectedCut = [
  '我', '是', '拖拉机', '学院', '手扶拖拉机', '专业', '的', '。',
  '不用', '多久', '，', '我', '就', '会', '升职', '加薪', '，',
  '走上', '人生', '巅峰', '。',
];
const expectedTags = [
  ['r', '我'], ['v', '是'], ['n', '拖拉机'], ['n', '学院'],
  ['n', '手扶拖拉机'], ['n', '专业'], ['uj', '的'], ['x', '。'],
  ['v', '不用'], ['m', '多久'], ['x', '，'], ['r', '我'], ['d', '就'],
  ['v', '会'], ['v', '升职'], ['nr', '加薪'], ['x', '，'], ['v', '走上'],
  ['n', '人生'], ['n', '巅峰'], ['x', '。'],
];
const expectedCutAll = [
  '南', '南京', '南京市', '京', '京市', '市', '市长', '长',
  '长江', '长江大桥', '江', '大', '大桥', '桥',
];
const expectedSearchCut = [
  '我', '是', '拖拉', '拖拉机', '学院', '手扶', '拖拉', '拖拉机',
  '手扶拖拉机', '专业', '的', '。', '不用', '多久', '，', '我', '就',
  '会', '升职', '加薪', '，', '走上', '人生', '巅峰', '。',
];
const customSentences = '人要是行干一行行一行，一行行行行行，行行行干哪行都行';
const expectedCustomCut = [
  '人', '要', '是', '行', '干一行', '行一行', '，', '一', '行行', '行行',
  '行', '，', '行行', '行', '干', '哪行', '都', '行',
];
const keywordSentence = '今天纽约的天气真好啊，京华大酒店的张尧经理吃了一只北京烤鸭。后天纽约的天气不好，昨天纽约的天气也不好，北京烤鸭真好吃';
const expectedKeywords = ['北京烤鸭', '纽约', '天气'];
const expectedNounKeywords = ['北京烤鸭', '天气', '大酒店', '经理'];
const expectedConfiguredKeywords = ['北京烤鸭', '大酒店'];
const expectedCustomKeywords = ['CEO', '不用', '专业'];
const expectedLoadedCut = ['我们', '中', '出', '了', '一个', '叛徒'];

export default async function test({
  projectDir,
  requirePackage,
  importPackage,
  resolvePackage,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageRoot = dirname(manifestPath);
  const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
  assert.match(loader, /process\.platform === 'openharmony'/);
  assert.ok(loader.includes("require('./jieba.openharmony-arm64.node')"));

  if (mode === 'overrides') {
    assert.ok(pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    const binaryPath = join(packageRoot, nativeBinary);
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    assert.ok(
      readFileSync(binaryPath).subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])),
      'OpenHarmony binding is not an ELF file',
    );
  }

  const api = requirePackage(upstream);
  assert.equal(typeof api.Jieba, 'function');
  assert.equal(typeof api.TfIdf, 'function');
  const dictionary = requirePackage(`${upstream}/dict`);
  assert.ok(Buffer.isBuffer(dictionary.dict), 'dict export must be a Buffer');
  assert.ok(Buffer.isBuffer(dictionary.idf), 'idf export must be a Buffer');
  assert.ok(dictionary.dict.length > 1000, 'dict export must not be empty');
  assert.ok(dictionary.idf.length > 1000, 'idf export must not be empty');

  const jieba = api.Jieba.withDict(dictionary.dict);
  assert.deepEqual(jieba.cut(sentence), expectedCut);
  assert.deepEqual(jieba.cut(sentence, false), expectedCut);
  assert.deepEqual(jieba.cut(sentence, true), expectedCut);
  assert.deepEqual(jieba.cut(Buffer.from(sentence, 'utf8')), expectedCut);
  const tags = jieba.tag(sentence);
  assert.deepEqual(tags.map(({ tag, word }) => [tag, word]), expectedTags);
  assert.deepEqual(jieba.cutAll('南京市长江大桥'), expectedCutAll);
  assert.deepEqual(jieba.cutForSearch(sentence), expectedSearchCut);
  const asyncCut = await jieba.cutAsync(sentence);
  assert.deepEqual(asyncCut, expectedCut);
  assert.deepEqual(await jieba.cutAsync(Buffer.from(sentence, 'utf8'), false), expectedCut);

  const loadedJieba = new api.Jieba();
  loadedJieba.loadDict(dictionary.dict);
  const loadedCut = loadedJieba.cut('我们中出了一个叛徒');
  assert.deepEqual(loadedCut, expectedLoadedCut);

  const customDict = Buffer.from(
    ['哪行 50', '干一行 51', '行一行 52', '行行 53'].join('\n'),
    'utf8',
  );
  const customJieba = api.Jieba.withDict(customDict);
  const customCut = customJieba.cut(customSentences, false);
  assert.deepEqual(customCut, expectedCustomCut);

  const tfIdf = api.TfIdf.withDict(dictionary.idf);
  const keywords = tfIdf.extractKeywords(jieba, keywordSentence, 3);
  assert.deepEqual(keywords.map((entry) => entry.keyword), expectedKeywords);
  assert.ok(keywords.every((entry) => typeof entry.weight === 'number' && Number.isFinite(entry.weight) && entry.weight > 0));
  const nounKeywords = tfIdf.extractKeywords(jieba, keywordSentence, 5, ['n']);
  assert.deepEqual(nounKeywords.map((entry) => entry.keyword), expectedNounKeywords);

  const configuredTfIdf = api.TfIdf.withDict(dictionary.idf);
  configuredTfIdf.setConfig({ minKeywordLength: 3, useHmm: false });
  const configuredKeywords = configuredTfIdf.extractKeywords(jieba, keywordSentence, 5);
  assert.deepEqual(configuredKeywords.map((entry) => entry.keyword), expectedConfiguredKeywords);

  const customTfIdf = api.TfIdf.withDict(Buffer.from('专业 20.19', 'utf8'));
  const customKeywords = customTfIdf.extractKeywords(
    jieba,
    '我是拖拉机学院手扶拖拉机专业的。不用多久，我就会升职加薪，当上CEO，走上人生巅峰。',
    3,
  );
  assert.deepEqual(customKeywords.map((entry) => entry.keyword), expectedCustomKeywords);
  assert.ok(customKeywords.every((entry) => Math.abs(entry.weight - 1.6825) < 1e-9));

  const loadedTfIdf = new api.TfIdf();
  loadedTfIdf.loadDict(dictionary.idf);
  assert.deepEqual(
    loadedTfIdf.extractKeywords(jieba, keywordSentence, 3).map((entry) => entry.keyword),
    expectedKeywords,
  );

  const esm = await importPackage(upstream);
  const esmApi = typeof esm.Jieba === 'function' ? esm : esm.default;
  assert.equal(typeof esmApi.Jieba, 'function');
  assert.equal(typeof esmApi.TfIdf, 'function');
  assert.deepEqual(esmApi.Jieba.withDict(dictionary.dict).cut(sentence), expectedCut);
  const esmDict = await importPackage(`${upstream}/dict.js`);
  assert.ok(Buffer.isBuffer(esmDict.dict));

  const projectRequire = createRequire(join(projectDir, 'package.json'));
  const loadedBindings = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
  assert.ok(
    loadedBindings.some((file) => file.includes('jieba')),
    `jieba native binding was not loaded: ${loadedBindings.join(', ')}`,
  );
  if (process.platform === 'openharmony' && mode === 'overrides') {
    assert.ok(
      loadedBindings.includes(join(packageRoot, nativeBinary)),
      `OpenHarmony loader did not select the packaged binding: ${loadedBindings.join(', ')}`,
    );
  }

  return {
    result: {
      cut: expectedCut,
      tagCount: tags.length,
      cutAll: expectedCutAll,
      searchCut: expectedSearchCut,
      asyncCut,
      loadedCut,
      customCut,
      keywords: expectedKeywords,
      nounKeywords: expectedNounKeywords,
      configuredKeywords: expectedConfiguredKeywords,
      customKeywords: expectedCustomKeywords,
      loadedKeywords: expectedKeywords,
      esm: true,
      nativeBinding: true,
    },
    assets: [],
  };
}
