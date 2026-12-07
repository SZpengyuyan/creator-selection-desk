const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const code = readFileSync(join(__dirname, '../collector.js'), 'utf8');
const target = '个护家清/个人护理';

function fixture(concurrentCategory = null) {
  let clock = 0, selected = '', open = false, itemClicks = 0, checks = 0, listener;
  const visible = { isConnected: true, getClientRects: () => [{}] };
  const item = { ...visible, innerText: '个人护理', click() {
    itemClicks++;
    selected = selected === target ? '' : target;
  } };
  const menu = { ...visible, querySelectorAll: () => [item] };
  const button = { ...visible, innerText: '个护家清', click() { open = true; } };
  const row = id => ({ ...visible, innerText: id, getAttribute: key => key === 'data-row-key' ? id : null });
  const oldRow = row('before-category'), newRow = row('after-category');
  const context = {
    URL,
    Date: class extends Date { static now() { return clock; } },
    setTimeout(fn, ms) { clock += ms; queueMicrotask(fn); },
    KeyboardEvent: class {},
    location: { hostname: 'buyin.jinritemai.com', protocol: 'https:', pathname: '/dashboard/servicehall/daren-square' },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    CreatorParser: { safeProfileUrl: value => value },
    chrome: {
      runtime: { onMessage: { addListener(fn) { listener = fn; } } },
      storage: { local: { async get() {
        checks++;
        // The fourth active-run check follows opening and reading the menu.
        // Simulate a source-page change during that asynchronous boundary.
        if (checks === 4 && concurrentCategory !== null) selected = concurrentCategory;
        return { scan: { runId: 'category-run', status: 'running' } };
      } } }
    },
    document: {
      get body() { return { innerText: `已筛选\n${selected ? `主推类目：${selected}\n` : ''}重置筛选` }; },
      querySelectorAll(selector) {
        if (selector === 'button') return [button];
        if (selector === '[role="menu"]') return open ? [menu] : [];
        if (selector === 'tbody tr[data-row-key]') return [selected ? newRow : oldRow];
        return [];
      },
      dispatchEvent() { open = false; }
    }
  };
  vm.runInNewContext(code, context);
  return {
    apply: () => new Promise(resolve => listener({ type: 'CREATOR_FILTER_APPLY', runId: 'category-run', filters: [{ key: '主推类目', values: [target] }] }, {}, resolve)),
    get selected() { return selected; },
    get itemClicks() { return itemClicks; },
    get open() { return open; }
  };
}

test('personal care still applies when the source category remains empty until the click', async () => {
  const page = fixture();
  assert.equal((await page.apply()).ok, true);
  assert.equal(page.selected, target);
  assert.equal(page.itemClicks, 1);
  assert.equal(page.open, false);
});

test('a category added while the menu is opening cannot be replaced by the personal care preset', async () => {
  const page = fixture('美妆/面部护肤');
  const result = await page.apply();
  assert.equal(result.ok, false);
  assert.match(result.error, /主推类目已变化/);
  assert.equal(page.selected, '美妆/面部护肤');
  assert.equal(page.itemClicks, 0);
  assert.equal(page.open, false);
  assert.equal((await page.apply()).ok, false);
  assert.equal(page.itemClicks, 0);
});

test('a concurrently selected personal care category is not toggled off and can be retried', async () => {
  const page = fixture(target);
  const result = await page.apply();
  assert.equal(result.ok, false);
  assert.match(result.error, /重新读取筛选项后重试/);
  assert.equal(page.selected, target);
  assert.equal(page.itemClicks, 0);
  assert.equal(page.open, false);
  assert.equal((await page.apply()).ok, true);
  assert.equal(page.itemClicks, 0);
});
