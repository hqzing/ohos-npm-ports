import assert from 'node:assert/strict';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

const upstream = 'longbridge';
const portPackage = '@ohos-npm-ports/longbridge';
const nativeBinary = 'longbridge.openharmony-arm64.node';

function assertElfAarch64(file) {
  const header = readFileSync(file).subarray(0, 20);
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding must be ELF');
  assert.equal(header[4], 2, 'binding must be 64-bit ELF');
  assert.equal(header[5], 1, 'binding must be little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding must target AArch64');
}

export default function test({
  projectDir,
  mode,
  version,
  revision,
  requirePackage,
  resolvePackage,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageRoot = dirname(manifestPath);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  assert.equal(pkg.main, 'index.js');
  assert.equal(pkg.types, 'index.d.ts');

  if (mode === 'overrides') {
    assert.ok(Array.isArray(pkg.files), 'published files must be an array');
    for (const file of ['index.js', 'index.d.ts', 'README.md', nativeBinary]) {
      assert.ok(pkg.files.includes(file), `published files must include ${file}`);
    }
    assert.equal(pkg.scripts, undefined, 'development scripts must be removed from the published manifest');
    const optional = pkg.optionalDependencies ?? {};
    assert.equal(Object.keys(optional).length, 5, 'upstream desktop optionalDependencies must be preserved');
    for (const [name, range] of Object.entries(optional)) {
      assert.ok(name.startsWith('longbridge-'), `unexpected optionalDependency ${name}`);
      assert.equal(range, version, `optionalDependencies["${name}"] must stay at upstream ${version}`);
    }
    const loader = readFileSync(join(packageRoot, 'index.js'), 'utf8');
    assert.ok(loader.includes("process.platform === 'openharmony'"), 'loader must handle OpenHarmony');
    assert.ok(loader.includes("process.arch === 'arm64'"), 'loader must handle OpenHarmony arm64');
    assert.ok(loader.includes(`require('./${nativeBinary}')`), 'loader must probe the packaged OpenHarmony binding');
    const binaryPath = join(packageRoot, nativeBinary);
    const stat = lstatSync(binaryPath);
    assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
    assert.ok(stat.size > 1024 * 1024, 'OpenHarmony binding is unexpectedly small');
    assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
    assertElfAarch64(binaryPath);
  }

  const api = requirePackage(upstream);
  for (const name of [
    'Config',
    'Decimal',
    'HttpClient',
    'NaiveDate',
    'NaiveDatetime',
    'Time',
    'QuoteContext',
    'TradeContext',
    'AssetContext',
    'ContentContext',
    'FundamentalContext',
    'MarketContext',
    'CalendarContext',
    'PortfolioContext',
    'AlertContext',
    'DcaContext',
    'SharelistContext',
    'ScreenerContext',
    'FundContext',
    'GridContext',
    'AgentContext',
  ]) {
    assert.equal(typeof api[name], 'function', `missing native export ${name}`);
  }
  assert.equal(api.Market.US, 1);
  assert.equal(api.Market.HK, 2);
  assert.equal(api.Market.CN, 3);
  assert.equal(api.Language.EN, 2);
  assert.equal(api.OrderSide.Buy, 1);
  assert.equal(api.OrderType.LO, 1);
  assert.equal(api.OrderType.MO, 3);
  assert.equal(api.PushCandlestickMode.Confirmed, 1);
  assert.equal(api.QuoteTransport.Http, 1);

  const { Decimal } = api;
  assert.equal(Decimal.ONE().add(Decimal.TWO()).toString(), '3');
  assert.equal(Decimal.TWO().mul(Decimal.TEN()).toString(), '20');
  assert.equal(new Decimal('123.4500').normalize().toString(), '123.45');
  assert.equal(new Decimal('123.4500').toNumber(), 123.45);
  assert.equal(new Decimal('123.4500').isPositive(), true);
  assert.equal(new Decimal('-12.75').isNegative(), true);
  assert.equal(new Decimal('0').isZero(), true);
  assert.equal(new Decimal('6.5').round().equals(new Decimal('6')), true);
  assert.equal(new Decimal('7.5').round().equals(new Decimal('8')), true);
  assert.equal(new Decimal('1.2345').roundDp(2).equals(new Decimal('1.23')), true);
  assert.equal(new Decimal('12.75').trunc().equals(new Decimal('12')), true);
  assert.equal(new Decimal('12.75').fract().equals(new Decimal('0.75')), true);
  assert.equal(new Decimal('-12.75').abs().equals(new Decimal('12.75')), true);
  assert.equal(new Decimal('-12.75').ceil().equals(new Decimal('-12')), true);
  assert.equal(new Decimal('-12.75').floor().equals(new Decimal('-13')), true);
  assert.equal(new Decimal('12.75').neg().equals(new Decimal('-12.75')), true);
  assert.equal(new Decimal(7).div(new Decimal(2)).equals(new Decimal('3.5')), true);
  assert.equal(new Decimal(7).rem(new Decimal(4)).equals(new Decimal('3')), true);
  assert.equal(new Decimal('12').max(new Decimal('4')).equals(new Decimal('12')), true);
  assert.equal(new Decimal('12').min(new Decimal('4')).equals(new Decimal('4')), true);
  assert.equal(new Decimal('100').greaterThan(new Decimal('99')), true);
  assert.equal(new Decimal('100').greaterThanOrEqualTo(new Decimal('100')), true);
  assert.equal(new Decimal('100').lessThan(new Decimal('100.1')), true);
  assert.equal(new Decimal('100').lessThanOrEqualTo(new Decimal('100')), true);
  assert.equal(new Decimal('7').comparedTo(new Decimal('7')), 0);
  assert.equal(Decimal.newWithScale(12345, 2).equals(new Decimal('123.45')), true);
  assert.equal(new Decimal('16').sqrt().equals(new Decimal('4')), true);
  assert.equal(new Decimal('2').pow(new Decimal('10')).equals(new Decimal('1024')), true);
  assert.ok(Math.abs(Decimal.PI().toNumber() - Math.PI) < 1e-6, 'PI constant mismatch');
  assert.ok(Math.abs(new Decimal('1').sin().toNumber() - Math.sin(1)) < 1e-6, 'sin(1) mismatch');
  assert.ok(Math.abs(new Decimal('1').ln().toNumber()) < 1e-9, 'ln(1) mismatch');
  assert.ok(Math.abs(new Decimal('1').exp().toNumber() - Math.E) < 1e-6, 'exp(1) mismatch');
  assert.throws(() => new Decimal('not-a-number'), /invalid decimal/);
  assert.throws(() => new Decimal(Number.NaN), /can not create decimal from number/);

  const date = new api.NaiveDate(2026, 3, 15);
  const clock = new api.Time(9, 5, 7);
  const datetime = new api.NaiveDatetime(date, clock);
  assert.equal(date.year, 2026);
  assert.equal(date.month, 3);
  assert.equal(date.day, 15);
  assert.equal(date.toJSON(), '2026-03-15');
  assert.equal(clock.hour, 9);
  assert.equal(clock.minute, 5);
  assert.equal(clock.toJSON(), '09:05:07');
  assert.equal(datetime.toJSON(), '2026-03-15 09:05:07');
  assert.equal(datetime.date.toJSON(), '2026-03-15');
  assert.equal(datetime.time.toJSON(), '09:05:07');
  assert.throws(() => new api.NaiveDate(2024, 2, 30));
  assert.throws(() => new api.Time(25, 0, 0));

  const config = api.Config.fromApikey('test-app-key', 'test-app-secret', 'test-access-token', {
    httpUrl: 'https://openapi.example.invalid',
    quoteWsUrl: 'wss://quote.example.invalid/v2',
    tradeWsUrl: 'wss://trade.example.invalid/v2',
    language: api.Language.ZH_CN,
    enableOvernight: true,
    pushCandlestickMode: api.PushCandlestickMode.Confirmed,
    quoteTransport: api.QuoteTransport.Http,
    enablePrintQuotePackages: false,
    enablePapertrading: true,
  });
  assert.ok(config instanceof api.Config);

  const quote = api.QuoteContext.new(config);
  assert.ok(quote instanceof api.QuoteContext);
  assert.equal(typeof quote.quote, 'function');
  assert.equal(typeof quote.subscribe, 'function');
  const trade = api.TradeContext.new(config);
  assert.ok(trade instanceof api.TradeContext);
  assert.equal(typeof trade.submitOrder, 'function');
  assert.equal(typeof trade.todayOrders, 'function');
  const asset = api.AssetContext.new(config);
  assert.ok(asset instanceof api.AssetContext);
  assert.equal(typeof asset.statements, 'function');
  const http = api.HttpClient.fromApikey(
    'test-app-key',
    'test-app-secret',
    'test-access-token',
    'https://openapi.example.invalid',
  );
  assert.ok(http instanceof api.HttpClient);
  assert.equal(typeof http.request, 'function');

  if (process.platform === 'openharmony' && mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loadedBindings = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => realpathSync(file).replaceAll('\\', '/'));
    const expected = realpathSync(join(packageRoot, nativeBinary)).replaceAll('\\', '/');
    assert.ok(
      loadedBindings.includes(expected),
      `OpenHarmony loader did not select the packaged binding: ${loadedBindings.join(', ')}`,
    );
  }

  return {
    result: {
      exports: {
        contexts: true,
        decimal: true,
        httpClient: true,
        time: true,
      },
      decimal: {
        sum: '3',
        normalized: new Decimal('123.4500').normalize().toString(),
        sqrt: new Decimal('16').sqrt().equals(new Decimal('4')),
        pow: new Decimal('2').pow(new Decimal('10')).equals(new Decimal('1024')),
        sin: Math.abs(new Decimal('1').sin().toNumber() - Math.sin(1)) < 1e-6,
        ln: Math.abs(new Decimal('1').ln().toNumber()) < 1e-9,
        exp: Math.abs(new Decimal('1').exp().toNumber() - Math.E) < 1e-6,
        invalid: true,
      },
      date: {
        date: date.toJSON(),
        time: clock.toJSON(),
        datetime: datetime.toJSON(),
      },
      enums: {
        marketUS: api.Market.US,
        languageEN: api.Language.EN,
        orderTypeLO: api.OrderType.LO,
        orderSideBuy: api.OrderSide.Buy,
      },
    },
    assets: [],
  };
}
