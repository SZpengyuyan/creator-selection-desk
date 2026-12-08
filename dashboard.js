import { loadState, saveAiData, saveConfig, saveCreators, subscribe, runtimeAvailable, getSourceTabs, startScan, stopScan, sanitizeCreator, safeProfileUrl } from './lib/store.js';
import { DEFAULT_CONFIG, scoreCreator, parseRange, getLiveSettlement } from './lib/scoring.js';
import { DEFAULT_AI_SETTINGS, DEFAULT_EVALUATION_PROMPT, mergeAiSettings, requestAiEvaluationBatch, unevaluatedRows, validateAiSettings } from './lib/ai.js';

const $ = id => document.getElementById(id);
const weightLabels = { category: '类目匹配', price: '商品价格带', settlement: '直播结算范围', skincare: '个人护理样本', scene: '直播在线与观看时长', liveProductSales: '单场商品销量', liveShare: '直播结算占比', gpm: '直播 GPM', liveSessions: '直播活跃度' };
const numberFields = ['productPrice', 'priceMin', 'priceMax', 'minSettlement', 'maxSettlement', 'minLiveSessions', 'minLiveShare', 'minGpm'];
const PAGE_SIZE = 20;
const view = { demo: false, filters: { query: '', grade: '', category: '', coverage: '', period: '', wechat: '' }, sort: { key: 'score', direction: 'desc' }, page: 0, selected: new Set(), visible: new Set(), rows: [] };
let state = { creators: [], config: structuredClone(DEFAULT_CONFIG), scan: { status: 'idle' }, aiSettings: { ...DEFAULT_AI_SETTINGS, apiKey: '' }, aiEvaluations: {}, aiStatus: { status: 'idle', completed: 0, total: 0, message: '' } };
let activeAiController = null;
let toastTimer;
let reloadSequence = 0;
let stateLoaded = false;
let autoAiScanRunId = null;
let platformFilterSequence = 0;
let platformFilterState = { tabId: null, groups: [], selected: new Map(), ready: false, loading: false };
let sourceTabs = new Map();

const DEMO_CONFIG = { ...structuredClone(DEFAULT_CONFIG), configured: true, category: '个护家清', productPrice: 99, priceMin: 50, priceMax: 150, minSettlement: 100000, maxSettlement: 1000000, minLiveShare: null, minGpm: null, minLiveSessions: null };
let demoConfig = structuredClone(DEMO_CONFIG);
const DEMO_CREATORS = [
  { name: '清禾生活研究室', category: '个护家清 / 个人护理', followers: '8.6万', settlement: '25万–50万', avgPrice: '49.9', liveShare: '92%', gpm: '250–500', liveSessions: '22', location: '浙江·杭州' },
  { name: '小满好物日记', category: '个护家清 / 家庭清洁', followers: '3.2万', settlement: '10万–25万', avgPrice: '35.8', liveShare: '88%', gpm: '100–250', liveSessions: '18', location: '江苏·苏州' },
  { name: '知夏的品质生活', category: '个护家清 / 个人护理', followers: '12.1万', settlement: '50万–75万', avgPrice: '89', liveShare: '95%', gpm: '250–500', liveSessions: '26', location: '广东·广州' },
  { name: '轻简好物分享', category: '个护家清', followers: '1.8万', settlement: '10万–25万', avgPrice: '29.9', liveShare: '73%', gpm: '100–250', liveSessions: '9', location: '湖北·武汉' },
  { name: '晚风选物', category: '个护家清 / 个人护理', followers: '4.5万', settlement: '5万–10万', avgPrice: '59', liveShare: '81%', gpm: '50–100', liveSessions: '15', location: '四川·成都' },
  { name: '木木生活清单', category: '个护家清', followers: '6.7万', settlement: '25万–50万', avgPrice: '39.9', liveShare: '90%', gpm: '', liveSessions: '', location: '福建·厦门' },
  { name: '橙子的家居角', category: '智能家居 / 家居用品', followers: '9.3万', settlement: '25万–50万', avgPrice: '79', liveShare: '85%', gpm: '100–250', liveSessions: '20', location: '浙江·宁波' },
  { name: '四季生活好物', category: '个护家清', followers: '2.9万', settlement: '10万–25万', avgPrice: '19.9', liveShare: '82%', gpm: '100–250', liveSessions: '12', location: '山东·青岛' },
  { name: '向晚认真选', category: '个护家清 / 个人护理', followers: '5.1万', settlement: '10万–25万', avgPrice: '45', liveShare: '70%', gpm: '100–250', liveSessions: '10', location: '湖南·长沙' },
  { name: '日常好物放映室', category: '', followers: '7.4万', settlement: '25万–50万', avgPrice: '68', liveShare: '94%', gpm: '100–250', liveSessions: '19', location: '上海' }
].map((item, index) => ({ ...item, id: `demo-${String(index + 1).padStart(3, '0')}`, profileUrl: `https://buyin.jinritemai.com/dashboard/servicehall/daren-profile?uid=demo-${index + 1}`, contentType: '直播', period: '演示·近30天', scenePeriod: '演示·近30天', skincareHits: [12, 8, 14, 9, 6, null, 0, 7, 11, 10][index], productSampleSize: index === 5 ? null : 15, productTotal: 100 + index * 13, scene: index === 5 ? {} : { viewers: `${[62, 43, 91, 30, 27, 0, 65, 24, 51, 48][index]}万`, avgOnline: String([415, 280, 760, 135, 170, 0, 340, 145, 390, 320][index]), avgWatchDuration: `${[98, 76, 128, 61, 70, 0, 85, 58, 95, 89][index]}秒`, conversionRate: `${[4.2, 2.8, 5.1, 2.1, 2.7, 0, 3.3, 1.8, 3.8, 3.4][index]}%`, gpm: item.gpm }, capturedAt: '', verified: true, evidence: { 数据说明: '虚构示例，仅用于展示表格与评分功能，不代表真实达人。' }, issues: index === 5 ? ['示例：护肤商品样本和场景指标尚未采集'] : [] }));

// Clearly fictional samples let the preview show the new scoring dimensions.
for (const [index, item] of DEMO_CREATORS.entries()) {
  item.sceneVerifiedLive = true;
  item.observedProductPrices = index === 5 ? [] : ['¥69', '¥99', '¥129', '¥180'];
  item.liveProductSalesScope = 'single-live-product';
  item.liveProductSales = index === 5 ? [] : ['250-500', '100-200'];
}

