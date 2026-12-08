import { sanitizeCreator, safeProfileUrl } from './lib/store.js';
import { sameObservationPeriod } from './lib/scoring.js';

// The service worker orchestrates only user-started, bounded reads on this host.
const ORIGIN = 'https://buyin.jinritemai.com';
let mutation = Promise.resolve();
let discoveringFilters = false;
const serialized = action => {
  const next = mutation.then(action, action);
  mutation = next.catch(() => {});
  return next;
};
const isSource = url => { try { return new URL(url).origin === ORIGIN; } catch { return false; } };
const isDashboard = sender => sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL('dashboard.html');
async function scanState() { return (await chrome.storage.local.get('scan')).scan || {}; }
async function patchScan(patch, runId, allowedStatuses) {
  return serialized(async () => {
    const scan = await scanState();
    if (runId && scan.runId !== runId) return false;
    if (allowedStatuses && !allowedStatuses.includes(scan.status)) return false;
    await chrome.storage.local.set({ scan: { ...scan, ...patch, updatedAt: new Date().toISOString() } });
    return true;
  });
}
async function pruneCreatorsWithoutWechat() {
  return serialized(async () => {
    const { creators = [], aiEvaluations = {} } = await chrome.storage.local.get(['creators', 'aiEvaluations']);
    const kept = creators.filter(creator => Boolean(sanitizeCreator(creator)?.wechat));
    const keptIds = new Set(kept.map(creator => creator.id));
    const evaluations = Object.fromEntries(Object.entries(aiEvaluations || {}).filter(([id]) => keptIds.has(id)));
    const removed = creators.length - kept.length;
    if (removed || Object.keys(evaluations).length !== Object.keys(aiEvaluations || {}).length) await chrome.storage.local.set({ creators: kept, aiEvaluations: evaluations });
    return removed;
  });
}
async function mergeCreators(incoming, runId, allowedStatuses) {
  return serialized(async () => {
    if (runId) {
      const scan = await scanState();
      if (scan.runId !== runId || !allowedStatuses?.includes(scan.status)) return null;
    }
    const { creators = [], aiEvaluations = {} } = await chrome.storage.local.get(['creators', 'aiEvaluations']);
    const kept = creators.filter(creator => Boolean(sanitizeCreator(creator)?.wechat));
    const byId = new Map(kept.map(c => [c.id, c]));
    let accepted = 0;
    for (const raw of incoming) {
      const c = sanitizeCreator(raw);
      if (!c) continue;
      const old = byId.get(c.id) || {};
      // A candidate is only part of the durable library after a valid contact
      // has been collected. Existing collected contacts survive later masks.
      if (!c.wechat && !old.wechat) continue;
      // Contact observations are independent of the statistics period. A list
      // refresh or a later masked view must not erase an already-read contact.
      const savedContact = old.wechat && (!c.wechat || c.wechat === old.wechat) ? { wechat: old.wechat, wechatStatus: 'collected', wechatCapturedAt: old.wechatCapturedAt } : {};
      // A new observation cannot erase earlier evidence with absent fields.
      // Period mismatches must not produce a synthetic mixed-period row.
      const samePeriod = sameObservationPeriod(old, c);
      const base = samePeriod ? old : { id: old.id, name: old.name, category: old.category, creatorLevel: old.creatorLevel, profileUrl: old.profileUrl };
      const sameScenePeriod = sameObservationPeriod(old, c, 'scenePeriod');
      if (sameScenePeriod) c.scene = { ...old.scene, ...c.scene };
      const oldEvidence = samePeriod ? { ...old.evidence } : old.evidence?.category ? { category: old.evidence.category } : {};
      if (!sameScenePeriod) {
        delete base.scenePeriod; delete base.scene;
        for (const key of Object.keys(oldEvidence)) if (key === 'scenePeriod' || key.startsWith('scene.')) delete oldEvidence[key];
      }
      // Unknown-period observations never inherit older time-dependent metrics.
      byId.set(c.id, { ...base, ...c, ...savedContact, verified: Boolean(c.verified || (samePeriod && old.verified)), evidence: { ...oldEvidence, ...c.evidence, ...(savedContact.wechat && old.evidence?.wechat ? { wechat: old.evidence.wechat } : {}) }, issues: [...new Set([...(samePeriod ? old.issues || [] : []), ...c.issues])] });
      accepted++;
    }
    const finalCreators = [...byId.values()], retainedIds = new Set(finalCreators.map(creator => creator.id));
    const evaluations = Object.fromEntries(Object.entries(aiEvaluations || {}).filter(([id]) => retainedIds.has(id)));
    await chrome.storage.local.set({ creators: finalCreators, aiEvaluations: evaluations });
    return accepted;
  });
}
async function inject(tabId) {
  const tab = await chrome.tabs.get(tabId);
  if (!isSource(tab.url)) throw new Error('扫描来源必须是已登录的精选联盟网页');
  await chrome.scripting.executeScript({ target: { tabId }, files: ['lib/parser.js', 'collector.js'] });
}
async function processDetail(tabId, runId) {
  const claimed = await serialized(async () => {
    const state = await scanState();
    if (state.runId !== runId || state.status !== 'enriching' || state.detailTabId !== tabId || state.processing) return false;
    await chrome.storage.local.set({ scan: { ...state, processing: true } });
    return true;
  });
  if (!claimed) return;
  try {
    const state = await scanState(), creator = state.queue?.[0];
    if (!creator) throw new Error('主页读取队列已失效');
    await inject(tabId);
    const response = await chrome.tabs.sendMessage(tabId, { type: 'CREATOR_EXTRACT_V3_PROFILE', options: { switchTabs: true, expectedName: creator.name } });
    if (!response?.ok) throw new Error(response?.error || '主页未返回可读取的达人数据');
    const detail = response.creator || response.data;
    if (!detail || detail.id !== creator.id) throw new Error('主页身份与列表不一致，已跳过');
    const scan = await scanState();
    if (scan.runId !== runId || scan.status !== 'enriching') return;
    const matchingPeriod = sameObservationPeriod(creator, detail);
    const base = matchingPeriod ? creator : { id: creator.id, name: creator.name, category: creator.category, creatorLevel: creator.creatorLevel, profileUrl: creator.profileUrl };
    const finalCategory = detail.category || creator.category;
    const issues = [...(creator.issues || []), ...(detail.issues || [])].filter(issue => !(finalCategory && issue.includes('未读取到明确类目')));
    const accepted = await mergeCreators([{ ...base, ...detail, verified: true, category: finalCategory, evidence: { ...(matchingPeriod ? creator.evidence : creator.evidence?.category ? { category: creator.evidence.category } : {}), ...detail.evidence }, issues }], runId, ['enriching']);
    if (accepted === null) return;
    await chrome.alarms.clear(`creator-timeout:${runId}`);
    const skippedNoWechat = accepted ? (scan.skippedNoWechat || 0) : (scan.skippedNoWechat || 0) + 1;
    const saved = await patchScan({ queue: scan.queue.slice(1), enriched: (scan.enriched || 0) + 1, skippedNoWechat, detailTabId: null, processing: false, message: accepted ? `已读取 ${creator.name} 的主页并保存微信号` : `已跳过 ${creator.name}：没有读取到有效微信号` }, runId, ['enriching']);
    if (!saved) return;
    try { await chrome.tabs.remove(tabId); } catch { /* already closed */ }
    // A new alarm starts each step as its own event, so service-worker suspension
    // cannot silently drop a long in-memory loop.
    await chrome.alarms.create(`creator-next:${runId}`, { when: Date.now() + 1500 });
  } catch (error) {
    const scan = await scanState();
    if (scan.runId === runId && scan.status === 'enriching') await patchScan({ status: 'error', errors: (scan.errors || 0) + 1, queue: [], processing: false, detailTabId: null, message: `主页读取暂停：${error.message}` }, runId);
    await chrome.alarms.clear(`creator-timeout:${runId}`);
    try { await chrome.tabs.remove(tabId); } catch { /* already closed */ }
  }
}

