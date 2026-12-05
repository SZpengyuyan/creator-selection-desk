import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_CONFIG, getLiveSettlement, normalizeConfig, parseRange, scoreCreator, sameObservationPeriod } from '../lib/scoring.js';
import { safeProfileUrl, sanitizeCreator } from '../lib/store.js';

const config = extra => ({
  ...DEFAULT_CONFIG,
  configured: true,
  category: '个人护理',
  productPrice: null,
  priceMin: null,
  priceMax: null,
  minSettlement: null,
  maxSettlement: null,
  weights: { category: 35, price: 25, settlement: 15, liveShare: 15, gpm: 5, liveSessions: 5, skincare: 0, scene: 0, liveProductSales: 0 },
  ...extra
});
const creator = extra => ({
  id: 'sample-creator',
  name: '测试达人',
  profileUrl: 'https://buyin.jinritemai.com/dashboard/servicehall/daren-profile?uid=sample-creator',
  category: '个护家清/个人护理',
  contentType: '直播',
  avgPrice: '36.19',
  settlement: '25万-50万',
  liveSettlement: '25万-50万',
  liveShare: '92.1%',
  liveSessions: '20',
  gpm: '100-500',
  period: '2026/11/05 至 2026/12/05',
  ...extra
});

test('parseRange preserves monetary intervals, Chinese units, and raw zero', () => {
  assert.deepEqual(parseRange('¥25万-50万'), { min: 250000, max: 500000 });
  assert.deepEqual(parseRange('￥2,500–5,000'), { min: 2500, max: 5000 });
  assert.deepEqual(parseRange('5,000-1万'), { min: 5000, max: 10000 });
  assert.deepEqual(parseRange('3-5万'), { min: 30000, max: 50000 });
  assert.deepEqual(parseRange('10w-100w'), { min: 100000, max: 1000000 });
  assert.deepEqual(parseRange('92.1%'), { min: 92.1, max: 92.1 });
  assert.deepEqual(parseRange(0), { min: 0, max: 0 });
});

test('parseRange distinguishes unknown, invalid, and explicitly open intervals', () => {
  for (const raw of [null, undefined, '-', '暂无', '***********', 'abc', -1, NaN, Infinity, '10万-5万']) {
    assert.equal(parseRange(raw), null, String(raw));
  }
  assert.deepEqual(parseRange('10万以上'), { min: 100000, max: Infinity });
  assert.deepEqual(parseRange('10万以下'), { min: 0, max: 100000 });
});

test('overflowing numbers are not treated as infinite observed performance', () => {
  assert.equal(parseRange('9'.repeat(400)), null);
  assert.equal(parseRange(`${'9'.repeat(400)}万以上`), null);
  assert.equal(parseRange(`1-${'9'.repeat(400)}`), null);
});

test('unconfigured conditions cannot produce a recommendation', () => {
  const result = scoreCreator(creator(), config({ configured: false }));
  assert.equal(result.grade, '待配置');
  assert.equal(result.eligible, null);
  assert.equal(result.score, null);
});

test('category matching never infers a child category from a broad parent', () => {
  const result = scoreCreator(creator({ category: '个护家清' }), config());
  assert.equal(result.grade, '不符合');
  assert.equal(result.eligible, false);
  assert.ok(result.hardFailures.some(x => x.includes('主推类目')));
});

test('an in-range live settlement passes without rewarding a bigger creator', () => {
  const settings = config({ minSettlement: 100000, maxSettlement: 1000000 });
  const result = scoreCreator(creator({ liveSettlement: '10万-100万' }), settings);
  const dimension = result.dimensions.find(x => x.key === 'settlement');
  assert.equal(dimension.score, 100);
  assert.equal(result.eligible, true);
  assert.equal(scoreCreator(creator({ liveSettlement: '200万' }), settings).grade, '不符合');
});

test('an interval crossing a hard threshold is unresolved rather than accepted', () => {
  const result = scoreCreator(creator({ liveSettlement: '5万-25万' }), config({ minSettlement: 100000 }));
  assert.equal(result.grade, '待核实');
  assert.equal(result.eligible, null);
  assert.equal(result.dimensions.find(x => x.key === 'settlement').score, null);
  assert.ok(result.missing.includes('直播结算范围'));
});

test('missing price samples remain unknown even if average price exists', () => {
  const result = scoreCreator(creator({ avgPrice: '99' }), config({ productPrice: 99, priceMin: 50, priceMax: 150 }));
  assert.equal(result.grade, '待核实');
  assert.equal(result.dimensions.find(x => x.key === 'price').score, null);
  assert.ok(result.missing.includes('商品价格带'));
});

