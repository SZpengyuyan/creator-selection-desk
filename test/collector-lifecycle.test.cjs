const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const code = fs.readFileSync(path.join(__dirname, '../collector.js'), 'utf8');

test('collector reconnects after an extension reload without duplicating live listeners', () => {
  const listeners = new Set();
  const context = vm.createContext({
    location: { hostname: 'buyin.jinritemai.com', protocol: 'https:' },
    CreatorParser: {},
    chrome: { runtime: { onMessage: { hasListener: fn => listeners.has(fn), addListener: fn => listeners.add(fn) } } },
    setTimeout
  });
  vm.runInContext(code, context);
  assert.equal(listeners.size, 1);
  vm.runInContext(code, context);
  assert.equal(listeners.size, 1);
  listeners.clear();
  vm.runInContext(code, context);
  assert.equal(listeners.size, 1);
});

test('collector cannot attach on another site', () => {
  let attached = false;
  vm.runInNewContext(code, { location: { hostname: 'example.com', protocol: 'https:' }, chrome: { runtime: { onMessage: { addListener: () => { attached = true; } } } } });
  assert.equal(attached, false);
});

function taskFixture({ holdApplication = false } = {}) {
  let listener, menuReady = false, opened = false;
  let releaseApplication;
  const applicationGate = holdApplication ? new Promise(resolve => { releaseApplication = resolve; }) : Promise.resolve();
  const timers = [], notifications = [];
  const button = { isConnected: true, innerText: '结算总额', getClientRects: () => [{}], getAttribute: key => key === 'aria-controls' ? 'settlement-menu' : key === 'aria-expanded' ? String(opened) : null, click() { opened = !opened; } };
  const option = { isConnected: true, innerText: '10w-100w', getClientRects: () => [{}], getAttribute: () => null };
  const menu = { id: 'settlement-menu', isConnected: true, getClientRects: () => opened ? [{}] : [], querySelectorAll: () => menuReady ? [option] : [] };
  const context = vm.createContext({
    URL, Date, KeyboardEvent: class {},
    location: { hostname: 'buyin.jinritemai.com', protocol: 'https:', pathname: '/dashboard/servicehall/daren-square' },
    CreatorParser: {},
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    setTimeout(callback) { timers.push(callback); },
    document: {
      body: { innerText: '已筛选\n重置筛选' }, activeElement: null, dispatchEvent() {},
      querySelectorAll(selector) { return selector === 'button' ? [button] : selector === '[role="listbox"]' ? [menu] : selector === '[role="option"]' && opened && menuReady ? [option] : []; }
    },
    chrome: {
      storage: { local: { async get() { await applicationGate; return { scan: { runId: 'run-1', status: 'running' } }; } } },
      runtime: {
        onMessage: { addListener(fn) { listener = fn; } },
        sendMessage(message) { notifications.push(message); return new Promise(() => {}); }
      }
    }
  });
  vm.runInContext(code, context);
  return {
    notifications,
    dispatch(message) { return new Promise(resolve => listener(message, {}, resolve)); },
    finishMenuRead() { menuReady = true; assert.equal(timers.length, 1); timers.shift()(); },
    finishApplication() { releaseApplication(); }
  };
}

test('a cancelled run cannot be restarted by a delayed START message', async () => {
  const page = taskFixture();
  await page.dispatch({ type: 'CREATOR_SCAN_V3_STOP', runId: 'run-1' });
  const started = await page.dispatch({ type: 'CREATOR_SCAN_V3_START', runId: 'run-1' });
  assert.equal(started.ok, false);
  assert.match(started.error, /已停止/);
  assert.equal(page.notifications.length, 0);
});

test('filter discovery excludes another discovery, filter application, and START', async () => {
  const page = taskFixture();
  const discovery = page.dispatch({ type: 'CREATOR_FILTER_DISCOVER' });
  for (const message of [
    { type: 'CREATOR_FILTER_DISCOVER' },
    { type: 'CREATOR_FILTER_APPLY', runId: 'run-1', filters: [] },
    { type: 'CREATOR_SCAN_V3_START', runId: 'run-1' }
  ]) assert.equal((await page.dispatch(message)).ok, false);
  assert.equal(page.notifications.length, 0);
  page.finishMenuRead();
  assert.equal((await discovery).ok, true);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await page.dispatch({ type: 'CREATOR_SCAN_V3_START', runId: 'run-1' })).ok, true);
  assert.equal(page.notifications.length, 1);
  await page.dispatch({ type: 'CREATOR_SCAN_V3_STOP', runId: 'run-1' });
});

test('active scanning prevents discovery from opening filter menus', async () => {
  const page = taskFixture();
  assert.equal((await page.dispatch({ type: 'CREATOR_SCAN_V3_START', runId: 'run-1' })).ok, true);
  const discovery = await page.dispatch({ type: 'CREATOR_FILTER_DISCOVER' });
  assert.equal(discovery.ok, false);
  assert.match(discovery.error, /扫描/);
  await page.dispatch({ type: 'CREATOR_SCAN_V3_STOP', runId: 'run-1' });
});

test('filter application prevents discovery and START until it finishes', async () => {
  const page = taskFixture({ holdApplication: true });
  const applying = page.dispatch({ type: 'CREATOR_FILTER_APPLY', runId: 'run-1', filters: [] });
  const discovery = await page.dispatch({ type: 'CREATOR_FILTER_DISCOVER' });
  assert.equal(discovery.ok, false);
  const started = await page.dispatch({ type: 'CREATOR_SCAN_V3_START', runId: 'run-1' });
  assert.equal(started.ok, false);
  page.finishApplication();
  assert.equal((await applying).ok, true);
  assert.equal(page.notifications.length, 0);
});
