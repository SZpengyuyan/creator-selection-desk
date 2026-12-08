import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';

// Exercise the actual MV3 message listener with deterministic in-memory Chrome
// APIs. No browser profile, login state, or external website is touched.
if (!globalThis.crypto) globalThis.crypto = webcrypto;
const EXTENSION_ID = 'creator-desk-test';
const ROOT = `chrome-extension://${EXTENSION_ID}/`;
const ORIGIN = 'https://buyin.jinritemai.com';
const profile = uid => `${ORIGIN}/dashboard/servicehall/daren-profile?uid=${uid}`;
const dashboardSender = { id: EXTENSION_ID, url: `${ROOT}dashboard.html` };
const sourceSender = { id: EXTENSION_ID, url: `${ORIGIN}/dashboard/servicehall/daren-square`, tab: { id: 1 } };
const clone = value => value === undefined ? undefined : structuredClone(value);
const deferred = () => {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
};
const event = () => {
  const listeners = [];
  return { listeners, addListener(listener) { listeners.push(listener); }, removeListener(listener) { const index = listeners.indexOf(listener); if (index !== -1) listeners.splice(index, 1); } };
};

let db = {}, tabs = new Map(), nextTabId = 10, sendToTab, createAlarm, writes = [];
const focusedWindows = [];
const alarms = new Map();
const onMessage = event(), onUpdated = event(), onRemoved = event(), onAlarm = event();
globalThis.chrome = {
  runtime: { id: EXTENSION_ID, getURL: path => `${ROOT}${path}`, onMessage },
  storage: {
    local: {
      async get(keys) {
        if (!keys) return clone(db);
        if (typeof keys === 'string') return { [keys]: clone(db[keys]) };
        if (Array.isArray(keys)) return Object.fromEntries(keys.map(key => [key, clone(db[key])]).filter(([, value]) => value !== undefined));
        return Object.fromEntries(Object.entries(keys).map(([key, fallback]) => [key, clone(db[key] ?? fallback)]));
      },
      async set(patch) { writes.push(clone(patch)); Object.assign(db, clone(patch)); }
    }
  },
  tabs: {
    onUpdated,
    onRemoved,
    async get(id) { if (!tabs.has(id)) throw new Error('No tab'); return clone(tabs.get(id)); },
    async query() { return clone([...tabs.values()]); },
    async create(options) { const tab = { id: nextTabId++, url: options.url, status: 'complete', active: options.active }; tabs.set(tab.id, tab); return clone(tab); },
    async update(id, patch) { if (!tabs.has(id)) throw new Error('No tab'); Object.assign(tabs.get(id), clone(patch)); return clone(tabs.get(id)); },
    async remove(id) { tabs.delete(id); },
    async sendMessage(tabId, message) { return sendToTab(tabId, clone(message)); }
  },
  windows: { async update(id, patch) { focusedWindows.push({ id, ...clone(patch) }); return { id, ...clone(patch) }; } },
  scripting: { async executeScript() { return []; } },
  alarms: {
    onAlarm,
    async create(name, options) { alarms.set(name, clone(options)); await createAlarm(name, options); },
    async clear(name) { return alarms.delete(name); }
  },
  action: { onClicked: event() }
};
await import('../background.js');
assert.equal(onMessage.listeners.length, 1, 'install exactly one service-worker message listener');

function reset() {
  db = { creators: [], scan: { status: 'idle' } };
  writes = [];
  focusedWindows.length = 0;
  tabs = new Map([[1, { id: 1, url: profile('sample'), status: 'complete' }]]);
  nextTabId = 10;
  alarms.clear();
  sendToTab = async () => ({ ok: true });
  createAlarm = async () => {};
}
function dispatch(message, sender = dashboardSender) {
  return new Promise((resolve, reject) => {
    try {
      const keepOpen = onMessage.listeners[0](clone(message), clone(sender), resolve);
      if (keepOpen !== true) resolve(undefined);
    } catch (error) { reject(error); }
  });
}
function person(extra = {}) {
  return { id: 'sample', name: '测试达人', profileUrl: profile('sample'), category: '个护家清', capturedAt: '2026-12-05T08:00:00.000Z', wechat: 'wx_test_123', wechatStatus: 'collected', ...extra };
}
const importRows = creators => dispatch({ type: 'CREATOR_IMPORT', creators });

