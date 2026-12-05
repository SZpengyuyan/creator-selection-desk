const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const code = readFileSync(join(__dirname, '../collector.js'), 'utf8');

function virtualListFixture({ revealNew = false, startAtBottom = false, ambiguous = false, noRows = false } = {}) {
  let clock = 0, listener, calls = 0;
  const scroller = {
    isConnected: true,
    clientHeight: 200,
    scrollHeight: startAtBottom ? 400 : 5000,
    scrollTop: startAtBottom ? 200 : 0,
    parentElement: null,
    scrollBy(options) { calls++; this.scrollTop = Math.min(this.scrollHeight - this.clientHeight, this.scrollTop + options.top); },
  };
  const tbody = { parentElement: scroller };
  const row = uid => ({
    isConnected: true, className: 'aurora-table-row',
    getClientRects: () => [{}],
    getAttribute: key => key === 'data-row-key' ? uid : null,
    closest: selector => selector === 'tbody' ? tbody : null,
  });
  const pageControl = () => ({
    isConnected: true, className: 'pagination-next',
    getClientRects: () => [{}],
    closest(selector) { return selector === '[role="dialog"]' ? null : this; },
  });
  const context = {
    URL,
    Date: class extends Date { static now() { return clock; } },
    setTimeout(callback, ms) { clock += ms; queueMicrotask(callback); },
    getComputedStyle: element => ({ display: 'block', visibility: 'visible', overflowY: element === scroller ? 'auto' : 'visible' }),
    location: { hostname: 'buyin.jinritemai.com', protocol: 'https:', pathname: '/dashboard/servicehall/daren-square', origin: 'https://buyin.jinritemai.com' },
    document: {
      body: { innerText: '正常达人广场页面' },
      scrollingElement: scroller,
      querySelectorAll(selector) {
        if (selector === 'tbody tr[data-row-key]') return noRows ? [] : [row(revealNew && calls ? 'v2_second' : 'v2_first')];
        if (selector.includes('pagination-next')) return ambiguous ? [pageControl(), pageControl()] : [];
        return [];
      },
    },
    chrome: { runtime: { onMessage: { addListener(callback) { listener = callback; } } } },
    CreatorParser: { safeProfileUrl(value) { const parsed = new URL(value); return parsed.searchParams.get('uid') ? value : null; } },
  };
  vm.runInNewContext(code, context);
  return {
    next: () => new Promise(resolve => listener({ type: 'CREATOR_SCAN_V3_NEXT' }, {}, resolve)),
    getCalls: () => calls,
    getOffset: () => scroller.scrollTop,
  };
}

test('virtual-list advancement uses a small viewport step and detects a new rendered identity', async () => {
  const fixture = virtualListFixture({ revealNew: true });
  const response = await fixture.next();
  assert.equal(response.ok, true);
  assert.equal(response.advanced, true);
  assert.equal(fixture.getCalls(), 1);
  assert.equal(fixture.getOffset(), 160);
});

test('virtual-list advancement ends only after waiting at the visible bottom', async () => {
  const fixture = virtualListFixture({ startAtBottom: true });
  const response = await fixture.next();
  assert.equal(response.advanced, false);
  assert.equal(response.end, true);
  assert.equal(fixture.getCalls(), 1);
});

test('unchanged virtual rows are bounded to three steps and report an uncertain stop', async () => {
  const fixture = virtualListFixture();
  const response = await fixture.next();
  assert.equal(response.advanced, false);
  assert.equal(response.end, false);
  assert.equal(fixture.getCalls(), 3);
  assert.match(response.reason, /无法确认列表已结束/);
});

test('multiple pagination regions never trigger virtual scrolling', async () => {
  const fixture = virtualListFixture({ ambiguous: true });
  const response = await fixture.next();
  assert.equal(response.advanced, false);
  assert.equal(fixture.getCalls(), 0);
  assert.match(response.reason, /多个分页区域/);
});

test('an unidentified table does not cause arbitrary document scrolling', async () => {
  const fixture = virtualListFixture({ noRows: true });
  const response = await fixture.next();
  assert.equal(response.advanced, false);
  assert.equal(fixture.getCalls(), 0);
  assert.match(response.reason, /未识别到达人数据行/);
});