async function nextDetail(runId) {
  const scan = await scanState();
  if (scan.runId !== runId || scan.status !== 'enriching' || scan.detailTabId) return;
  if (!scan.queue?.length) {
    await patchScan({ status: 'completed', message: '扫描完成；可按评级筛选，缺少关键资料的达人标为待核实' }, runId);
    return;
  }
  const creator = scan.queue[0], url = safeProfileUrl(creator.profileUrl);
  if (!url) { await patchScan({ status: 'error', message: '达人主页地址无效，任务已暂停' }, runId); return; }
  const tab = await chrome.tabs.create({ url, active: false });
  const current = await scanState();
  if (current.runId !== runId || current.status !== 'enriching') { await chrome.tabs.remove(tab.id); return; }
  await patchScan({ detailTabId: tab.id, processing: false }, runId);
  await chrome.alarms.create(`creator-timeout:${runId}`, { when: Date.now() + 60000 });
  if ((await chrome.tabs.get(tab.id)).status === 'complete') await processDetail(tab.id, runId);
}

async function start(options = {}) {
  if (discoveringFilters) throw new Error('正在读取筛选选项，请等待完成后再开始扫描');
  const old = await scanState();
  if (['running', 'enriching'].includes(old.status)) throw new Error('已有扫描任务正在运行，请先停止');
  const tabId = Number(options.tabId);
  if (!Number.isInteger(tabId)) throw new Error('请先选择精选联盟来源页面');
  const tab = await chrome.tabs.get(tabId);
  if (!isSource(tab.url)) throw new Error('来源页面必须位于精选联盟');
  const runId = crypto.randomUUID();
  const maxPages = Math.max(1, Math.min(30, Number(options.maxPages) || 3));
  const maxCreators = Math.max(1, Math.min(500, Number(options.maxCreators) || 30));
  await serialized(async () => {
    if (discoveringFilters) throw new Error('正在读取筛选选项，请等待完成后再开始扫描');
    if (['running', 'enriching'].includes((await scanState()).status)) throw new Error('已有扫描任务正在运行，请先停止');
    await chrome.storage.local.set({ scan: { runId, tabId, status: 'running', message: '正在读取来源页面', pages: 0, discovered: 0, enriched: 0, errors: 0, maxPages, maxCreators, details: Boolean(options.details), queue: [], startedAt: new Date().toISOString() } });
  });
  try {
    const sourcePath = new URL(tab.url).pathname;
    const isProfile = sourcePath.includes('daren-profile');
    const sourceLabel = isProfile ? '达人主页' : '达人广场来源页';
    await patchScan({ message: `正在切换到${sourceLabel}，以避免页面后台节流` }, runId, ['running']);
    // Scanning starts from the extension dashboard, which leaves the source
    // page hidden. Activate it before reading, filtering, or scrolling so the
    // site and its DOM updates are not throttled as a background tab.
    const activated = await chrome.tabs.update(tabId, { active: true });
    if (!activated?.active) throw new Error(`无法将${sourceLabel}切到前台；请手动打开来源页后重试。`);
    // Activating a tab does not focus its browser window. The content script
    // uses document.visibilityState to verify refreshes, so focus that window
    // as well when the source tab lives in another window.
    if (Number.isInteger(activated.windowId)) {
      await chrome.windows.update(activated.windowId, { focused: true });
    }
    console.info('[达人筛选台] source page activated', { event: 'source-activated', isProfile, hasWindowId: Number.isInteger(activated.windowId) });
    await inject(tabId);
    if (isProfile) {
      if (options.platformFilters !== undefined) throw new Error('同步筛选需要选择达人广场，不能使用达人主页。');
      const response = await chrome.tabs.sendMessage(tabId, { type: 'CREATOR_EXTRACT_V3_PROFILE', options: { switchTabs: true } });
      if (!response?.ok) throw new Error(response?.error || '当前达人主页无法读取');
      const accepted = await mergeCreators([{ ...(response.creator || response.data), verified: true }], runId, ['running']);
      if (accepted === null) return;
      if (!accepted) throw new Error('该达人没有读取到有效微信号，未保存到达人库。');
      await patchScan({ status: 'completed', discovered: 1, enriched: 1, message: '已整理当前达人；批量扫描请选达人广场页面' }, runId, ['running']);
      return;
    }
    const state = await scanState();
    if (state.runId !== runId || state.status !== 'running') return;
    if (options.platformFilters !== undefined) {
      if (!Array.isArray(options.platformFilters) || options.platformFilters.length > 100) throw new Error('筛选条件格式不正确');
      await patchScan({ message: '来源页已置于前台，正在同步并核实筛选条件' }, runId, ['running']);
      const applied = await chrome.tabs.sendMessage(tabId, { type: 'CREATOR_FILTER_APPLY', runId, filters: options.platformFilters });
      const latest = await scanState();
      if (latest.runId !== runId || latest.status !== 'running') return;
      if (!applied?.ok) throw new Error(applied?.error || '无法同步筛选，已暂停扫描');
    }
    await chrome.alarms.create(`creator-list-timeout:${runId}`, { when: Date.now() + 90000 });
    const beforeStart = await scanState();
    if (beforeStart.runId !== runId || beforeStart.status !== 'running') {
      await chrome.alarms.clear(`creator-list-timeout:${runId}`);
      return;
    }
    const result = await chrome.tabs.sendMessage(tabId, { type: 'CREATOR_SCAN_V3_START', runId, maxPages, maxCreators });
    if (!result?.ok) throw new Error(result?.error || '扫描脚本未能启动');
  } catch (error) {
    await patchScan({ status: 'error', queue: [], message: `${error.message}；同步前已修改的筛选条件可能保留，请在来源页核实。` }, runId, ['running']);
    throw error;
  }
}