test('background state, period, and sender invariants', { timeout: 10000 }, async t => {
  await t.test('only creators with a valid WeChat are kept and the library cleanup also removes orphaned AI results', async () => {
    reset();
    db.creators = [person({ wechat: null, wechatStatus: 'not_collected' }), person({ id: 'with-contact', profileUrl: profile('with-contact'), wechat: 'wx_valid_123' })];
    db.aiEvaluations = { sample: { fitScore: 90 }, 'with-contact': { fitScore: 80 }, orphan: { fitScore: 50 } };
    const cleanup = await dispatch({ type: 'CREATOR_PRUNE_NO_WECHAT' });
    assert.equal(cleanup.ok, true);
    assert.equal(cleanup.removed, 1);
    assert.deepEqual(db.creators.map(creator => creator.id), ['with-contact']);
    assert.deepEqual(Object.keys(db.aiEvaluations), ['with-contact']);
    const imported = await importRows([person({ id: 'missing-contact', profileUrl: profile('missing-contact'), wechat: null, wechatStatus: 'not_collected' })]);
    assert.equal(imported.accepted, 0);
    assert.deepEqual(db.creators.map(creator => creator.id), ['with-contact']);
  });

  await t.test('list discoveries without WeChat stay in the detail queue and are not saved to the library', async () => {
    reset();
    tabs.set(1, { id: 1, url: sourceSender.url, status: 'complete' });
    db.scan = { status: 'running', runId: 'wechat-run', tabId: 1, maxCreators: 30, queue: [], discovered: 0 };
    const response = await dispatch({ type: 'CREATOR_BATCH', runId: 'wechat-run', page: 1, creators: [person({ wechat: null, wechatStatus: 'not_collected' })] }, sourceSender);
    assert.equal(response.ok, true);
    assert.deepEqual(db.creators, []);
    assert.equal(db.scan.queue.length, 1, 'the pending entry remains available for the detail reader to check its WeChat');
    db.scan.details = false;
    await dispatch({ type: 'CREATOR_SCAN_PROGRESS', runId: 'wechat-run', patch: { status: 'completed', pages: 1 } }, sourceSender);
    assert.equal(db.scan.queue.length, 0);
    assert.equal(db.scan.skippedUnverified, 1);
    assert.match(db.scan.message, /没有核实微信号，未保存到达人库/);
    assert.deepEqual(db.creators, []);
  });

  await t.test('a detailed profile without a valid WeChat is counted as skipped and never saved', async () => {
    reset();
    const pending = person({ wechat: null, wechatStatus: 'not_collected' });
    tabs.set(10, { id: 10, url: profile('sample'), status: 'complete' });
    db.scan = { runId: 'detail-wechat-run', tabId: 1, detailTabId: 10, status: 'enriching', processing: false, queue: [pending], enriched: 0, skippedNoWechat: 0 };
    sendToTab = async (_tabId, message) => message.type === 'CREATOR_EXTRACT_V3_PROFILE' ? { ok: true, creator: pending } : { ok: true };
    onUpdated.listeners[0](10, { status: 'complete' });
    for (let attempt = 0; attempt < 50 && db.scan.queue.length; attempt++) await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(db.creators.length, 0);
    assert.equal(db.scan.queue.length, 0);
    assert.equal(db.scan.enriched, 1);
    assert.equal(db.scan.skippedNoWechat, 1);
    assert.match(db.scan.message, /没有读取到有效微信号/);
  });

  await t.test('contact survives a new statistics period and a later masked page', async () => {
    reset();
    const captured = '2026-12-05T08:00:00.000Z';
    await importRows([person({ period: '近30天', wechat: 'wx_test_123', wechatCapturedAt: captured, evidence: { wechat: '平台微信字段实际显示' } })]);
    await importRows([person({ period: '近7天' })]);
    assert.equal(db.creators[0].wechat, 'wx_test_123');
    assert.equal(db.creators[0].wechatCapturedAt, captured);
    await importRows([person({ period: '近7天', wechat: null, wechatStatus: 'masked', evidence: { wechat: '当前页面未展开' } })]);
    assert.equal(db.creators[0].wechatStatus, 'collected');
    assert.equal(db.creators[0].evidence.wechat, '平台微信字段实际显示');
    await importRows([person({ period: '近7天', wechat: 'wx_updated_123', wechatCapturedAt: '2026-12-06T01:00:00.000Z' })]);
    assert.equal(db.creators[0].wechat, 'wx_updated_123');
    assert.equal(db.creators[0].wechatCapturedAt, '2026-12-06T01:00:00.000Z');
  });

  await t.test('a stopped profile scan ignores an extract result arriving afterwards', async () => {
    reset();
    const entered = deferred(), extraction = deferred();
    sendToTab = async (_tabId, message) => {
      if (message.type === 'CREATOR_EXTRACT_V3_PROFILE') { entered.resolve(); return extraction.promise; }
      return { ok: true };
    };
    const starting = dispatch({ type: 'CREATOR_START', options: { tabId: 1 } });
    await entered.promise;
    assert.equal(db.scan.status, 'running');
    const stopped = await dispatch({ type: 'CREATOR_STOP' });
    assert.equal(stopped.ok, true);
    const writeCountAtStop = writes.length;
    extraction.resolve({ ok: true, creator: person({ period: '近30天', liveSettlement: '25万-50万' }) });
    assert.equal((await starting).ok, true);
    assert.equal(db.scan.status, 'stopped');
    assert.deepEqual(db.creators, []);
    assert.ok(writes.slice(writeCountAtStop).every(patch => patch.scan?.status !== 'completed'));
  });

  await t.test('changing a known period drops older numerical evidence', async () => {
    reset();
    assert.equal((await importRows([person({ period: '近30天', settlement: '30万', avgPrice: '99', evidence: { settlement: '旧30天30万' } })])).accepted, 1);
    assert.equal((await importRows([person({ period: '近7天', gpm: '100-500', evidence: { gpm: '新7天GPM' } })])).accepted, 1);
    const row = db.creators[0];
    assert.equal(row.period, '近7天');
    assert.equal(row.gpm, '100-500');
    assert.equal(row.settlement, undefined);
    assert.equal(row.avgPrice, undefined);
    assert.equal(row.evidence.settlement, undefined);
  });

  await t.test('old unknown-period metrics cannot acquire a newly observed period', async () => {
    reset();
    await importRows([person({ settlement: '30万', avgPrice: '99', evidence: { settlement: '未记录周期30万' } })]);
    await importRows([person({ period: '近7天', gpm: '100-500' })]);
    const row = db.creators[0];
    assert.equal(row.period, '近7天');
    assert.equal(row.gpm, '100-500');
    assert.equal(row.settlement, undefined);
    assert.equal(row.avgPrice, undefined);
    assert.equal(row.evidence.settlement, undefined);
  });

  await t.test('a new unknown-period observation cannot inherit old timed metrics', async () => {
    reset();
    await importRows([person({ period: '近30天', liveSettlement: '30万', liveShare: '90%' })]);
    await importRows([person({ gpm: '100-500' })]);
    const row = db.creators[0];
    assert.equal(row.period, undefined);
    assert.equal(row.gpm, '100-500');
    assert.equal(row.liveSettlement, undefined);
    assert.equal(row.liveShare, undefined);
  });

  await t.test('same known period may combine complementary evidence', async () => {
    reset();
    await importRows([person({ period: '近30天', liveSettlement: '30万' })]);
    await importRows([person({ period: '近30天', gpm: '100-500' })]);
    assert.equal(db.creators.length, 1);
    assert.equal(db.creators[0].liveSettlement, '30万');
    assert.equal(db.creators[0].gpm, '100-500');
  });

  await t.test('scene metrics retain their own period when the goods period stays the same', async () => {
    reset();
    await importRows([person({ period: '近30天', settlement: '30万', scenePeriod: '近30天', scene: { avgOnline: '100' }, evidence: { 'scene.avgOnline': '旧30天在线100' } })]);
    await importRows([person({ period: '近30天', scenePeriod: '近7天', scene: { avgViewers: '200' } })]);
    const row = db.creators[0];
    assert.equal(row.settlement, '30万');
    assert.equal(row.scenePeriod, '近7天');
    assert.deepEqual(row.scene, { avgViewers: '200' });
    assert.equal(row.evidence['scene.avgOnline'], undefined);
  });

  await t.test('nameless list data pauses the run instead of saving empty creators', async () => {
    reset();
    db.scan = { status: 'running', runId: 'run-list', tabId: 1, maxCreators: 30, queue: [], discovered: 0 };
    const response = await dispatch({ type: 'CREATOR_BATCH', runId: 'run-list', page: 1, creators: [{ id: 'sample', name: '', profileUrl: profile('sample') }] }, sourceSender);
    assert.equal(response.ok, false);
    assert.equal(db.scan.status, 'error');
    assert.equal(db.scan.discovered, 0);
    assert.deepEqual(db.creators, []);
    await dispatch({ type: 'CREATOR_SCAN_PROGRESS', runId: 'run-list', patch: { status: 'completed' } }, sourceSender);
    assert.equal(db.scan.status, 'error', 'a later completion event must not hide invalid extraction');
  });

  await t.test('non-dashboard senders cannot import data or mutate a scan via START', async () => {
    reset();
    db.scan = { status: 'running', runId: 'existing-run', tabId: 1, discovered: 3 };
    const before = clone(db);
    for (const sender of [sourceSender, { ...dashboardSender, id: 'other-extension' }]) {
      const imported = await dispatch({ type: 'CREATOR_IMPORT', creators: [person()] }, sender);
      assert.equal(imported.ok, false);
      assert.deepEqual(db, before);
      const started = await dispatch({ type: 'CREATOR_START', options: { tabId: 1 } }, sender);
      assert.equal(started.ok, false);
      assert.deepEqual(db, before, 'an unauthorized START must not set an existing scan to error');
    }
  });

  await t.test('a repeated authorized START leaves an already-running task intact', async () => {
    reset();
    db.scan = { status: 'running', runId: 'existing-run', tabId: 1, discovered: 3 };
    const before = clone(db.scan);
    const response = await dispatch({ type: 'CREATOR_START', options: { tabId: 1 } });
    assert.equal(response.ok, false);
    assert.deepEqual(db.scan, before);
  });

  await t.test('filter discovery excludes a concurrent discovery and START, then releases its lock', async () => {
    reset();
    tabs.set(1, { id: 1, url: sourceSender.url, status: 'complete' });
    const entered = deferred(), discoveryResult = deferred(), messages = [];
    sendToTab = async (_tabId, message) => {
      messages.push(message.type);
      if (message.type === 'CREATOR_FILTER_DISCOVER') { entered.resolve(); return discoveryResult.promise; }
      return { ok: true };
    };
    const discovery = dispatch({ type: 'CREATOR_FILTER_DISCOVER', tabId: 1 });
    await entered.promise;
    const repeated = await dispatch({ type: 'CREATOR_FILTER_DISCOVER', tabId: 1 });
    assert.equal(repeated.ok, false);
    assert.match(repeated.error, /正在读取筛选选项/);
    const started = await dispatch({ type: 'CREATOR_START', options: { tabId: 1 } });
    assert.equal(started.ok, false);
    assert.equal(db.scan.status, 'idle');
    assert.deepEqual(messages, ['CREATOR_FILTER_DISCOVER']);
    discoveryResult.resolve({ ok: true, groups: [], selected: [] });
    assert.equal((await discovery).ok, true);
    assert.equal((await dispatch({ type: 'CREATOR_START', options: { tabId: 1 } })).ok, true);
    assert.deepEqual(messages, ['CREATOR_FILTER_DISCOVER', 'CREATOR_SCAN_V3_START']);
  });

  await t.test('failed filter discovery releases its lock for a retry', async () => {
    reset();
    tabs.set(1, { id: 1, url: sourceSender.url, status: 'complete' });
    sendToTab = async () => { throw new Error('来源页面关闭'); };
    const failed = await dispatch({ type: 'CREATOR_FILTER_DISCOVER', tabId: 1 });
    assert.equal(failed.ok, false);
    assert.match(failed.error, /来源页面关闭/);
    sendToTab = async () => ({ ok: true, groups: [], selected: [] });
    assert.equal((await dispatch({ type: 'CREATOR_FILTER_DISCOVER', tabId: 1 })).ok, true);
  });

  await t.test('filter discovery cannot change a source page while scan filters are being applied', async () => {
    reset();
    tabs.set(1, { id: 1, url: sourceSender.url, status: 'complete' });
    const entered = deferred(), application = deferred(), messages = [];
    sendToTab = async (_tabId, message) => {
      messages.push(message.type);
      if (message.type === 'CREATOR_FILTER_APPLY') { entered.resolve(); return application.promise; }
      return { ok: true };
    };
    const starting = dispatch({ type: 'CREATOR_START', options: { tabId: 1, platformFilters: [] } });
    await entered.promise;
    const discovery = await dispatch({ type: 'CREATOR_FILTER_DISCOVER', tabId: 1 });
    assert.equal(discovery.ok, false);
    assert.match(discovery.error, /扫描中不能读取/);
    assert.deepEqual(messages, ['CREATOR_FILTER_APPLY']);
    application.resolve({ ok: true, selected: [] });
    assert.equal((await starting).ok, true);
    assert.deepEqual(messages, ['CREATOR_FILTER_APPLY', 'CREATOR_SCAN_V3_START']);
  });

  await t.test('a list scan activates its source tab before synchronizing filters', async () => {
    reset();
    tabs.set(1, { id: 1, url: sourceSender.url, status: 'complete', active: false, windowId: 7 });
    const messages = [];
    sendToTab = async (_tabId, message) => {
      messages.push(message.type);
      if (message.type === 'CREATOR_FILTER_APPLY') assert.equal(tabs.get(1).active, true);
      return { ok: true, selected: [] };
    };
    assert.equal((await dispatch({ type: 'CREATOR_START', options: { tabId: 1, platformFilters: [] } })).ok, true);
    assert.equal(tabs.get(1).active, true);
    assert.deepEqual(focusedWindows, [{ id: 7, focused: true }]);
    assert.deepEqual(messages, ['CREATOR_FILTER_APPLY', 'CREATOR_SCAN_V3_START']);
  });

  await t.test('a failed filter refresh never starts list collection or reports false progress', async () => {
    reset();
    tabs.set(1, { id: 1, url: sourceSender.url, status: 'complete', active: false });
    const messages = [];
    sendToTab = async (_tabId, message) => {
      messages.push(message.type);
      if (message.type === 'CREATOR_FILTER_APPLY') return { ok: false, error: '筛选标签已更新，但未能确认达人列表刷新完成' };
      return { ok: true };
    };
    const response = await dispatch({ type: 'CREATOR_START', options: { tabId: 1, platformFilters: [] } });
    assert.equal(response.ok, false);
    assert.deepEqual(messages, ['CREATOR_FILTER_APPLY']);
    assert.equal(db.scan.status, 'error');
    assert.equal(db.scan.pages, 0);
    assert.equal(db.scan.discovered, 0);
  });

  await t.test('stopping during list alarm creation prevents the later START message', async () => {
    reset();
    tabs.set(1, { id: 1, url: sourceSender.url, status: 'complete' });
    const entered = deferred(), created = deferred(), messages = [];
    createAlarm = async name => {
      if (name.startsWith('creator-list-timeout:')) { entered.resolve(); await created.promise; }
    };
    sendToTab = async (_tabId, message) => { messages.push(message.type); return { ok: true }; };
    const starting = dispatch({ type: 'CREATOR_START', options: { tabId: 1, platformFilters: [] } });
    await entered.promise;
    assert.equal((await dispatch({ type: 'CREATOR_STOP' })).ok, true);
    created.resolve();
    assert.equal((await starting).ok, true);
    assert.equal(db.scan.status, 'stopped');
    assert.deepEqual(messages, ['CREATOR_FILTER_APPLY', 'CREATOR_SCAN_V3_STOP']);
    assert.equal(alarms.size, 0);
  });
});
