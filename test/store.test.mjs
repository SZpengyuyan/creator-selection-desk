import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeCreator } from '../lib/store.js';

const base = { name: '测试达人', profileUrl: 'https://buyin.jinritemai.com/dashboard/servicehall/daren-profile?uid=v2_test' };

test('product observations retain only explicit single-live sales and valid prices', () => {
  const valid = sanitizeCreator({ ...base, liveProductSalesScope: 'single-live-product', liveProductSales: ['250-500', '未知'], observedProductPrices: ['¥99', 'unknown'] });
  assert.deepEqual(valid.liveProductSales, ['250-500']);
  assert.equal(valid.liveProductSalesScope, 'single-live-product');
  assert.deepEqual(valid.observedProductPrices, ['¥99']);
  const unverified = sanitizeCreator({ ...base, liveProductSalesScope: 'monthly', liveProductSales: ['250-500'], observedProductPrices: [] });
  assert.equal(unverified.liveProductSales, undefined);
  assert.equal(unverified.observedProductPrices, undefined);
});

test('storage keeps visible wechat strings, numeric search IDs and valid capture time', () => {
  for (const wechat of ['wxid_abc123456', '12345678901', 'Business_99', 'abc-123']) {
    const row = sanitizeCreator({ ...base, wechat: ` ${wechat} `, wechatStatus: 'collected', wechatCapturedAt: '2026-12-06T01:02:03.000Z' });
    assert.equal(row.wechat, wechat);
    assert.equal(row.wechatStatus, 'collected');
    assert.equal(row.wechatCapturedAt, '2026-12-06T01:02:03.000Z');
  }
});

test('storage cannot turn a mask, unavailable message or invalid input into an account', () => {
  for (const wechat of ['***********', 'wxid_****', '暂无', '<script>alert(1)</script>', 'abc', 'a'.repeat(33), '______', 13800138000]) {
    const row = sanitizeCreator({ ...base, wechat, wechatStatus: 'collected', wechatCapturedAt: '2026-12-06T01:02:03.000Z' });
    assert.equal(row.wechat, undefined);
    assert.notEqual(row.wechatStatus, 'collected');
    assert.equal(row.wechatCapturedAt, undefined);
  }
});

test('storage keeps non-visible statuses but rejects unknown status and invalid capture time', () => {
  for (const wechatStatus of ['masked', 'unavailable', 'not_collected', 'restricted']) {
    const row = sanitizeCreator({ ...base, wechat: null, wechatStatus });
    assert.equal(row.wechatStatus, wechatStatus);
    assert.equal(row.wechat, undefined);
  }
  assert.equal(sanitizeCreator({ ...base, wechatStatus: 'magic_revealed' }).wechatStatus, 'not_collected');
  const badTime = sanitizeCreator({ ...base, wechat: 'abc123', wechatCapturedAt: 'not-a-date' });
  assert.equal(badTime.wechat, 'abc123');
  assert.equal(badTime.wechatCapturedAt, undefined);
});

test('legacy and list-only records do not fabricate new contact fields', () => {
  const row = sanitizeCreator(base);
  assert.equal(Object.hasOwn(row, 'wechat'), false);
  assert.equal(Object.hasOwn(row, 'wechatStatus'), false);
  assert.equal(Object.hasOwn(row, 'wechatCapturedAt'), false);
});