test('a known failed threshold is separate from absent evidence', () => {
  const result = scoreCreator(creator({ liveSessions: '3' }), config({ minLiveSessions: 10 }));
  assert.equal(result.grade, '不符合');
  assert.equal(result.eligible, false);
  assert.equal(result.coverage, 100);
  assert.ok(result.hardFailures.some(x => x.includes('直播场次')));
});

test('sample price distribution preserves uncertain interval and does not use average', () => {
  const settings = config({ productPrice: 99, priceMin: 50, priceMax: 150 });
  const result = scoreCreator(creator({ observedProductPrices: ['¥99', '120', '20'] }), settings);
  assert.ok(Math.abs(result.dimensions.find(x => x.key === 'price').score - 200 / 3) < 0.00001);
  assert.match(result.dimensions.find(x => x.key === 'price').reason, /3 件商品价格中 2 件/);
  assert.equal(scoreCreator(creator({ observedProductPrices: ['40-60'] }), settings).dimensions.find(x => x.key === 'price').score, null);
});

test('out-of-range share cannot be trusted as full evidence', () => {
  const result = scoreCreator(creator({ liveShare: '120%' }), config({ minLiveShare: 50 }));
  assert.equal(result.grade, '待核实');
  assert.equal(result.dimensions.find(x => x.key === 'liveShare').score, null);
});

test('configuration rejects impossible numerical boundaries', () => {
  assert.throws(() => normalizeConfig(config({ priceMin: 100, priceMax: 50 })), /价格/);
  assert.throws(() => normalizeConfig(config({ minSettlement: -1 })), /数值/);
  assert.throws(() => normalizeConfig(config({ minLiveShare: 101 })), /占比/);
  assert.throws(() => normalizeConfig(config({ weights: { category: NaN } })), /权重/);
  assert.throws(() => normalizeConfig(config({ category: '，；\n' })), /类目/);
  assert.throws(() => normalizeConfig(config({ minSettlement: 1000000, maxSettlement: 100000 })), /直播结算/);
  assert.throws(() => normalizeConfig(config({ productPrice: 0 })), /售价/);
  assert.throws(() => normalizeConfig(config({ weights: Object.fromEntries(Object.keys(DEFAULT_CONFIG.weights).map(key => [key, 0])) })), /权重/);
  assert.throws(() => normalizeConfig(config({ weights: Object.fromEntries(Object.keys(DEFAULT_CONFIG.weights).map(k => [k, 0])) })), /权重/);
});

test('live settlement is read directly or explicitly derived, never confused with total sales', () => {
  assert.deepEqual(getLiveSettlement(creator({ liveSettlement: '10万-50万' })), { min: 100000, max: 500000, derived: false, raw: '10万-50万' });
  const derived = getLiveSettlement(creator({ liveSettlement: null, settlement: '25万-50万', liveShare: '80%' }));
  assert.deepEqual(derived, { min: 200000, max: 400000, derived: true, raw: '25万-50万 × 80%' });
  assert.equal(getLiveSettlement(creator({ liveSettlement: null, liveShare: null })), null);
  assert.equal(getLiveSettlement(creator({ liveSettlement: null, period: null })), null);
  const result = scoreCreator(creator({ liveSettlement: null, liveShare: null }), config({ minSettlement: 100000 }));
  assert.equal(result.grade, '待核实');
  assert.equal(result.dimensions.find(x => x.key === 'settlement').score, null);
});

test('live settlement intervals crossing the upper limit remain unresolved', () => {
  const result = scoreCreator(creator({ liveSettlement: '50万-150万' }), config({ minSettlement: 100000, maxSettlement: 1000000 }));
  assert.equal(result.grade, '待核实');
  assert.equal(result.eligible, null);
});

test('missing observation period prevents formal time-based grades', () => {
  const noPeriod = creator({ period: null });
  const result = scoreCreator(noPeriod, config({ minSettlement: 100000 }));
  assert.equal(result.grade, '待核实');
  assert.equal(result.eligible, null);
  assert.ok(result.missing.includes('带货统计周期'));
  const priceBandOnly = scoreCreator(noPeriod, config({ priceMin: 20, priceMax: 60 }));
  assert.equal(priceBandOnly.grade, '待核实');
});

test('target price compares actual product prices in chosen band', () => {
  const settings = config({ productPrice: 99, priceMin: 50, priceMax: 150 });
  const result = scoreCreator(creator({ avgPrice: '500', observedProductPrices: ['80', '120', '180'] }), settings);
  assert.equal(result.eligible, true);
  assert.ok(Math.abs(result.dimensions.find(x => x.key === 'price').score - 200 / 3) < 0.00001);
});