const columns = [
  { key: 'name', label: '达人', fixed: true },
  { key: 'wechat', label: '微信号', fixed: true },
  { key: 'score', label: '适配度 / 评级', fixed: true },
  { key: 'aiEvaluation', label: 'AI评估', fixed: true },
  { key: 'category', label: '主推类目', default: true },
  { key: 'creatorLevel', label: '达人等级', default: true },
  { key: 'productPrices', label: '商品价格样本', fixed: true },
  { key: 'avgPrice', label: '平均件单价', default: true, numeric: true },
  { key: 'liveSettlement', label: '直播结算总额', default: true, numeric: true },
  { key: 'skincare', label: '护肤商品样本', default: true },
  { key: 'sceneAvgOnline', label: '场景 · 场均在线', default: true, numeric: true },
  { key: 'sceneConversion', label: '场景 · 成交转化率', default: true, numeric: true },
  { key: 'sceneWatch', label: '场景 · 停留时长', fixed: true },
  { key: 'sceneViewers', label: '场景 · 看播人数', default: false, numeric: true },
  { key: 'scenePeriod', label: '场景统计周期', default: false },
  { key: 'settlement', label: '全部带货结算额', default: false, numeric: true },
  { key: 'liveShare', label: '直播结算占比', default: true, numeric: true },
  { key: 'gpm', label: '直播 GPM', default: true, numeric: true },
  { key: 'liveSessions', label: '直播场次', default: true, numeric: true },
  { key: 'followers', label: '粉丝数', default: false, numeric: true },
  { key: 'contentType', label: '带货方式', default: false },
  { key: 'coverage', label: '评分资料覆盖率', default: true },
  { key: 'period', label: '统计周期', default: true },
  { key: 'capturedAt', label: '采集时间', default: false },
  { key: 'source', label: '来源', fixed: true }
];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}
function text(id, value) { $(id).textContent = value; }
function showError(id, error) { text(id, error?.message || String(error)); $(id).hidden = false; }
function toast(message) {
  clearTimeout(toastTimer);
  text('toast', message);
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4200);
}
function config() { return view.demo ? demoConfig : state.config; }
function sourceCreators() { return view.demo ? DEMO_CREATORS : state.creators; }
function gradeClass(grade) { return ['S', 'A', 'B', 'C'].includes(grade) ? `grade-${grade}` : grade === '不符合' ? 'grade-fail' : 'grade-pending'; }
function gradeBadge(grade) { return el('span', `grade-badge ${gradeClass(grade)}`, grade); }
function displayValue(value) { return value === undefined || value === null || value === '' ? '—' : String(value); }
const wechatStatusLabels = { not_collected: '未采集', unavailable: '暂无微信', masked: '未能展开', restricted: '平台限制查看', failed: '读取失败' };
function wechatValue(creator) { return typeof creator.wechat === 'string' ? creator.wechat.trim() : ''; }
function wechatStatusLabel(creator) { return wechatValue(creator) ? '已读取' : wechatStatusLabels[creator.wechatStatus] || '未采集'; }
function wechatControl(creator) {
  const value = wechatValue(creator), container = el('div', 'wechat-cell');
  if (!value) { container.append(el('span', 'wechat-status', wechatStatusLabel(creator))); return container; }
  const label = el('span', 'wechat-value', value), button = el('button', 'wechat-copy', '复制');
  label.title = value; button.type = 'button'; button.setAttribute('aria-label', `复制${creator.name}的微信号`);
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('当前浏览器无法访问剪贴板');
      await navigator.clipboard.writeText(value);
      toast('微信号已复制。');
    } catch {
      toast('复制失败，请选中微信号后手动复制。');
    } finally { button.disabled = false; }
  });
  container.append(label, button); return container;
}
function numberLabel(value) { return Number(value || 0).toLocaleString('zh-CN'); }
function formatDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
}
function absoluteDate(value) {
  if (!value) return '未记录';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '未记录' : new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short', hour12: false }).format(date);
}
function metricValue(creator, key) {
  const sceneKeys = { sceneAvgOnline: 'avgOnline', sceneConversion: 'conversionRate', sceneWatch: 'avgWatchDuration', sceneViewers: 'viewers' };
  if (sceneKeys[key]) return creator.scene?.[sceneKeys[key]];
  return creator[key];
}
function compactMoney(value) {
  if (!Number.isFinite(value)) return '不限';
  return value >= 10000 ? `${Number((value / 10000).toFixed(2))}万` : Math.round(value).toLocaleString('zh-CN');
}
function liveSettlementLabel(creator) {
  if (creator.liveSettlement) return creator.liveSettlement;
  const range = getLiveSettlement(creator);
  return range ? `${compactMoney(range.min)}–${compactMoney(range.max)}（推算）` : '—';
}
function activateDialog(id) { if (!$(id).open) $(id).showModal(); }
function visibleColumns() { return columns.filter(column => column.fixed || view.visible.has(column.key)); }
function isRunning() { return ['running', 'starting', 'scanning', 'enriching', 'stopping'].includes(state.scan?.status); }
function isAiRunning() { return Boolean(activeAiController) || state.aiStatus?.status === 'running'; }
function safeSource(raw) {
  try { const url = new URL(raw); return url.origin === 'https://buyin.jinritemai.com' ? url.href : null; } catch { return null; }
}

function buildColumnMenu() {
  try {
    const saved = JSON.parse(localStorage.getItem('creator-desk-columns') || 'null');
    view.visible = new Set(Array.isArray(saved) ? saved.filter(key => columns.some(column => column.key === key)) : columns.filter(column => column.default).map(column => column.key));
  } catch { view.visible = new Set(columns.filter(column => column.default).map(column => column.key)); }
  const fragment = document.createDocumentFragment();
  for (const column of columns.filter(column => !column.fixed)) {
    const label = el('label');
    const input = el('input');
    input.type = 'checkbox'; input.checked = view.visible.has(column.key);
    input.addEventListener('change', () => {
      if (input.checked) view.visible.add(column.key); else view.visible.delete(column.key);
      try { localStorage.setItem('creator-desk-columns', JSON.stringify([...view.visible])); } catch { /* Column preferences are optional. */ }
      renderTable();
    });
    label.append(input, document.createTextNode(column.label)); fragment.append(label);
  }
  $('column-options').replaceChildren(fragment);
}
function updateSelect(id, values, firstLabel) {
  const select = $(id), selected = select.value;
  const options = [new Option(firstLabel, '')];
  for (const value of values) options.push(new Option(value === '__missing__' ? '未记录周期' : value, value));
  select.replaceChildren(...options);
  select.value = values.includes(selected) ? selected : '';
}
function scoreRows() { const cohort = sourceCreators(); return cohort.map(creator => ({ creator, result: scoreCreator(creator, config(), cohort) })); }
function filteredRows(rows) {
  const f = view.filters, query = f.query.trim().toLocaleLowerCase();
  return rows.filter(({ creator: c, result: r }) => {
    if (query && ![c.name, wechatValue(c), c.category].filter(Boolean).join(' ').toLocaleLowerCase().includes(query)) return false;
    if (f.grade && r.grade !== f.grade) return false;
    if (f.category && c.category !== f.category) return false;
    if (f.coverage === 'complete' && (r.coverage < 100 || r.grade === '待配置')) return false;
    if (f.coverage === 'incomplete' && r.coverage >= 100 && r.grade !== '待配置') return false;
    if (f.period && (c.period || '__missing__') !== f.period) return false;
    if (f.wechat === 'collected' && !wechatValue(c)) return false;
    return true;
  });
}
function compareRows(a, b) {
  const key = view.sort.key;
  let av, bv;
  if (key === 'score' || key === 'coverage') { av = a.result[key]; bv = b.result[key]; }
  else if (key === 'aiEvaluation') { av = state.aiEvaluations?.[a.creator.id]?.fitScore; bv = state.aiEvaluations?.[b.creator.id]?.fitScore; }
  else if (key === 'liveSettlement') { av = getLiveSettlement(a.creator)?.min; bv = getLiveSettlement(b.creator)?.min; }
  else if (key === 'skincare') { av = a.creator.productSampleSize ? a.creator.skincareHits / a.creator.productSampleSize : null; bv = b.creator.productSampleSize ? b.creator.skincareHits / b.creator.productSampleSize : null; }
  else if (columns.find(column => column.key === key)?.numeric) { av = parseRange(metricValue(a.creator, key))?.min; bv = parseRange(metricValue(b.creator, key))?.min; }
  else if (key === 'capturedAt') { av = Date.parse(a.creator.capturedAt); bv = Date.parse(b.creator.capturedAt); }
  else { av = a.creator[key]; bv = b.creator[key]; }
  const emptyA = av === null || av === undefined || av === '' || (typeof av === 'number' && !Number.isFinite(av));
  const emptyB = bv === null || bv === undefined || bv === '' || (typeof bv === 'number' && !Number.isFinite(bv));
  if (emptyA !== emptyB) return emptyA ? 1 : -1;
  const direction = view.sort.direction === 'asc' ? 1 : -1;
  return direction * (typeof av === 'number' && typeof bv === 'number' ? av - bv : String(av ?? '').localeCompare(String(bv ?? ''), 'zh-CN', { numeric: true }));
}

