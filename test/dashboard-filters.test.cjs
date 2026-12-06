const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

// Run the dashboard's actual functions without starting the whole application.
const source = readFileSync(join(__dirname, '../dashboard.js'), 'utf8');
const code = source.slice(0, source.indexOf('completeBusinessFields(); buildWeightFields();'))
  .replace(/^import .*;\r?$/gm, '');

function node(tagName = '') {
  return {
    tagName, children: [], textContent: '', value: '', disabled: false,
    classList: { toggle() {} },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener() {}
  };
}

function fixture() {
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, node());
    return nodes.get(id);
  };
  get('source-tab').value = '1';
  const requests = [];
  const context = vm.createContext({
    structuredClone, DEFAULT_CONFIG: {}, runtimeAvailable: () => true,
    safeProfileUrl: url => /^https:\/\/buyin\.jinritemai\.com\/dashboard\/servicehall\/daren-profile\?uid=/.test(url) ? url : null,
    document: { getElementById: get, createElement: node, createTextNode: value => ({ textContent: value }) },
    chrome: { runtime: { sendMessage(message) {
      return new Promise((resolve, reject) => requests.push({ message, resolve, reject }));
    } } }
  });
  vm.runInContext(code + `
    globalThis.api = {
      discover: discoverPlatformFilters,
      render: renderScan,
      applyScanFilters,
      setSourceTabs: tabs => { sourceTabs = new Map(tabs.map(tab => [tab.id, tab])); },
      state: () => platformFilterState,
      setScan: scan => { state.scan = scan; renderScan(); }
    };`, context);
  return { ...context.api, get, requests };
}

function response(values) {
  return {
    ok: true,
    groups: [{ key: '内容类型', label: '内容类型', options: values.map(value => ({ label: value, value })) }],
    selected: [{ key: '内容类型', values }]
  };
}

function selected(page, key = '内容类型') { return [...(page.state().selected.get(key) || [])]; }
function visibleText(element) { return [element.textContent, ...(element.children || []).map(visibleText)].join(''); }

test('an older discovery success cannot overwrite a newer result on the same source tab', async () => {
  const page = fixture();
  const older = page.discover(), newer = page.discover();
  page.requests[1].resolve(response(['时尚']));
  await newer;
  page.requests[0].resolve(response(['生活家居']));
  await older;
  assert.deepEqual(selected(page), ['时尚']);
  assert.match(visibleText(page.get('platform-filter-options')), /时尚/);
  assert.doesNotMatch(visibleText(page.get('platform-filter-options')), /生活家居/);
  assert.equal(page.get('start-scan').disabled, false);
});

test('an old response remains stale after switching source tabs away and back', async () => {
  const page = fixture();
  const original = page.discover();
  page.get('source-tab').value = '2';
  const other = page.discover();
  page.get('source-tab').value = '1';
  const latest = page.discover();
  page.requests[2].resolve(response(['时尚']));
  await latest;
  page.requests[1].resolve(response(['医疗健康']));
  page.requests[0].resolve(response(['生活家居']));
  await Promise.all([original, other]);
  assert.deepEqual(selected(page), ['时尚']);
  assert.equal(page.state().tabId, 1);
});

test('stale failures cannot replace newer options or alter their ready state', async () => {
  for (const reject of [false, true]) {
    const page = fixture();
    const older = page.discover(), newer = page.discover();
    page.requests[1].resolve(response(['时尚']));
    await newer;
    if (reject) page.requests[0].reject(new Error('过期网络错误'));
    else page.requests[0].resolve({ ok: false, error: '过期读取错误' });
    await older;
    assert.deepEqual(selected(page), ['时尚']);
    assert.equal(page.state().ready, true);
    assert.doesNotMatch(visibleText(page.get('platform-filter-options')), /失败|错误/);
  }
});

test('separate chips in one filter group are merged without dropping or duplicating values', async () => {
  const page = fixture();
  const reading = page.discover();
  const result = response(['时尚', '生活家居']);
  result.selected = [
    { key: '内容类型', values: ['时尚'] },
    { key: '主推类目', values: ['个护家清/个人护理'] },
    { key: '内容类型', values: ['生活家居', '时尚'] }
  ];
  page.requests[0].resolve(result);
  await reading;
  assert.deepEqual(selected(page), ['时尚', '生活家居']);
  assert.deepEqual(selected(page, '主推类目'), ['个护家清/个人护理']);
  const checkboxes = page.get('platform-filter-options').children[0].children[1].children.map(label => label.children[0]);
  assert.ok(checkboxes.every(box => box.checked));
});

test('discovery disables start and refresh until the current request settles', async () => {
  const page = fixture();
  const older = page.discover(), newer = page.discover();
  assert.equal(page.get('start-scan').disabled, true);
  assert.equal(page.get('refresh-tabs').disabled, true);
  assert.equal(page.get('source-tab').disabled, false);
  page.requests[0].resolve(response(['生活家居']));
  await older;
  assert.equal(page.state().loading, true);
  assert.equal(page.get('start-scan').disabled, true);
  assert.equal(page.get('refresh-tabs').disabled, true);
  page.requests[1].resolve(response(['时尚']));
  await newer;
  assert.equal(page.state().loading, false);
  assert.equal(page.get('start-scan').disabled, false);
  assert.equal(page.get('refresh-tabs').disabled, false);
  page.setScan({ status: 'running' });
  assert.equal(page.get('start-scan').disabled, true);
  assert.equal(page.get('refresh-tabs').disabled, true);
});

test('a current discovery failure keeps scanning disabled and permits retry', async () => {
  const page = fixture();
  const reading = page.discover();
  page.requests[0].reject(new Error('当前页面未加载'));
  await reading;
  assert.equal(page.state().ready, false);
  assert.equal(page.state().loading, false);
  assert.equal(page.get('start-scan').disabled, true);
  assert.equal(page.get('refresh-tabs').disabled, false);
  assert.match(visibleText(page.get('platform-filter-options')), /当前页面未加载/);
});

test('a creator profile can be scanned directly without discovering or applying square filters', async () => {
  const page = fixture();
  page.setSourceTabs([{ id: 1, url: 'https://buyin.jinritemai.com/dashboard/servicehall/daren-profile?uid=123' }]);
  await page.discover();
  assert.equal(page.requests.length, 0);
  assert.equal(page.state().ready, true);
  assert.equal(page.get('start-scan').disabled, false);
  assert.match(visibleText(page.get('platform-filter-options')), /单个达人主页/);
  const options = { tabId: 1 };
  page.applyScanFilters(options);
  assert.equal('platformFilters' in options, false);
  assert.throws(() => page.applyScanFilters({ tabId: 2 }), /选择来源页面/);
});

test('switching from a pending square discovery to a profile ignores the old result', async () => {
  const page = fixture();
  page.setSourceTabs([{ id: 2, url: 'https://buyin.jinritemai.com/dashboard/servicehall/daren-profile?uid=123' }]);
  const pending = page.discover();
  page.get('source-tab').value = '2';
  await page.discover();
  page.requests[0].resolve(response(['时尚']));
  await pending;
  assert.equal(page.state().profile, true);
  assert.equal(page.state().tabId, 2);
  assert.equal(page.get('start-scan').disabled, false);
});