async function stop() {
  const scan = await scanState();
  await patchScan({ status: 'stopped', queue: [], detailTabId: null, processing: false, message: '已停止；已读取到微信号的资料保留，待核实和无微信号的达人已丢弃。' }, scan.runId);
  if (scan.tabId) try { await chrome.tabs.sendMessage(scan.tabId, { type: 'CREATOR_SCAN_V3_STOP', runId: scan.runId }); } catch { /* tab closed */ }
  if (scan.detailTabId) try { await chrome.tabs.remove(scan.detailTabId); } catch { /* tab closed */ }
  if (scan.runId) { await chrome.alarms.clear(`creator-next:${scan.runId}`); await chrome.alarms.clear(`creator-timeout:${scan.runId}`); await chrome.alarms.clear(`creator-list-timeout:${scan.runId}`); }
}

async function finishListing(patch, runId) {
  const scan = await scanState();
  if (scan.runId !== runId || scan.status !== 'running') return;
  await chrome.alarms.clear(`creator-list-timeout:${runId}`);
  if (!scan.details || patch.status !== 'completed' || !scan.queue?.length) {
    const unverified = !scan.details && patch.status === 'completed' ? (scan.queue || []).filter(creator => !sanitizeCreator(creator)?.wechat).length : 0;
    const completedPatch = unverified ? {
      ...patch,
      queue: [],
      skippedUnverified: (scan.skippedUnverified || 0) + unverified,
      message: `列表扫描完成；未开启主页详情读取，${unverified} 位达人没有核实微信号，未保存到达人库。`
    } : patch;
    await patchScan(completedPatch, runId, ['running']); return;
  }
  if (!(await patchScan({ ...patch, status: 'enriching', detailTabId: null, processing: false, message: '列表已整理，正在逐个读取达人主页' }, runId, ['running']))) return;
  await nextDetail(runId);
}

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== 'complete') return;
  scanState().then(scan => {
    if (scan.status === 'enriching' && scan.detailTabId === tabId) return processDetail(tabId, scan.runId);
  }).catch(() => {});
});
chrome.alarms.onAlarm.addListener(async alarm => {
  if (alarm.name.startsWith('creator-list-timeout:')) {
    const runId = alarm.name.slice('creator-list-timeout:'.length);
    await patchScan({ status: 'error', queue: [], message: '来源页面长时间未返回新资料，已暂停；已读取到微信号的资料保留，待核实记录已丢弃' }, runId, ['running']);
  }
  if (alarm.name.startsWith('creator-next:')) await nextDetail(alarm.name.slice('creator-next:'.length));
  if (alarm.name.startsWith('creator-timeout:')) {
    const runId = alarm.name.slice('creator-timeout:'.length), state = await scanState();
    if (state.runId !== runId || state.status !== 'enriching') return;
    await patchScan({ status: 'error', queue: [], detailTabId: null, message: '达人主页加载或读取超时；已读取到微信号的资料保留，待核实记录已丢弃', processing: false }, runId);
    if (state.detailTabId) try { await chrome.tabs.remove(state.detailTabId); } catch { /* closed */ }
  }
});

