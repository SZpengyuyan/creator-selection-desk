import { DEFAULT_CONFIG, normalizeConfig, parseRange } from './scoring.js';
import { DEFAULT_AI_SETTINGS } from './ai.js';

const FALLBACK_KEY = 'creator-selection-desk-v1';
const defaults = () => ({ creators: [], config: structuredClone(DEFAULT_CONFIG), scan: { status: 'idle', message: '尚未开始扫描', pages: 0, discovered: 0, enriched: 0 }, aiSettings: { ...DEFAULT_AI_SETTINGS, apiKey: '' }, aiEvaluations: {}, aiStatus: { status: 'idle', completed: 0, total: 0, message: '' } });
export const runtimeAvailable = () => Boolean(globalThis.chrome?.runtime?.id && globalThis.chrome?.storage?.local);
export async function loadState() {
  const initial = defaults();
  const raw = runtimeAvailable() ? await chrome.storage.local.get(['creators', 'config', 'scan', 'aiSettings', 'aiEvaluations', 'aiStatus']) : JSON.parse(localStorage.getItem(FALLBACK_KEY) || '{}');
  return { ...initial, ...raw, config: normalizeConfig(raw.config || initial.config), aiSettings: { ...initial.aiSettings, ...(raw.aiSettings || {}) }, aiEvaluations: raw.aiEvaluations || {}, aiStatus: { ...initial.aiStatus, ...(raw.aiStatus || {}) } };
}
async function patchState(patch) {
  if (runtimeAvailable()) await chrome.storage.local.set(patch);
  else { const state = await loadState(); localStorage.setItem(FALLBACK_KEY, JSON.stringify({ ...state, ...patch })); globalThis.dispatchEvent(new CustomEvent('creator-state-change')); }
}
export async function saveConfig(config) { await patchState({ config: normalizeConfig(config) }); }
export async function saveAiData(patch) {
  const allowed = {};
  for (const key of ['aiSettings', 'aiEvaluations', 'aiStatus']) if (Object.hasOwn(patch || {}, key)) allowed[key] = patch[key];
  if (!Object.keys(allowed).length) return;
  await patchState(allowed);
}
export async function saveCreators(creators) {
  if (!Array.isArray(creators)) throw new Error('备份中的达人资料须为数组');
  if (runtimeAvailable()) {
    const result = await chrome.runtime.sendMessage({ type: 'CREATOR_IMPORT', creators });
    if (!result?.ok) throw new Error(result?.error || '导入失败');
    return result;
  }
  const state = await loadState();
  const byId = new Map(state.creators.map(c => [c.id, c]));
  for (const c of creators) { const safe = sanitizeCreator(c); if (safe?.wechat) byId.set(safe.id, { ...byId.get(safe.id), ...safe }); }
  await patchState({ creators: [...byId.values()] });
}
export function subscribe(listener) {
  if (runtimeAvailable()) {
    const callback = (changes, area) => { if (area === 'local' && ['creators', 'config', 'scan', 'aiSettings', 'aiEvaluations', 'aiStatus'].some(k => k in changes)) listener(); };
    chrome.storage.onChanged.addListener(callback);
    return () => chrome.storage.onChanged.removeListener(callback);
  }
  globalThis.addEventListener('storage', listener);
  globalThis.addEventListener('creator-state-change', listener);
  return () => { globalThis.removeEventListener('storage', listener); globalThis.removeEventListener('creator-state-change', listener); };
}
export async function getSourceTabs() {
  if (!runtimeAvailable()) return [];
  const tabs = await chrome.tabs.query({ url: 'https://buyin.jinritemai.com/*' });
  return tabs.map(({ id, title, url }) => ({ id, title, url }));
}
export async function startScan(options) {
  if (!runtimeAvailable()) throw new Error('请在 Edge 安装扩展后扫描；普通网页预览只能演示表格');
  const result = await chrome.runtime.sendMessage({ type: 'CREATOR_START', options });
  if (!result?.ok) throw new Error(result?.error || '无法开始扫描');
  return result;
}
export async function stopScan() {
  if (!runtimeAvailable()) return;
  const result = await chrome.runtime.sendMessage({ type: 'CREATOR_STOP' });
  if (!result?.ok) throw new Error(result?.error || '停止失败');
}
export function safeProfileUrl(raw) {
  try {
    const url = new URL(raw);
    if (url.origin !== 'https://buyin.jinritemai.com' || url.pathname !== '/dashboard/servicehall/daren-profile') return null;
    const id = url.searchParams.get('uid');
    if (!id || id.length > 1024) return null;
    return `${url.origin}${url.pathname}?uid=${encodeURIComponent(id)}`;
  } catch { return null; }
}
export function sanitizeCreator(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const profileUrl = safeProfileUrl(raw.profileUrl);
  if (!profileUrl || typeof raw.name !== 'string' || !raw.name.trim()) return null;
  const id = new URL(profileUrl).searchParams.get('uid');
  const item = { id, name: raw.name.slice(0, 200), profileUrl, verified: Boolean(raw.verified) };
  const fields = ['category', 'topCategory', 'contentType', 'followers', 'settlement', 'liveSettlement', 'avgPrice', 'liveShare', 'gpm', 'liveSessions', 'period', 'scenePeriod', 'productSampleScope', 'location', 'sourceUrl', 'capturedAt'];
  for (const key of fields) if (raw[key] !== null && raw[key] !== undefined && String(raw[key]).trim()) item[key] = String(raw[key]).slice(0, 1500);
  const hasWechat = ['wechat', 'wechatStatus', 'wechatCapturedAt'].some(key => Object.prototype.hasOwnProperty.call(raw, key));
  if (hasWechat) {
    const candidate = typeof raw.wechat === 'string' ? raw.wechat.trim() : '';
    const validWechat = /^[A-Za-z0-9_-]{6,32}$/.test(candidate) && /[A-Za-z0-9]/.test(candidate);
    const statuses = ['masked', 'unavailable', 'not_collected', 'restricted', 'failed'];
    if (validWechat) {
      item.wechat = candidate;
      item.wechatStatus = 'collected';
      const timestamp = typeof raw.wechatCapturedAt === 'string' ? raw.wechatCapturedAt.trim() : '';
      if (/^\d{4}-\d{2}-\d{2}T/.test(timestamp) && timestamp.length <= 50 && Number.isFinite(Date.parse(timestamp))) item.wechatCapturedAt = new Date(timestamp).toISOString();
    } else {
      item.wechatStatus = statuses.includes(raw.wechatStatus) ? raw.wechatStatus : /[*＊•●⋯…]/.test(candidate) ? 'masked' : candidate ? 'unavailable' : 'not_collected';
    }
  }
  item.evidence = {};
  for (const [key, value] of Object.entries(raw.evidence || {}).slice(0, 30)) item.evidence[key.slice(0, 50)] = String(value).slice(0, 2000);
  item.issues = Array.isArray(raw.issues) ? raw.issues.slice(0, 20).map(x => String(x).slice(0, 500)) : [];
  for (const key of ['productSampleSize', 'productTotal', 'skincareHits']) if (raw[key] != null && Number.isInteger(Number(raw[key])) && Number(raw[key]) >= 0) item[key] = Number(raw[key]);
  item.productNames = Array.isArray(raw.productNames) ? raw.productNames.slice(0, 100).map(x => String(x).slice(0, 500)) : [];
  if (Array.isArray(raw.observedProductPrices)) {
    const prices = raw.observedProductPrices.slice(0, 100).map(x => String(x).slice(0, 40)).filter(x => /^[¥￥]\s*[\d,]+(?:\.\d+)?$/.test(x));
    if (prices.length) item.observedProductPrices = prices;
  }
  if (raw.liveProductSalesScope === 'single-live-product' && Array.isArray(raw.liveProductSales)) {
    const sales = raw.liveProductSales.slice(0, 100).map(x => String(x).slice(0, 40)).filter(x => parseRange(x) !== null);
    if (sales.length) { item.liveProductSalesScope = 'single-live-product'; item.liveProductSales = sales; }
  }
  if (typeof raw.creatorLevel === 'string' && /^L(?:V)?[0-6]$/i.test(raw.creatorLevel.trim())) item.creatorLevel = raw.creatorLevel.trim().toUpperCase().replace('LV', 'L');
  item.scene = {};
  if (typeof raw.sceneVerifiedLive === 'boolean') item.sceneVerifiedLive = raw.sceneVerifiedLive;
  for (const key of ['liveSessions', 'viewers', 'avgViewers', 'avgOnline', 'avgWatchDuration', 'conversionRate', 'settlement', 'gpm']) if (raw.scene?.[key] != null) item.scene[key] = String(raw.scene[key]).slice(0, 200);
  return item;
}