function render() {
  const rows = scoreRows();
  const chosenConfig = config();
  updateSelect('filter-category', [...new Set(rows.map(row => row.creator.category).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN')), '全部类目');
  updateSelect('filter-period', [...new Set(rows.map(row => row.creator.period || '__missing__'))].sort(), '全部统计周期');
  view.filters.category = $('filter-category').value; view.filters.period = $('filter-period').value;
  text('nav-count', numberLabel(rows.length)); text('metric-total', numberLabel(rows.length));
  text('metric-high', numberLabel(rows.filter(row => ['S', 'A'].includes(row.result.grade)).length));
  text('metric-pending', numberLabel(rows.filter(row => row.result.grade === '待核实').length));
  text('mode-label', view.demo ? '演示数据 · 独立预览' : '本机数据');
  text('demo-toggle', view.demo ? '返回真实数据' : '查看演示');
  $('demo-banner').hidden = !view.demo;
  $('open-scan').disabled = view.demo || isAiRunning(); $('empty-scan').disabled = view.demo || isAiRunning();
  $('import-json').disabled = view.demo; $('export-json').disabled = view.demo;
  const configured = chosenConfig.configured && chosenConfig.category;
  text('rules-status', configured ? '已配置' : '未设置');
  $('rules-status').className = `badge ${configured ? 'badge-success' : 'badge-neutral'}`;
  text('rules-category', configured ? chosenConfig.category : '先定义你的目标达人');
  const price = chosenConfig.productPrice ? `商品 ¥${chosenConfig.productPrice}` : '售价未设置';
  const settlement = `直播结算 ${compactMoney(chosenConfig.minSettlement || 0)}–${compactMoney(chosenConfig.maxSettlement ?? Infinity)}`;
  text('rules-description', configured ? `${price} · ${settlement}${view.demo ? ' · 演示规则' : ''}` : '设置类目、价格带与数据门槛后生成适配评级。');
  renderScan(); renderAiDialog(); renderTable(rows);
}
function renderTable(scoredRows = scoreRows()) {
  const rows = filteredRows(scoredRows).sort(compareRows);
  view.rows = rows;
  const pageCount = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  view.page = Math.min(view.page, pageCount - 1);
  const pageRows = rows.slice(view.page * PAGE_SIZE, (view.page + 1) * PAGE_SIZE);
  const currentColumns = visibleColumns();
  const header = el('tr'), selectHeader = el('th');
  const selectAll = el('input'); selectAll.type = 'checkbox'; selectAll.setAttribute('aria-label', '选择当前页所有达人');
  const selectedCount = pageRows.filter(row => view.selected.has(row.creator.id)).length;
  selectAll.checked = pageRows.length > 0 && selectedCount === pageRows.length;
  selectAll.indeterminate = selectedCount > 0 && selectedCount < pageRows.length;
  selectAll.disabled = pageRows.length === 0;
  selectAll.addEventListener('change', () => { for (const row of pageRows) { if (selectAll.checked) view.selected.add(row.creator.id); else view.selected.delete(row.creator.id); } renderTable(); });
  selectHeader.append(selectAll); header.append(selectHeader);
  for (const column of currentColumns) {
    const th = el('th', column.key === 'name' ? 'name-col' : '');
    if (column.key === 'source') th.textContent = column.label;
    else {
      th.classList.add('sortable');
      const current = column.key === view.sort.key;
      th.setAttribute('aria-sort', current ? view.sort.direction === 'asc' ? 'ascending' : 'descending' : 'none');
      const button = el('button', `sort-button${current ? ' current' : ''}`); button.type = 'button';
      button.append(document.createTextNode(column.label), el('span', 'sort-indicator', current ? view.sort.direction === 'asc' ? '↑' : '↓' : '↕'));
      button.addEventListener('click', () => { view.sort = { key: column.key, direction: current && view.sort.direction === 'desc' ? 'asc' : 'desc' }; view.page = 0; renderTable(); });
      th.append(button);
    }
    header.append(th);
  }
  $('table-head').replaceChildren(header);
  const body = document.createDocumentFragment();
  const nameCounts = new Map();
  for (const creator of sourceCreators()) {
    const name = creator.name?.trim();
    if (name) nameCounts.set(name, (nameCounts.get(name) || 0) + 1);
  }
  for (const row of pageRows) {
    const { creator, result } = row;
    const tr = el('tr', view.selected.has(creator.id) ? 'selected' : '');
    const selection = el('td'), check = el('input'); check.type = 'checkbox'; check.checked = view.selected.has(creator.id); check.setAttribute('aria-label', `选择${creator.name}`);
    check.addEventListener('change', () => { if (check.checked) view.selected.add(creator.id); else view.selected.delete(creator.id); renderTable(); }); selection.append(check); tr.append(selection);
    for (const column of currentColumns) {
      const cell = el('td', column.key === 'name' ? 'name-col' : '');
      if (column.key === 'name') {
        const identity = el('div', 'creator-identity'), details = el('div'), name = el('button', 'creator-name', creator.name);
        name.type = 'button'; name.title = creator.name; name.addEventListener('click', () => openDetail(row));
        const metadata = el('span', 'creator-meta', view.demo ? '演示达人 · 虚构示例' : [creator.location, creator.contentType].filter(Boolean).join(' · ') || '精选联盟达人');
        details.append(name, metadata);
        if ((nameCounts.get(creator.name?.trim()) || 0) > 1) {
          const warning = el('span', 'duplicate-warning', '同名记录 · 请核对');
          warning.title = '同名可能是同一达人，也可能是不同达人；未自动合并。'; details.append(warning);
        }
        identity.append(el('span', 'creator-avatar', [...creator.name].slice(0, 1).join('')), details); cell.append(identity);
      } else if (column.key === 'wechat') {
        cell.classList.add('wechat-column'); cell.append(wechatControl(creator));
      } else if (column.key === 'score') {
        const value = el('div', 'score-cell');
        value.append(el('span', 'score-number', result.score === null ? '—' : result.score), gradeBadge(result.grade));
        cell.append(value); cell.title = result.reasons.join('；');
      } else if (column.key === 'aiEvaluation') {
        const assessment = state.aiEvaluations?.[creator.id];
        if (assessment) {
          const value = el('div', 'score-cell');
          value.append(el('span', 'score-number', assessment.fitScore), el('span', 'grade-badge grade-pending', assessment.priority));
          cell.append(value); cell.title = assessment.summary || '打开达人详情查看 AI 评估依据。';
        } else { cell.textContent = '未评估'; cell.classList.add('missing-value'); }
      } else if (column.key === 'productPrices') {
        const prices = Array.isArray(creator.observedProductPrices) ? creator.observedProductPrices : [];
        cell.textContent = prices.length ? prices.join('、') : '待核实';
        cell.title = prices.length ? `已读价格样本：${prices.join('、')}；仅反映可确认的当前页商品。` : '没有读取到可明确识别的商品价格样本。';
      } else if (column.key === 'liveSettlement') {
        cell.textContent = liveSettlementLabel(creator);
        if (!creator.liveSettlement && getLiveSettlement(creator)) cell.title = '由同周期全部带货结算额 × 直播结算占比推算，保留上下限；不等同页面直接提供的直播结算额。';
      } else if (column.key === 'skincare') {
        const sample = Number(creator.productSampleSize), hits = creator.skincareHits;
        if (sample > 0 && hits !== null && hits !== undefined) { cell.textContent = `${hits} / ${sample}`; cell.append(el('span', 'metric-secondary', `仅已读样本${creator.productTotal ? ` · 共${creator.productTotal}件` : ''}`)); cell.title = '已读商品中的护肤关键词命中数量，不代表完整历史。'; }
        else cell.append(el('span', 'missing-value', '待采集'));
      } else if (column.key === 'coverage') {
        const value = el('div', 'coverage-cell'), track = el('span', 'coverage-track'), fill = el('span');
        fill.style.width = `${Math.max(0, Math.min(100, result.coverage))}%`; track.append(fill);
        value.append(track, document.createTextNode(result.grade === '待配置' ? '待配置' : `${result.coverage}%`)); cell.append(value);
        cell.title = result.missing.length ? `待核实：${result.missing.join('、')}` : '评分所需数据完整';
      } else if (column.key === 'source') {
        const url = view.demo ? null : safeProfileUrl(creator.profileUrl);
        if (url) { const link = el('a', 'row-link', '查看主页'); link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer'; cell.append(link); }
        else cell.append(el('span', 'missing-value', view.demo ? '演示示例' : '来源缺失'));
      } else if (column.key === 'capturedAt') { cell.textContent = formatDate(creator.capturedAt); cell.title = absoluteDate(creator.capturedAt); }
      else {
        cell.textContent = displayValue(metricValue(creator, column.key));
        if (!metricValue(creator, column.key)) cell.classList.add('missing-value');
        if (column.key === 'avgPrice' && creator.avgPrice) cell.textContent = /^[¥￥]/.test(creator.avgPrice) ? creator.avgPrice : `¥ ${creator.avgPrice}`;
        cell.title = displayValue(metricValue(creator, column.key));
      }
      tr.append(cell);
    }
    body.append(tr);
  }
  $('table-body').replaceChildren(body);
  $('creator-table').hidden = rows.length === 0;
  $('empty-state').hidden = rows.length > 0;
  const hasSource = scoredRows.length > 0;
  text('empty-title', hasSource ? '没有符合当前筛选的达人' : '从第一批合适的达人开始');
  text('empty-description', hasSource ? '调整评级、类目或统计周期，查看更多已收录的达人。' : '先设置选人条件，再从已登录的精选联盟页面扫描达人。采集结果会自动整理在这里。');
  $('empty-actions').hidden = hasSource;
  text('result-count', `${numberLabel(rows.length)} 位达人${hasSource && rows.length !== scoredRows.length ? ` / 共 ${numberLabel(scoredRows.length)} 位` : ''}`);
  const anyFilter = Object.values(view.filters).some(Boolean);
  $('reset-filters').hidden = !anyFilter;
  const selected = sourceCreators().filter(c => view.selected.has(c.id)).length;
  $('selection-bar').hidden = selected === 0; text('selection-count', `已选 ${selected} 位达人`);
  text('page-description', `${rows.length ? view.page * PAGE_SIZE + 1 : 0}–${Math.min((view.page + 1) * PAGE_SIZE, rows.length)} / ${numberLabel(rows.length)}`);
  $('previous-page').disabled = view.page === 0; $('next-page').disabled = view.page >= pageCount - 1;
  $('export-csv').disabled = rows.length === 0 && selected === 0;
}

const scanStatusLabels = { idle: '尚未开始扫描', starting: '准备扫描', running: '正在扫描', scanning: '正在扫描', enriching: '正在补充达人详情', stopping: '正在停止', stopped: '扫描已停止', paused: '扫描已暂停', completed: '扫描完成', complete: '扫描完成', done: '扫描完成', error: '扫描遇到问题', interrupted: '扫描已中断' };
function renderScan() {
  const scan = state.scan || {}, active = isRunning(), status = scanStatusLabels[scan.status] || '扫描记录';
  $('scan-summary').hidden = view.demo || !scan.status || scan.status === 'idle';
  text('scan-status-text', status); text('scan-message', scan.message || '');
  $('scan-dot').classList.toggle('active', active);
  text('scan-panel-status', status); text('scan-panel-badge', active ? '进行中' : scan.status === 'idle' ? '待开始' : '已结束');
  $('scan-panel-badge').className = `badge ${active ? 'badge-success' : 'badge-neutral'}`;
  text('scan-panel-message', scan.message || '扫描结果会按达人去重，自动更新到候选库。');
  const stats = [['已扫描批次', scan.pages ?? 0], ['已发现达人', scan.discovered ?? 0], ['已读取详情', scan.enriched ?? 0], ['已跳过无微信', scan.skippedNoWechat ?? 0], ['未核实未保存', scan.skippedUnverified ?? 0]];
  $('scan-stats').replaceChildren(...stats.map(([label, value]) => { const item = el('div'); item.append(el('dt', '', label), el('dd', '', numberLabel(value))); return item; }));
  const issues = Array.isArray(scan.issues) ? scan.issues : [];
  $('scan-issues').hidden = issues.length === 0;
  $('scan-issue-list').replaceChildren(...issues.slice(-20).map(issue => el('li', '', String(issue))));
  $('stop-scan').disabled = !active || view.demo;
  $('start-scan').disabled = active || isAiRunning() || view.demo || !runtimeAvailable() || platformFilterState.loading || !platformFilterState.ready || platformFilterState.tabId !== Number($('source-tab').value);
  $('source-tab').disabled = active; $('refresh-tabs').disabled = active || platformFilterState.loading || !runtimeAvailable();
}
function renderAiDialog() {
  const settings = state.aiSettings || { ...DEFAULT_AI_SETTINGS, apiKey: '' };
  const status = state.aiStatus || { status: 'idle', completed: 0, total: 0, message: '' };
  const labels = { idle: '尚未开始 AI 评估', running: '正在评估候选人', completed: 'AI 评估完成', stopped: 'AI 评估已停止', interrupted: '上次评估中断', error: 'AI 评估遇到问题' };
  const active = isAiRunning();
  const total = Number(status.total) || 0, completed = Number(status.completed) || 0;
  const pendingAiCount = unevaluatedRows(scoreRows(), state.aiEvaluations).length;
  let endpointHost = '腾讯云接口';
  try { endpointHost = new URL(settings.baseUrl).hostname; } catch { /* Invalid saved values are corrected in settings. */ }
  text('ai-settings-status', settings.apiKey ? `已配置：${settings.model} · ${endpointHost}` : '尚未配置 API Key');
  text('ai-progress-title', labels[status.status] || 'AI 评估记录');
  text('ai-progress-count', `${numberLabel(completed)} / ${numberLabel(total)}`);
  text('ai-progress-message', status.message || `候选人数：${numberLabel(state.creators.length)}。开始后会按批次逐步保存结果。`);
  $('ai-progress-bar').max = Math.max(1, total); $('ai-progress-bar').value = Math.min(completed, total);
  text('start-ai-evaluation', `评估未评估达人（${numberLabel(pendingAiCount)}）`);
  $('start-ai-evaluation').disabled = !runtimeAvailable() || view.demo || !pendingAiCount || !settings.apiKey || active || isRunning();
  $('rerun-ai-evaluation').disabled = !runtimeAvailable() || view.demo || !state.creators.length || !settings.apiKey || active || isRunning();
  $('stop-ai-evaluation').disabled = !activeAiController;
  $('save-ai-settings').disabled = active;
}

function openAiDialog() {
  if (view.demo) return toast('AI 评估仅对本机真实候选资料开放。');
  const settings = state.aiSettings || { ...DEFAULT_AI_SETTINGS, apiKey: '' };
  $('ai-base-url').value = settings.baseUrl || DEFAULT_AI_SETTINGS.baseUrl;
  $('ai-model').value = settings.model || DEFAULT_AI_SETTINGS.model;
  $('ai-api-key').value = '';
  $('ai-evaluation-prompt').value = settings.evaluationPrompt || DEFAULT_EVALUATION_PROMPT;
  $('ai-api-key').placeholder = settings.apiKey ? '已配置；留空保留当前密钥' : '请输入腾讯云 API Key';
  renderAiDialog();
  activateDialog('ai-dialog');
}

async function saveAiSettingsFromForm(event) {
  event.preventDefault();
  try {
    if (!runtimeAvailable()) throw new Error('请在 Edge 加载扩展后配置并调用腾讯云接口。');
    const previousPrompt = validateAiSettings(state.aiSettings).evaluationPrompt;
    const settings = mergeAiSettings(state.aiSettings, {
      baseUrl: $('ai-base-url').value,
      model: $('ai-model').value,
      apiKey: $('ai-api-key').value.trim(),
      evaluationPrompt: $('ai-evaluation-prompt').value
    });
    const promptChanged = settings.evaluationPrompt !== previousPrompt;
    const originPermission = `${new URL(settings.baseUrl).origin}/*`;
    if (!await chrome.permissions.request({ origins: [originPermission] })) throw new Error('未获得该腾讯云域名的访问权限，接口设置未保存。');
    await saveAiData({ aiSettings: settings });
    state.aiSettings = settings;
    $('ai-api-key').value = '';
    $('ai-api-key').placeholder = '已配置；留空保留当前密钥';
    renderAiDialog();
    toast(promptChanged ? '评估提示词已更新，将按新提示词全量重评。' : '腾讯云 AI 接口设置已保存在本机。');
    if (promptChanged && state.creators.length) void startAiEvaluation({ automatic: true, all: true });
    else if (state.scan?.status === 'completed' && unevaluatedRows(scoreRows(), state.aiEvaluations).length) void startAiEvaluation({ automatic: true });
  } catch (error) { text('ai-settings-status', error.message || String(error)); }
}

function aiCreatorInput(row, index) {
  const { creator: c } = row;
  return {
    ref: `R${index + 1}`,
    metrics: {
      category: c.category, creatorLevel: c.creatorLevel, contentType: c.contentType,
      followers: c.followers, period: c.period, settlement: c.settlement, liveSettlement: liveSettlementLabel(c),
      liveShare: c.liveShare, gpm: c.gpm, liveSessions: c.liveSessions, avgPrice: c.avgPrice,
      observedProductPrices: (c.observedProductPrices || []).slice(0, 20), productNames: (c.productNames || []).slice(0, 40), skincareHits: c.skincareHits,
      productSampleSize: c.productSampleSize, productTotal: c.productTotal, scene: c.scene, scenePeriod: c.scenePeriod,
      dataIssues: (c.issues || []).slice(0, 8)
    }
  };
}

async function startAiEvaluation({ automatic = false, all = false } = {}) {
  if (view.demo) return toast('演示资料不会发送给 AI。');
  if (!runtimeAvailable()) return toast('请在 Edge 加载扩展后使用 AI 评估。');
  if (isRunning()) return toast('请等当前扫描结束后再开始 AI 评估。');
  const rows = all ? scoreRows() : unevaluatedRows(scoreRows(), state.aiEvaluations);
  if (!rows.length) return automatic ? undefined : toast(all ? '候选库为空，暂无可重新评估的达人。' : '所有候选人都已有 AI 评估，无需重复评估。');
  let settings;
  try { settings = validateAiSettings(state.aiSettings); }
  catch (error) { return text('ai-progress-message', error.message); }
  if (!settings.apiKey) return text('ai-progress-message', '请先保存腾讯云 API Key。');
  const controller = new AbortController(), runId = `ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  activeAiController = controller;
  state.aiStatus = { status: 'running', runId, total: rows.length, completed: 0, message: `准备使用${all ? '新提示词全量重评' : '增量评估'}；共 ${rows.length} 位候选人，已有结果在对应达人重评成功前会保留。`, startedAt: new Date().toISOString() };
  try {
    await saveAiData({ aiStatus: state.aiStatus });
    renderAiDialog(); renderScan();
    const batchSize = 8;
    for (let offset = 0; offset < rows.length; offset += batchSize) {
      if (controller.signal.aborted) throw new DOMException('已停止', 'AbortError');
      const batch = rows.slice(offset, offset + batchSize), records = batch.map(aiCreatorInput);
      const evaluated = await requestAiEvaluationBatch({ settings, creators: records, signal: controller.signal });
      const nextEvaluations = { ...(state.aiEvaluations || {}) }, evaluatedAt = new Date().toISOString();
      for (let index = 0; index < batch.length; index++) {
        const item = evaluated.get(`R${index + 1}`);
        nextEvaluations[batch[index].creator.id] = { ...item, model: settings.model, evaluatedAt };
      }
      state.aiEvaluations = nextEvaluations;
      const completed = Math.min(offset + batch.length, rows.length);
      state.aiStatus = { ...state.aiStatus, completed, message: `已评估 ${completed} / ${rows.length} 位；结果逐批保存在本机。` };
      await saveAiData({ aiEvaluations: nextEvaluations, aiStatus: state.aiStatus });
      renderTable(); renderAiDialog();
    }
    state.aiStatus = { ...state.aiStatus, status: 'completed', message: `已完成 ${rows.length} 位候选人的 AI 评估。`, finishedAt: new Date().toISOString() };
    await saveAiData({ aiStatus: state.aiStatus });
    toast(all ? `已按当前提示词重新评估全部 ${rows.length} 位达人；原结果已逐批更新。` : `AI 已评估 ${rows.length} 位新候选人；已有评估已保留。`);
  } catch (error) {
    const stopped = controller.signal.aborted || error?.name === 'AbortError';
    state.aiStatus = { ...state.aiStatus, status: stopped ? 'stopped' : 'error', message: stopped ? `已停止；已保存 ${state.aiStatus.completed || 0} 位已完成评估。` : error?.message || String(error), finishedAt: new Date().toISOString() };
    await saveAiData({ aiStatus: state.aiStatus });
  } finally {
    if (activeAiController === controller) activeAiController = null;
    renderAiDialog(); renderScan(); renderTable();
  }
}

async function refreshSourceTabs() {
  const select = $('source-tab'), previous = select.value;
  try {
    const tabs = await getSourceTabs();
    sourceTabs = new Map(tabs.map(tab => [Number(tab.id), tab]));
    select.replaceChildren(new Option(tabs.length ? '选择已打开的精选联盟页面' : '未找到精选联盟页面，请先打开达人广场', ''), ...tabs.map(tab => new Option(tab.title || '精选联盟', String(tab.id))));
    if (tabs.some(tab => String(tab.id) === previous)) select.value = previous;
    else if (tabs.length) select.value = String((tabs.find(tab => /daren-square/.test(tab.url || '')) || tabs[0]).id);
    renderScan();
  } catch (error) { showError('scan-error', error); }
}
async function discoverPlatformFilters() {
  const container = $('platform-filter-options'), tabId = Number($('source-tab').value);
  const sequence = ++platformFilterSequence;
  const isCurrent = () => sequence === platformFilterSequence && tabId === Number($('source-tab').value);
  if (isRunning()) {
    platformFilterState = { ...platformFilterState, tabId, loading: false, ready: false };
    container.replaceChildren(el('p', 'field-help', '扫描正在进行，暂不重复读取筛选项。等扫描结束后点击“刷新”即可重新读取。'));
    renderScan();
    return;
  }
  platformFilterState = { tabId, groups: [], selected: new Map(), ready: false, loading: runtimeAvailable() && Boolean(tabId) };
  renderScan();
  container.replaceChildren(el('p', 'field-help', '正在读取精选联盟的可选筛选项…'));
  if (!runtimeAvailable() || !tabId) { container.replaceChildren(el('p', 'field-help', '选择已打开的达人广场后读取筛选选项。')); return; }
  const sourceUrl = sourceTabs.get(tabId)?.url;
  if (sourceUrl && safeProfileUrl(sourceUrl)) {
    platformFilterState = { tabId, groups: [], selected: new Map(), ready: true, loading: false, profile: true };
    container.replaceChildren(el('p', 'field-help', '当前为单个达人主页，扫描将直接读取该达人，无需同步广场筛选。'));
    renderScan();
    return;
  }
  try {
    const response = await chrome.runtime.sendMessage({ type: 'CREATOR_FILTER_DISCOVER', tabId });
    if (!isCurrent()) return;
    if (!response?.ok) throw new Error(response?.error || '无法读取来源页筛选项');
    const groups = response.groups || [];
    const selected = new Map();
    for (const item of response.selected || []) {
      const values = selected.get(item.key) || new Set();
      for (const value of item.values || []) values.add(value);
      selected.set(item.key, values);
    }
    // Prefer the user's existing platform selections. New level/settlement
    // defaults are only proposed when that group is not already selected.
    for (const group of groups) {
      if (group.kind === 'category-preset' && selected.has(group.key)) {
        selected.set(group.key, new Set([...selected.get(group.key)].map(value => String(value).replace(/\s+/g, ''))));
      }
      if (selected.has(group.key) || group.unsupported) continue;
      const defaults = group.key === '达人等级' ? /^(?:L|LV)[0-2]$/i : group.key === '直播结算总额' ? /^10w[-–—]100w$/i : group.kind === 'category-preset' ? /^个护家清\/个人护理$/ : null;
      if (defaults) {
        const matches = (group.options || []).filter(option => defaults.test(option.value)).map(option => option.value);
        if (matches.length) selected.set(group.key, new Set(matches));
      }
    }
    platformFilterState = { tabId, groups, selected, ready: true, loading: true };
    container.replaceChildren();
    if (!groups.length) { container.append(el('p', 'field-help', '没有识别到筛选选项，请在达人广场确认页面已经加载。')); platformFilterState.ready = false; return; }
    for (const group of groups) {
      const section = el('fieldset', 'platform-filter-group'), legend = el('legend', '', group.label);
      section.append(legend);
      if (group.unsupported || group.kind === 'unsupported') {
        const existing = [...(selected.get(group.key) || [])];
        section.append(el('p', 'field-help', `${group.reason || '请在精选联盟原页面设置此项。'}${existing.length ? ` 当前已选：${existing.join('、')}` : ''}`));
      } else {
        const options = el('div', 'platform-filter-choices');
        const values = selected.get(group.key) || new Set(); selected.set(group.key, values);
        if (group.kind === 'category-preset') {
          const other = [...values].filter(value => !(group.options || []).some(option => option.value === value));
          section.append(el('p', 'field-help', `仅支持自动选择个人护理；其他类目请在精选联盟设置。${other.length ? ` 当前来源页已选：${other.join('、')}，将保留；请勿同时勾选个人护理。` : '已有类目不会被覆盖或自动取消。'}`));
        }
        for (const option of group.options || []) {
          const label = el('label', 'platform-filter-choice'), box = el('input');
          box.type = 'checkbox'; box.checked = values.has(option.value); box.value = option.value;
          if (group.kind === 'toggle') {
            box.setAttribute('role', 'switch');
            box.setAttribute('aria-label', group.label);
          }
          box.addEventListener('change', () => { if (box.checked) values.add(option.value); else values.delete(option.value); });
          label.append(box, document.createTextNode(option.label)); options.append(label);
        }
        if (!options.children.length) options.append(el('span', 'field-help', '当前页面没有返回可选项。'));
        section.append(options);
      }
      container.append(section);
    }
  } catch (error) {
    if (!isCurrent()) return;
    platformFilterState.ready = false;
    if (isRunning() && /扫描中不能读取筛选项/.test(error.message)) {
      container.replaceChildren(el('p', 'field-help', '扫描正在进行，暂不重复读取筛选项。等扫描结束后点击“刷新”即可重新读取。'));
    } else {
      container.replaceChildren(el('p', 'form-error', `筛选项读取失败：${error.message}`));
    }
  } finally {
    if (sequence === platformFilterSequence) { platformFilterState.loading = false; renderScan(); }
  }
}
function applyScanFilters(options) {
  if (!platformFilterState.ready || platformFilterState.tabId !== options.tabId) throw new Error('请先选择来源页面并读取筛选项，再开始扫描。');
  if (platformFilterState.profile) return;
  options.platformFilters = platformFilterState.groups.filter(group => !group.unsupported && group.kind !== 'unsupported').map(group => ({ key: group.key, values: [...(platformFilterState.selected.get(group.key) || [])] }));
  for (const [key, values] of platformFilterState.selected) if (!options.platformFilters.some(group => group.key === key)) options.platformFilters.push({ key, values: [...values] });
}
async function openScan() {
  if (view.demo) return toast('请先返回真实数据，再开始扫描。');
  $('scan-error').hidden = true;
  $('scan-environment').hidden = runtimeAvailable();
  text('scan-environment', '当前为普通网页预览。请在 Edge 加载扩展后扫描；此处可先查看表格和评分演示。');
  activateDialog('scan-dialog'); renderScan(); await refreshSourceTabs(); await discoverPlatformFilters();
}

function buildWeightFields() {
  const items = Object.entries(weightLabels).map(([key, label]) => {
    const field = el('label', 'field weight-field', label), wrap = el('div'), input = el('input');
    input.type = 'number'; input.name = `weight-${key}`; input.min = '0'; input.max = '100'; input.step = '1'; input.required = true;
    wrap.append(input, el('span', '', '权重')); field.append(wrap); return field;
  });
  $('weight-fields').replaceChildren(...items);
}
function completeBusinessFields() {
  const scanFilters = el('section', 'platform-filters');
  scanFilters.append(el('h3', '', '精选联盟筛选条件'), el('p', 'field-help', '读取来源页选项后选择；未支持自动同步的项目需在原页面设置，扫描前会校验。'), el('div', '', ''));
  scanFilters.lastChild.id = 'platform-filter-options';
  $('scan-details').closest('.checkbox-label').before(scanFilters);
  $('scan-pages').value = '10';
  $('scan-creators').value = '30';
  $('scan-creators').closest('label').append(el('small', '', '目标最多 30 条；主页标识可能变化，同名记录需人工核对。'));
  const form = $('rules-form');
  const categoryInput = form.elements.category;
  const categorySelect = el('select'); categorySelect.name = 'category'; categorySelect.required = true;
  for (const category of ['个护家清', '美妆', '母婴宠物', '食品饮料', '智能家居', '服饰内衣', '医疗健康']) categorySelect.add(new Option(category, category));
  categoryInput.replaceWith(categorySelect);
  categorySelect.closest('label').querySelector('small').textContent = '商品所属的大类；具体的个人护理等子类在扫描筛选中设置。';
  const makeField = (name, label, placeholder, min = '0') => {
    const field = el('label', 'field', label), input = el('input');
    input.name = name; input.type = 'number'; input.min = min; input.step = name === 'productPrice' ? '0.01' : '1'; input.placeholder = placeholder;
    field.append(input); return field;
  };
  const productGrid = el('div', 'form-grid');
  productGrid.append(makeField('productPrice', '商品售价（元）', '例如：99', '0.01'), el('p', 'field-help', '以已读取商品价格样本中落入目标价格带的比例作为参考；不足时标待核实。'));
  const productSection = form.querySelector('fieldset');
  productSection.insertBefore(productGrid, productSection.querySelectorAll('.form-grid')[1]);
  const thresholdGrid = form.elements.minSettlement.closest('.form-grid');
  form.elements.minSettlement.closest('label').firstChild.textContent = '最低直播结算总额（元）';
  const maximum = makeField('maxSettlement', '最高直播结算总额（元）', '不限');
  thresholdGrid.insertBefore(maximum, form.elements.minLiveSessions.closest('label'));
  const help = form.elements.minSettlement.closest('fieldset').querySelector('.field-help');
  help.textContent = '直播结算优先使用页面原值；只有同周期总额和直播占比齐全时才推算区间。10万–100万为当前业务范围，可随时调整。';
  const explanation = document.querySelector('.rule-explanation p');
  explanation.textContent = '重点参考个人护理商品样本、价格带、平均在线 200 人和人均观看 5 分钟；单场商品销量达到 250 件也是参考项。当前尚未找到可靠的单场商品销量，达人通常会标为“待核实”。缺失项按零分贡献，不提高其他项目的得分。';
  text('table-footnote', '评分辅助选人；商品信息仅表示已读取的样本，未识别到单场销量时显示待核实。');
  text('empty-title', '开始寻找适合 99 元护肤品的达人');
  document.querySelector('.data-note').textContent = '评分参考直播表现和已读商品样本；平均在线 200 人、人均观看 5 分钟为经验参考，缺失数据不会推测补全。';
  const weights = $('weight-fields').closest('fieldset');
  weights.hidden = true;
  form.querySelector('.dialog-header p:last-child').textContent = '参考直播表现及商品样本，平台筛选条件在扫描面板选择。';
  form.elements.priceMin.closest('label').firstChild.textContent = '商品价格带下限（元）';
  form.elements.priceMax.closest('label').firstChild.textContent = '商品价格带上限（元）';
  form.elements.priceMin.required = true; form.elements.priceMax.required = true;
  $('filter-coverage').setAttribute('aria-label', '评分资料覆盖率');
  $('filter-coverage').options[0].textContent = '全部资料覆盖率';
  $('filter-coverage').options[1].textContent = '评分资料齐全';
  $('filter-coverage').options[2].textContent = '评分资料待补充';
}
function openRules() {
  const form = $('rules-form'), selected = config();
  if (![...form.elements.category.options].some(option => option.value === selected.category) && selected.category) form.elements.category.add(new Option(selected.category, selected.category));
  form.elements.category.value = selected.category || '个护家清';
  form.elements.contentType.value = selected.contentType || '不限';
  for (const key of numberFields) form.elements[key].value = selected[key] ?? '';
  for (const key of Object.keys(weightLabels)) form.elements[`weight-${key}`].value = selected.weights[key];
  $('rules-error').hidden = true; activateDialog('rules-dialog');
}
async function submitRules(event) {
  event.preventDefault();
  const form = $('rules-form');
  if (!form.reportValidity()) return;
  try {
    const next = { ...config(), version: 2, configured: true, category: form.elements.category.value.trim(), contentType: form.elements.contentType.value, weights: { ...config().weights } };
    for (const key of numberFields) next[key] = form.elements[key].value === '' ? null : Number(form.elements[key].value);
    for (const key of Object.keys(weightLabels)) next.weights[key] = Number(form.elements[`weight-${key}`].value);
    if (!next.category) throw new Error('请填写目标商品类目。');
    if (next.priceMin !== null && next.priceMax !== null && next.priceMin > next.priceMax) throw new Error('最低件单价不能大于最高件单价。');
    if (next.minSettlement !== null && next.maxSettlement !== null && next.minSettlement > next.maxSettlement) throw new Error('最低直播结算额不能高于最高直播结算额。');
    if (Object.values(next.weights).every(value => value === 0)) throw new Error('请至少为一项评分维度设置大于 0 的权重。');
    scoreCreator({}, next);
    if (view.demo) demoConfig = next; else { await saveConfig(next); state.config = next; }
    $('rules-dialog').close(); view.page = 0; render(); toast(view.demo ? '演示规则已更新，未修改真实数据。' : '评分规则已保存，全部达人已重新评分。');
  } catch (error) { showError('rules-error', error); }
}

function addFields(container, data) {
  const list = el('dl', 'detail-fields');
  for (const [label, value] of data) { const item = el('div'); item.append(el('dt', '', label), el('dd', '', displayValue(value))); list.append(item); }
  container.append(list);
}
function detailSection(label) { const section = el('section', 'detail-section'); section.append(el('h3', '', label)); return section; }
function openDetail({ creator: c, result: r }) {
  text('detail-name', c.name); text('detail-subtitle', view.demo ? '演示达人 · 虚构示例' : [c.location, c.contentType].filter(Boolean).join(' · ') || '精选联盟达人资料');
  const body = document.createDocumentFragment(), score = el('div', 'detail-score'), scoreValue = el('div', 'big-score'), description = el('div');
  scoreValue.append(el('strong', '', r.score === null ? '—' : r.score), gradeBadge(r.grade));
  description.append(el('small', '', '评分资料覆盖率'), el('p', '', r.grade === '待配置' ? '请先设置评分规则' : `${r.coverage}% · ${r.missing.length ? '仍有待核实项目' : '已核实启用项目'}`));
  score.append(scoreValue, description); body.append(score);
  const contact = detailSection('微信号');
  contact.append(wechatControl(c)); body.append(contact);
  const summary = detailSection('带货数据');
  addFields(summary, [['主推类目', c.category], ['带货方式', c.contentType], ['平均件单价（元）', c.avgPrice], ['全部带货结算额（元）', c.settlement], ['直播结算总额（元）', liveSettlementLabel(c)], ['直播结算占比', c.liveShare], ['直播 GPM（元）', c.gpm], ['直播场次', c.liveSessions], ['粉丝数', c.followers], ['所在地', c.location], ['带货统计周期', c.period], ['详情读取', c.verified ? '已读取主页可见资料' : '仅列表或尚待补充']]); body.append(summary);
  const skincare = detailSection('护肤商品样本');
  addFields(skincare, [['护肤关键词命中', c.skincareHits ?? '未读取'], ['已读商品样本数', c.productSampleSize ?? '未读取'], ['页面商品总数', c.productTotal ?? '未读取']]);
  addFields(skincare, [['已读商品价格样本', c.observedProductPrices?.length ? c.observedProductPrices.join('、') : '未读取'], ['达人等级', c.creatorLevel || '未读取']]);
  skincare.append(el('p', 'field-help', '仅依据已读商品名称中的护肤关键词。样本比例不等同完整带货历史，建议打开主页复核。')); body.append(skincare);
  const sceneSection = detailSection('场景分析 · 原始指标');
  const sceneLabels = { viewers: '看播人数', avgViewers: '场均看播人数', avgOnline: '场均在线人数', avgWatchDuration: '平均停留时长', conversionRate: '成交转化率', settlement: '场景结算额', gpm: '场景 GPM', transactions: '成交人数', liveSessions: '直播场次' };
  addFields(sceneSection, [['场景统计周期', c.scenePeriod], ...Object.entries(sceneLabels).filter(([key]) => c.scene?.[key] !== undefined && c.scene?.[key] !== '').map(([key, label]) => [label, c.scene[key]])]);
  sceneSection.append(el('p', 'field-help', '平均在线 200 人、人均观看 5 分钟作为经验参考；结合其他指标和统计周期一起判断。')); body.append(sceneSection);
  const dimensions = detailSection('适配度评分依据');
  if (!r.dimensions.length) dimensions.append(el('p', 'source-metadata', '配置商品类目和筛选条件后，这里会显示逐项得分与依据。'));
  for (const dimension of r.dimensions) {
    const item = el('div', 'dimension-row'), header = el('div'), title = el('span', '', dimension.label);
    title.append(el('small', '', `权重 ${dimension.weight}`));
    header.append(title, el('span', 'dimension-value', dimension.score === null ? '待核实' : `${Number(dimension.score.toFixed(1))} / 100`));
    item.append(header, el('p', '', dimension.reason)); dimensions.append(item);
  }
  body.append(dimensions);
  const assessment = state.aiEvaluations?.[c.id];
  if (assessment) {
    const aiSection = detailSection('AI 商务评估'), label = el('p', 'field-help', 'AI 输出仅作辅助判断；请结合来源页面和实际沟通核实。');
    aiSection.append(label);
    addFields(aiSection, [['AI 适配分', `${assessment.fitScore} / 100`], ['合作建议', assessment.priority], ['使用模型', assessment.model], ['评估时间', formatDate(assessment.evaluatedAt)]]);
    aiSection.append(el('p', 'ai-summary', assessment.summary || '未提供简要结论。'));
    for (const [heading, items] of [['优势', assessment.strengths], ['风险', assessment.risks], ['建议核实', assessment.followUp]]) {
      if (!items?.length) continue;
      const group = el('div', 'ai-detail-list'), title = el('strong', '', heading), list = el('ul');
      list.append(...items.map(item => el('li', '', item))); group.append(title, list); aiSection.append(group);
    }
    body.append(aiSection);
  }
  const warnings = [...new Set([...(r.hardFailures || []), ...r.missing.map(label => `${label}仍需核实`), ...(c.issues || [])])];
  if (warnings.length) { const section = detailSection('需要核实'); const list = el('ul', 'detail-notes'); list.append(...warnings.map(value => el('li', '', value))); section.append(list); body.append(section); }
  const evidence = Object.entries(c.evidence || {});
  if (evidence.length) {
    const section = detailSection('采集依据'), list = el('dl', 'evidence-list');
    for (const [label, value] of evidence) { const item = el('div'); item.append(el('dt', '', label), el('dd', '', value)); list.append(item); }
    section.append(list); body.append(section);
  }
  const provenance = detailSection('数据来源'), metadata = el('div', 'source-metadata');
  metadata.append(el('p', '', `采集时间：${absoluteDate(c.capturedAt)}（北京时间）`));
  metadata.append(el('p', '', `统计周期：${displayValue(c.period)}`));
  const source = view.demo ? null : safeSource(c.sourceUrl || c.profileUrl);
  if (source) { const p = el('p', '', '来源页面：'), link = el('a', '', '打开精选联盟来源页'); link.href = source; link.target = '_blank'; link.rel = 'noopener noreferrer'; p.append(link); metadata.append(p); }
  if (view.demo) metadata.append(el('p', '', '演示数据为虚构示例，不包含真实达人主页。'));
  provenance.append(metadata); body.append(provenance); $('detail-body').replaceChildren(body);
  const profile = view.demo ? null : safeProfileUrl(c.profileUrl), link = $('detail-source');
  if (profile) { link.href = profile; link.removeAttribute('aria-disabled'); link.textContent = '查看达人主页'; link.hidden = false; }
  else { link.removeAttribute('href'); link.setAttribute('aria-disabled', 'true'); link.hidden = true; }
  activateDialog('detail-dialog');
}

function download(content, filename, type) {
  const blob = new Blob([content], { type }), url = URL.createObjectURL(blob), link = el('a');
  link.href = url; link.download = filename; document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function filenameDate() { return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date()); }
function csvValue(raw) {
  let value = String(raw ?? '');
  if (/^[\s\u0000-\u001f]*[=+\-@]/.test(value) || /^[\t\r\n]/.test(value)) value = `'${value}`;
  return `"${value.replaceAll('"', '""')}"`;
}
function exportCsv() {
  const selected = view.selected.size ? scoreRows().filter(row => view.selected.has(row.creator.id)).sort(compareRows) : view.rows;
  if (!selected.length) return toast('当前没有可导出的达人。');
  const headers = ['数据类型', '达人名称', '微信号', '微信读取状态', '适配分', '评级', '评分资料覆盖率', 'AI适配分', 'AI合作建议', 'AI评语', '主推类目', '达人等级', '商品价格样本', '带货方式', '平均件单价（元）', '全部带货结算额（元）', '直播结算总额（元，含推算标记）', '直播结算占比', '直播GPM（元）', '直播场次', '粉丝数', '护肤关键词命中数', '已读商品样本数', '页面商品总数', '场景看播人数', '场景场均在线', '场景停留时长', '场景成交转化率', '场景统计周期', '带货统计周期', '采集时间（北京时间）', '评分依据', '待核实项', '达人主页'];
  const rows = selected.map(({ creator: c, result: r }) => { const ai = view.demo ? null : state.aiEvaluations?.[c.id]; return [view.demo ? '虚构演示数据' : '本机采集数据', c.name, wechatValue(c), wechatStatusLabel(c), r.score, r.grade, `${r.coverage}%`, ai?.fitScore ?? '', ai?.priority || '', ai?.summary || '', c.category, c.creatorLevel, (c.observedProductPrices || []).join('、'), c.contentType, c.avgPrice, c.settlement, liveSettlementLabel(c), c.liveShare, c.gpm, c.liveSessions, c.followers, c.skincareHits, c.productSampleSize, c.productTotal, c.scene?.viewers, c.scene?.avgOnline, c.scene?.avgWatchDuration, c.scene?.conversionRate, c.scenePeriod, c.period, absoluteDate(c.capturedAt), r.reasons.join('；'), [...r.missing, ...(c.issues || [])].join('；'), view.demo ? '演示数据无真实主页' : safeProfileUrl(c.profileUrl) || '']; });
  download('\ufeff' + [headers, ...rows].map(row => row.map(csvValue).join(',')).join('\r\n'), `${view.demo ? '演示数据-' : ''}达人筛选-${filenameDate()}.csv`, 'text/csv;charset=utf-8');
  toast(`已导出 ${selected.length} 位${view.demo ? '演示' : ''}达人。`);
}
function exportBackup() {
  if (view.demo) return toast('演示数据不写入真实备份。');
  download(JSON.stringify({ format: 'creator-selection-desk', version: 1, exportedAt: new Date().toISOString(), creators: state.creators, config: state.config, aiEvaluations: state.aiEvaluations || {} }, null, 2), `达人库备份-${filenameDate()}.json`, 'application/json');
  toast('已导出达人库、评分规则与 AI 评估结果；腾讯云密钥不会导出。');
}
function sanitizeAiEvaluation(raw) {
  if (!raw || typeof raw !== 'object' || !Number.isInteger(raw.fitScore) || raw.fitScore < 0 || raw.fitScore > 100 || !['优先联系', '先小样测试', '谨慎观察'].includes(raw.priority)) return null;
  const list = value => Array.isArray(value) ? value.slice(0, 5).map(item => String(item).slice(0, 240)) : [];
  const evaluatedAt = typeof raw.evaluatedAt === 'string' && Number.isFinite(Date.parse(raw.evaluatedAt)) ? new Date(raw.evaluatedAt).toISOString() : null;
  return { fitScore: raw.fitScore, priority: raw.priority, summary: String(raw.summary || '').slice(0, 700), strengths: list(raw.strengths), risks: list(raw.risks), followUp: list(raw.followUp), model: String(raw.model || '').slice(0, 200), ...(evaluatedAt ? { evaluatedAt } : {}) };
}
async function importBackup(event) {
  const file = event.target.files?.[0]; event.target.value = '';
  if (!file || view.demo) return;
  if (isRunning()) return toast('请先停止扫描，再导入备份。');
  try {
    if (file.size > 10 * 1024 * 1024) throw new Error('备份文件不能超过 10 MB。');
    const parsed = JSON.parse(await file.text());
    const entries = Array.isArray(parsed) ? parsed : parsed.creators;
    if (!Array.isArray(entries) || entries.length > 10000) throw new Error('请选择有效的达人 JSON 备份，最多包含 10,000 位达人。');
    const creators = entries.map(sanitizeCreator).filter(c => c?.wechat && !c.id.startsWith('demo-'));
    if (!creators.length) throw new Error('备份中没有带有效微信号的真实达人。');
    const importResult = await saveCreators(creators);
    if (parsed.aiEvaluations && typeof parsed.aiEvaluations === 'object' && !Array.isArray(parsed.aiEvaluations)) {
      const validIds = new Set(creators.map(creator => creator.id)), imported = {};
      for (const [id, raw] of Object.entries(parsed.aiEvaluations).slice(0, 10000)) if (validIds.has(id)) { const safe = sanitizeAiEvaluation(raw); if (safe) imported[id] = safe; }
      if (Object.keys(imported).length) { state.aiEvaluations = { ...state.aiEvaluations, ...imported }; await saveAiData({ aiEvaluations: state.aiEvaluations }); }
    }
    await reload();
    const accepted = Number(importResult?.accepted ?? creators.length);
    toast(`已合并 ${accepted} 位有微信号的达人${accepted < entries.length ? `，跳过 ${entries.length - accepted} 条无效、演示或无微信记录` : ''}。评分沿用当前规则。`);
  } catch (error) { toast(`导入失败：${error.message}`); }
}

function clearFilters() {
  view.filters = { query: '', grade: '', category: '', coverage: '', period: '', wechat: '' }; view.page = 0;
  $('search').value = '';
  for (const key of ['grade', 'category', 'coverage', 'period', 'wechat']) $(`filter-${key}`).value = '';
  renderTable();
}
function toggleDemo() {
  if ($('detail-dialog').open) $('detail-dialog').close();
  view.demo = !view.demo; view.selected.clear(); clearFilters(); render();
  toast(view.demo ? '已切换到独立演示，真实达人库未改变。' : '已返回真实达人库。');
}
async function reload() {
  const sequence = ++reloadSequence;
  try {
    let removedNoWechat = 0;
    if (!stateLoaded && runtimeAvailable()) {
      const cleanup = await chrome.runtime.sendMessage({ type: 'CREATOR_PRUNE_NO_WECHAT' });
      if (!cleanup?.ok) throw new Error(cleanup?.error || '清理无微信号达人失败');
      removedNoWechat = Number(cleanup.removed) || 0;
    }
    const previousScan = state.scan || {};
    const next = await loadState(); if (sequence !== reloadSequence) return;
    if (!stateLoaded && next.aiStatus?.status === 'running') {
      next.aiStatus = { ...next.aiStatus, status: 'interrupted', message: '工作台页面曾关闭或重载；已保存的批次结果保留，可重新评估全部候选人。' };
      await saveAiData({ aiStatus: next.aiStatus });
    }
    const scanJustCompleted = stateLoaded && ['running', 'enriching'].includes(previousScan.status)
      && next.scan?.status === 'completed' && previousScan.runId === next.scan.runId;
    if (['running', 'enriching'].includes(next.scan?.status)) autoAiScanRunId = next.scan.runId || null;
    stateLoaded = true; state = next; render();
    if (scanJustCompleted && autoAiScanRunId && autoAiScanRunId === next.scan.runId) {
      autoAiScanRunId = null;
      if (state.aiSettings?.apiKey) void startAiEvaluation({ automatic: true });
      else text('ai-progress-message', '新扫描已完成；配置腾讯云 API Key 后，可评估尚未评估的达人。');
    }
    if (removedNoWechat) toast(`已从达人库清理 ${removedNoWechat} 位没有有效微信号的达人。`);
  }
  catch (error) { toast(`读取本机数据失败：${error.message}`); }
}

function wireEvents() {
  for (const id of ['open-rules', 'nav-rules', 'empty-rules']) $(id).addEventListener('click', openRules);
  for (const id of ['open-scan', 'empty-scan', 'scan-more']) $(id).addEventListener('click', openScan);
  for (const [id, dialog] of [['close-rules', 'rules-dialog'], ['close-scan', 'scan-dialog'], ['close-ai', 'ai-dialog'], ['close-detail', 'detail-dialog']]) $(id).addEventListener('click', () => $(dialog).close());
  $('nav-table').addEventListener('click', () => { document.querySelector('.table-card').scrollIntoView({ behavior: 'smooth', block: 'start' }); });
  for (const id of ['demo-toggle', 'exit-demo']) $(id).addEventListener('click', toggleDemo);
  $('open-ai').addEventListener('click', openAiDialog);
  $('ai-settings-form').addEventListener('submit', saveAiSettingsFromForm);
  $('start-ai-evaluation').addEventListener('click', () => { void startAiEvaluation(); });
  $('rerun-ai-evaluation').addEventListener('click', () => { void startAiEvaluation({ all: true }); });
  $('stop-ai-evaluation').addEventListener('click', () => activeAiController?.abort());
  $('rules-form').addEventListener('submit', submitRules);
  $('search').addEventListener('input', event => { view.filters.query = event.target.value; view.page = 0; renderTable(); });
  for (const key of ['grade', 'category', 'coverage', 'period', 'wechat']) $(`filter-${key}`).addEventListener('change', event => { view.filters[key] = event.target.value; view.page = 0; renderTable(); });
  $('reset-filters').addEventListener('click', clearFilters);
  $('clear-selection').addEventListener('click', () => { view.selected.clear(); renderTable(); });
  $('previous-page').addEventListener('click', () => { view.page = Math.max(0, view.page - 1); renderTable(); });
  $('next-page').addEventListener('click', () => { view.page += 1; renderTable(); });
  $('column-toggle').addEventListener('click', () => { const expanded = $('column-menu').hidden; $('column-menu').hidden = !expanded; $('column-toggle').setAttribute('aria-expanded', String(expanded)); });
  document.addEventListener('click', event => { if (!$('column-menu').hidden && !event.target.closest('.popover-anchor')) { $('column-menu').hidden = true; $('column-toggle').setAttribute('aria-expanded', 'false'); } });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') { $('column-menu').hidden = true; $('column-toggle').setAttribute('aria-expanded', 'false'); } });
  $('refresh-tabs').addEventListener('click', async () => { await refreshSourceTabs(); await discoverPlatformFilters(); }); $('source-tab').addEventListener('change', () => { renderScan(); void discoverPlatformFilters(); });
  $('start-scan').addEventListener('click', async () => {
    $('scan-error').hidden = true;
    try {
      if (!config().configured || !config().category) throw new Error('请先设置目标类目和选人规则，再开始扫描。');
      const options = { tabId: Number($('source-tab').value), maxPages: Number($('scan-pages').value), maxCreators: Number($('scan-creators').value), details: $('scan-details').checked };
      if (!Number.isInteger(options.tabId) || !options.tabId) throw new Error('请选择精选联盟来源页面。');
      applyScanFilters(options);
      if (!Number.isInteger(options.maxPages) || options.maxPages < 1 || options.maxPages > 30) throw new Error('扫描页数须为 1–30 之间的整数。');
      if (!Number.isInteger(options.maxCreators) || options.maxCreators < 1 || options.maxCreators > 500) throw new Error('达人数须为 1–500 之间的整数。');
      $('start-scan').disabled = true; await startScan(options); await reload(); toast('扫描任务已开始，结果会自动更新到表格。');
    } catch (error) {
      await reload();
      const recorded = state.scan?.status === 'error' && String(state.scan.message || '').includes(error?.message || String(error));
      if (!recorded) showError('scan-error', error);
      renderScan();
    }
  });
  $('stop-scan').addEventListener('click', async () => { try { $('stop-scan').disabled = true; await stopScan(); await reload(); toast('已请求停止扫描，已采集资料会保留。'); } catch (error) { showError('scan-error', error); renderScan(); } });
  $('export-csv').addEventListener('click', exportCsv); $('export-json').addEventListener('click', exportBackup);
  $('import-json').addEventListener('click', () => { if (!view.demo) $('backup-file').click(); });
  $('backup-file').addEventListener('change', importBackup);
  for (const dialog of document.querySelectorAll('dialog')) dialog.addEventListener('click', event => { if (event.target === dialog) { const rect = dialog.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close(); } });
}

completeBusinessFields(); buildWeightFields(); buildColumnMenu(); wireEvents();
await reload();
subscribe(() => { void reload(); });