chrome.action.onClicked.addListener(async tab => {
  if (isSource(tab?.url)) await chrome.storage.local.set({ sourceTabId: tab.id });
  const url = chrome.runtime.getURL('dashboard.html');
  const existing = await chrome.tabs.query({ url });
  if (existing[0]) await chrome.tabs.update(existing[0].id, { active: true });
  else await chrome.tabs.create({ url });
});
chrome.tabs.onRemoved.addListener(async tabId => {
  const scan = await scanState();
  if (scan.tabId === tabId && ['running', 'enriching'].includes(scan.status)) await stop();
});
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (!message || typeof message.type !== 'string') return;
  const run = async () => {
    if (message.type === 'CREATOR_PRUNE_NO_WECHAT') {
      if (!isDashboard(sender)) throw new Error('仅允许筛选台整理本地达人库');
      return { removed: await pruneCreatorsWithoutWechat() };
    }
    if (['CREATOR_START', 'CREATOR_STOP', 'CREATOR_IMPORT', 'CREATOR_FILTER_DISCOVER'].includes(message.type)) {
      if (!isDashboard(sender)) throw new Error('仅允许筛选台发起任务');
      if (message.type === 'CREATOR_STOP') { await stop(); return {}; }
      if (message.type === 'CREATOR_FILTER_DISCOVER') {
        const tabId = Number(message.tabId);
        if (!Number.isInteger(tabId)) throw new Error('请选择达人广场来源页面');
        const tab = await chrome.tabs.get(tabId);
        if (!isSource(tab.url) || !new URL(tab.url).pathname.includes('daren-square')) throw new Error('请选择达人广场来源页面');
        await serialized(async () => {
          if (discoveringFilters) throw new Error('正在读取筛选选项，请等待当前读取完成');
          if (['running', 'enriching'].includes((await scanState()).status)) throw new Error('扫描中不能读取筛选选项');
          discoveringFilters = true;
        });
        try {
          await inject(tabId);
          const result = await chrome.tabs.sendMessage(tabId, { type: 'CREATOR_FILTER_DISCOVER' });
          if (!result?.ok) throw new Error(result?.error || '读取筛选选项失败');
          return { groups: result.groups, selected: result.selected };
        } finally { discoveringFilters = false; }
      }
      if (message.type === 'CREATOR_IMPORT') {
        if (!Array.isArray(message.creators) || message.creators.length > 5000) throw new Error('单次导入须为不超过 5000 条的达人数组');
        return { accepted: await mergeCreators(message.creators) };
      }
      await start(message.options);
      return {};
    }
    const state = await scanState();
    if (!isSource(sender.url) || sender.tab?.id !== state.tabId || message.runId !== state.runId || state.status !== 'running') return {};
    if (['CREATOR_BATCH', 'CREATOR_SCAN_PROGRESS'].includes(message.type)) await chrome.alarms.create(`creator-list-timeout:${state.runId}`, { when: Date.now() + 90000 });
    if (message.type === 'CREATOR_BATCH') {
      const incoming = Array.isArray(message.creators) ? message.creators.slice(0, state.maxCreators) : [];
      const queueItems = incoming.map(sanitizeCreator).filter(Boolean);
      if (incoming.length && !queueItems.length) {
        await patchScan({ status: 'error', message: '发现主页链接，但未识别出有效达人姓名和身份；当前列表结构需要适配，未保存空记录' }, message.runId, ['running']);
        throw new Error('列表资料无法可靠识别，任务已暂停');
      }
      const withWechat = queueItems.filter(item => item.wechat);
      if (withWechat.length) {
        const accepted = await mergeCreators(withWechat, message.runId, ['running']);
        if (accepted === null) return {};
      }
      await serialized(async () => {
        const latest = await scanState();
        if (latest.runId !== message.runId || latest.status !== 'running') return;
        const queue = new Map((latest.queue || []).map(c => [c.id, c]));
        for (const item of queueItems) if (queue.size < latest.maxCreators) queue.set(item.id, item);
        await chrome.storage.local.set({ scan: { ...latest, queue: [...queue.values()], discovered: queue.size, pages: Number(message.page) || latest.pages } });
      });
    }
    if (message.type === 'CREATOR_SCAN_PROGRESS') {
      const raw = message.patch || {};
      const patch = {};
      if (['running', 'completed', 'error', 'stopped'].includes(raw.status)) patch.status = raw.status;
      if (typeof raw.message === 'string') patch.message = raw.message.slice(0, 1000);
      if (Number.isInteger(raw.pages)) patch.pages = raw.pages;
      if (patch.status === 'error') patch.queue = [];
      // Keep the message channel alive while the bounded enrichment loop runs.
      if (patch.status === 'completed') await finishListing(patch, message.runId);
      else await patchScan(patch, message.runId, ['running']);
    }
    return {};
  };
  run().then(value => reply({ ok: true, ...value })).catch(error => {
    reply({ ok: false, error: error.message });
  });
  return true;
});