test('skincare sample scores describe observed samples without fabricating history', () => {
  const settings = config({ weights: { ...config().weights, skincare: 25 } });
  const observed = scoreCreator(creator({ productSampleSize: 10, skincareHits: 4, productTotal: 100 }), settings);
  const dimension = observed.dimensions.find(x => x.key === 'skincare');
  assert.equal(dimension.score, 40);
  assert.match(dimension.reason, /当前可见样本/);
  assert.equal(scoreCreator(creator({ productSampleSize: 10 }), settings).grade, '待核实');
  assert.equal(scoreCreator(creator({ productSampleSize: 10, skincareHits: 11 }), settings).grade, '待核实');
});

test('live scene benchmarks work without peer comparisons and remain soft references', () => {
  const settings = config({ weights: { ...config().weights, scene: 30 } });
  const row = creator({ sceneVerifiedLive: true, scenePeriod: '2026/11/05 至 2026/12/05', scene: { avgOnline: '200', avgWatchDuration: '5分' } });
  assert.equal(scoreCreator(row, settings).dimensions.find(x => x.key === 'scene').score, 70);
  row.scene = { avgOnline: '400', avgWatchDuration: '10分' };
  assert.equal(scoreCreator(row, settings).dimensions.find(x => x.key === 'scene').score, 100);
  row.scene.avgWatchDuration = null;
  assert.equal(scoreCreator(row, settings).dimensions.find(x => x.key === 'scene').score, null);
  row.scene.avgWatchDuration = '5分'; row.sceneVerifiedLive = false;
  assert.equal(scoreCreator(row, settings).dimensions.find(x => x.key === 'scene').score, null);
});

test('only explicitly scoped per-live product sales count toward 250 benchmark', () => {
  const settings = config({ weights: { ...config().weights, liveProductSales: 20 } });
  const row = creator({ liveProductSales: ['250-500', '0-250'] });
  assert.equal(scoreCreator(row, settings).dimensions.find(x => x.key === 'liveProductSales').score, null);
  row.liveProductSalesScope = 'single-live-product';
  row.liveProductSales = ['250-500', '100-200'];
  assert.equal(scoreCreator(row, settings).dimensions.find(x => x.key === 'liveProductSales').score, 49);
  row.liveProductSales = ['100-300'];
  assert.equal(scoreCreator(row, settings).dimensions.find(x => x.key === 'liveProductSales').score, null);
});

test('legacy config upgrades its pricing and scoring defaults', () => {
  const value = normalizeConfig({ version: 1, category: '个护家清', configured: true, weights: { scene: 30 } });
  assert.equal(value.version, 2);
  assert.equal(value.priceMin, 50);
  assert.equal(value.priceMax, 150);
  assert.equal(value.weights.liveProductSales, 20);
});

test('profile URLs are constrained to the expected host, path, and identity', () => {
  const path = '/dashboard/servicehall/daren-profile';
  assert.equal(safeProfileUrl(`https://buyin.jinritemai.com${path}?uid=abc&log_id=tracking`), `https://buyin.jinritemai.com${path}?uid=abc`);
  for (const url of [
    `http://buyin.jinritemai.com${path}?uid=abc`,
    `https://evil.test${path}?uid=abc`,
    `https://buyin.jinritemai.com.evil.test${path}?uid=abc`,
    `https://buyin.jinritemai.com${path}`,
    'javascript:alert(1)'
  ]) assert.equal(safeProfileUrl(url), null, url);
});

test('imports derive identity from the approved URL and discard executable extra fields', () => {
  const safe = sanitizeCreator(creator({ id: 'wrong', onclick: 'alert(1)', score: 100, grade: 'S' }));
  assert.equal(safe.id, 'sample-creator');
  assert.equal(safe.onclick, undefined);
  assert.equal(safe.score, undefined);
  assert.equal(safe.grade, undefined);
  assert.equal(sanitizeCreator({ name: '无合法主页', profileUrl: 'https://evil.test/' }), null);
});

test('relative periods require observation dates and do not match on different days', () => {
  const one = { period: '近30天', capturedAt: '2026-12-05T08:00:00Z' };
  assert.equal(sameObservationPeriod(one, { ...one }), true);
  assert.equal(sameObservationPeriod(one, { ...one, capturedAt: '2026-12-06T08:00:00Z' }), false);
  assert.equal(sameObservationPeriod({ period: '近30天' }, { period: '近30天' }), false);
});

test('invalid conversion percentages and clock durations cannot gain scene points', () => {
  const settings = config({ weights: { ...DEFAULT_CONFIG.weights, skincare: 0, scene: 30 } });
  const peers = [1, 2, 3].map(n => creator({ id: `bad-scene-${n}`, scenePeriod: '2026/11/05 至 2026/12/05', scene: { avgOnline: String(n * 100), avgWatchDuration: '1:99', conversionRate: '120%' } }));
  const result = scoreCreator(peers[2], settings, peers);
  assert.equal(result.dimensions.find(d => d.key === 'scene').score, null);
});
