export const DEFAULT_CONFIG = Object.freeze({
  version: 2,
  configured: true,
  category: '个护家清',
  productPrice: 99,
  contentType: '直播',
  priceMin: 50,
  priceMax: 150,
  minSettlement: 100000,
  maxSettlement: 1000000,
  minLiveSessions: null,
  minLiveShare: null,
  minGpm: null,
  weights: { category: 10, price: 15, settlement: 5, skincare: 15, scene: 35, liveProductSales: 20, liveShare: 0, gpm: 0, liveSessions: 0 }
});

const missingText = /^(?:-|—|--|暂无|未提供|未知|待核实|\*+|)$/;
const units = { '': 1, k: 1000, K: 1000, w: 10000, W: 10000, 千: 1000, 万: 10000, 亿: 100000000 };

// Preserve source intervals. Never turn an interval into a fabricated exact value.
export function parseRange(raw) {
  if (raw === null || raw === undefined || missingText.test(String(raw).trim())) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) && raw >= 0 ? { min: raw, max: raw } : null;
  let value = String(raw).replace(/[,，\s¥￥%％]/g, '').replace(/元|人|次|场/g, '').trim();
  const pattern = /^(\d+(?:\.\d+)?)([kKwW千万亿]?)(?:[-–—~～至](\d+(?:\.\d+)?)([kKwW千万亿]?))?(\+|以上|以下)?$/;
  const m = value.match(pattern);
  if (!m) return null;
  const inheritedUnit = m[3] && Number(m[1]) <= Number(m[3]) ? m[4] : '';
  let min = Number(m[1]) * units[m[2] || inheritedUnit || ''];
  let max = m[3] ? Number(m[3]) * units[m[4] || m[2] || ''] : min;
  if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
  if (m[5] === '+' || m[5] === '以上') max = Infinity;
  if (m[5] === '以下') { max = min; min = 0; }
  return min <= max ? { min, max } : null;
}

export function normalizeConfig(raw = {}) {
  const isLegacy = raw.version === 1;
  const config = { ...DEFAULT_CONFIG, ...raw, ...(isLegacy ? { version: 2, priceMin: 50, priceMax: 150 } : {}), weights: isLegacy ? { ...DEFAULT_CONFIG.weights } : { ...DEFAULT_CONFIG.weights, ...(raw.weights || {}) } };
  config.category = String(config.category || '').trim();
  config.contentType = ['直播', '短视频', '不限'].includes(config.contentType) ? config.contentType : '直播';
  for (const key of ['productPrice', 'priceMin', 'priceMax', 'minSettlement', 'maxSettlement', 'minLiveSessions', 'minLiveShare', 'minGpm']) {
    const v = config[key];
    config[key] = v === '' || v === null || v === undefined ? null : Number(v);
    if (config[key] !== null && (!Number.isFinite(config[key]) || config[key] < 0)) throw new Error('筛选数值必须是大于或等于 0 的数字');
  }
  if (config.priceMin !== null && config.priceMax !== null && config.priceMin > config.priceMax) throw new Error('价格下限不能高于上限');
  if (config.minSettlement !== null && config.maxSettlement !== null && config.minSettlement > config.maxSettlement) throw new Error('直播结算下限不能高于上限');
  if (config.productPrice !== null && config.productPrice <= 0) throw new Error('商品售价须大于 0');
  if (config.minLiveShare !== null && config.minLiveShare > 100) throw new Error('直播结算占比不能大于 100%');
  for (const key of Object.keys(DEFAULT_CONFIG.weights)) {
    const weight = Number(config.weights[key]);
    if (!Number.isFinite(weight) || weight < 0 || weight > 100) throw new Error('评分权重须在 0–100 之间');
    config.weights[key] = weight;
  }
  const categories = config.category.split(/[,，;；\n]/).map(x => x.trim()).filter(Boolean);
  if (config.configured && !categories.length) throw new Error('请填写有效的商品类目');
  config.configured = Boolean(config.configured && categories.length);
  const active = ['category', ...(config.productPrice !== null || config.priceMin !== null || config.priceMax !== null ? ['price'] : []), ...(config.minSettlement !== null || config.maxSettlement !== null ? ['settlement'] : []), 'skincare', 'scene', 'liveProductSales', ...(config.minLiveShare !== null ? ['liveShare'] : []), ...(config.minGpm !== null ? ['gpm'] : []), ...(config.minLiveSessions !== null ? ['liveSessions'] : [])];
  if (config.configured && active.reduce((sum, key) => sum + config.weights[key], 0) <= 0) throw new Error('已启用评分项的权重合计不能为 0');
  return config;
}

export function getLiveSettlement(creator) {
  const direct = parseRange(creator.liveSettlement);
  if (direct) return { ...direct, derived: false, raw: creator.liveSettlement };
  const total = parseRange(creator.settlement), share = parseRange(creator.liveShare);
  if (!creator.period || !total || !share || share.max > 100 || !Number.isFinite(total.max)) return null;
  return { min: total.min * share.min / 100, max: total.max * share.max / 100, derived: true, raw: `${creator.settlement} × ${creator.liveShare}` };
}

export function observationPeriodKey(period, capturedAt) {
  if (!period) return null;
  const text = String(period).replace(/\s+/g, '').replace(/日/g, '天');
  if (text.startsWith('演示')) return text;
  if (/近\d+(?:天|个月|月)/.test(text)) {
    const date = new Date(capturedAt || '');
    if (!Number.isFinite(date.getTime())) return null;
    return `${text}@${new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)}`;
  }
  return text;
}
export function sameObservationPeriod(a, b, key = 'period') {
  const left = observationPeriodKey(a[key], a.capturedAt), right = observationPeriodKey(b[key], b.capturedAt);
  return Boolean(left && right && left === right);
}

function sceneValue(raw, key) {
  if (key === 'avgWatchDuration' && raw != null) {
    const str = String(raw).trim();
    const clock = str.match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2})$/);
    if (clock) return Number(clock[3]) < 60 && (!clock[1] || Number(clock[2]) < 60) ? Number(clock[1] || 0) * 3600 + Number(clock[2]) * 60 + Number(clock[3]) : null;
    const tokens = str.match(/^(?:(\d+(?:\.\d+)?)小时)?(?:(\d+(?:\.\d+)?)(?:分钟|分))?(?:(\d+(?:\.\d+)?)秒)?$/);
    if (tokens && (tokens[1] || tokens[2] || tokens[3])) return Number(tokens[1] || 0) * 3600 + Number(tokens[2] || 0) * 60 + Number(tokens[3] || 0);
  }
  const range = parseRange(raw);
  if (key === 'conversionRate' && range && range.max > 100) return null;
  return range && Number.isFinite(range.min) ? range.min : null;
}
function compareScene(creator) {
  if (creator.sceneVerifiedLive !== true) return { score: null, reason: '尚未确认直播场景，无法核实在线和观看时长' };
  if (!observationPeriodKey(creator.scenePeriod, creator.capturedAt)) return { score: null, reason: '场景分析统计周期未读取，暂不评分' };
  const online = sceneValue(creator.scene?.avgOnline, 'avgOnline');
  const watch = sceneValue(creator.scene?.avgWatchDuration, 'avgWatchDuration');
  if (online === null || watch === null) return { score: null, reason: `直播平均在线 ${creator.scene?.avgOnline || '未读取'}；人均观看时长 ${creator.scene?.avgWatchDuration || '未读取'}，两项需同时读取` };
  // User's practical benchmarks are good reference points, not mandatory cutoffs.
  // Scores continue to rise above the benchmark up to twice that value.
  const strength = (value, benchmark) => value <= benchmark ? 70 * value / benchmark : Math.min(100, 70 + 30 * (value / benchmark - 1));
  return { score: (strength(online, 200) + strength(watch, 300)) / 2, reason: `平均在线 ${creator.scene.avgOnline}（参考 200 人）；人均观看 ${creator.scene.avgWatchDuration}（参考 5 分钟）。达到参考值计 70 分，达到两倍计满分，仅为选人参考` };
}

export function scoreCreator(creator, rawConfig = DEFAULT_CONFIG, cohort = []) {
  const config = normalizeConfig(rawConfig);
  const dimensions = [], missing = [], hardFailures = [], reasons = [];
  let uncertain = false;
  const add = (key, label, score, reason, failure = false, unresolved = false) => {
    const weight = config.weights[key] || 0;
    dimensions.push({ key, label, weight, score, reason });
    if (failure) hardFailures.push(reason);
    if (unresolved) { missing.push(label); uncertain = true; }
    reasons.push(reason);
  };
  if (!config.configured) return { score: null, grade: '待配置', coverage: 0, eligible: null, dimensions, reasons: ['请先配置商品类目和筛选条件'], missing, hardFailures };
  const needsPeriod = config.productPrice !== null || config.priceMin !== null || config.priceMax !== null || config.minSettlement !== null || config.maxSettlement !== null || config.minLiveSessions !== null || config.minLiveShare !== null || config.minGpm !== null || config.weights.skincare > 0;
  if (needsPeriod && !observationPeriodKey(creator.period, creator.capturedAt)) { uncertain = true; missing.push('带货统计周期'); reasons.push('带货统计周期未核实，暂不授予正式评级'); }
  const targets = config.category.split(/[,，;；\n]/).map(x => x.trim()).filter(Boolean);
  const category = String(creator.category || '').trim();
  if (!category) add('category', '类目匹配', null, '页面未提供可核实的达人主推类目，不能用页面筛选标签代替', false, true);
  else if (targets.some(x => category.includes(x))) add('category', '类目匹配', 100, `主推类目「${category}」与目标类目匹配`);
  else add('category', '类目匹配', 0, `主推类目「${category}」未匹配目标「${config.category}」`, true);

  // Content type is a hard constraint, independent of its contribution to the score.
  if (config.contentType !== '不限') {
    const source = String(creator.contentType || '');
    const live = parseRange(creator.liveShare);
    const hasType = source.includes(config.contentType) || (config.contentType === '直播' && live?.min > 0);
    if (!hasType && !source) { uncertain = true; missing.push('内容类型'); reasons.push('内容类型尚未核实'); }
    else if (!hasType) { const reason = `内容类型「${source}」不符合「${config.contentType}」`; hardFailures.push(reason); reasons.push(reason); }
  }

  if (config.weights.price > 0 && config.productPrice !== null) {
    const lo = config.priceMin ?? config.productPrice * 0.5, hi = config.priceMax ?? config.productPrice * 1.5;
    const samples = (Array.isArray(creator.observedProductPrices) ? creator.observedProductPrices : []).map(parseRange).filter(range => range && range.min > 0 && Number.isFinite(range.max));
    if (!samples.length) add('price', '商品价格带', null, `未读取商品价格样本，无法判断大多数商品是否处于 ${lo}–${hi} 元；不能用均价代替`, false, true);
    else {
      const inside = samples.filter(range => range.min >= lo && range.max <= hi).length;
      const uncertainPrices = samples.filter(range => range.min <= hi && range.max >= lo && !(range.min >= lo && range.max <= hi)).length;
      if (uncertainPrices) add('price', '商品价格带', null, `已读 ${samples.length} 件商品价格，其中 ${uncertainPrices} 项价格区间跨越 ${lo}–${hi} 元边界，需核实`, false, true);
      else add('price', '商品价格带', inside / samples.length * 100, `已读 ${samples.length} 件商品价格中 ${inside} 件在 ${lo}–${hi} 元，仅反映当前可见样本；目标商品 ${config.productPrice} 元`);
    }
  }
  const minimum = (key, label, field, target) => {
    if (target === null) return;
    const range = parseRange(creator[field]);
    if (!range) return add(key, label, null, `未读取到${label}`, false, true);
    if (range.max < target) return add(key, label, 0, `${label} ${creator[field]} 低于门槛 ${target}`, true);
    if (range.min < target) return add(key, label, null, `${label}区间 ${creator[field]} 跨越门槛 ${target}，需核实`, false, true);
    const score = target === 0 ? 100 : Math.min(100, 60 + 40 * (range.min / target - 1));
    add(key, label, score, `${label} ${creator[field]}；以区间下限计分，达到门槛得 60 分，达到两倍门槛得 100 分`);
  };
  if (config.minSettlement !== null || config.maxSettlement !== null) {
    const range = getLiveSettlement(creator), lo = config.minSettlement ?? 0, hi = config.maxSettlement ?? Infinity;
    if (!range) add('settlement', '直播结算范围', null, '未读取到直播结算额；不能将全部带货结算总额直接作为直播结算额', false, true);
    else {
      const basis = range.derived ? `由同周期结算总额 × 直播结算占比推算区间 ${Math.round(range.min)}–${Math.round(range.max)} 元` : `页面直播结算额 ${range.raw}`;
      if (range.max < lo || range.min > hi) add('settlement', '直播结算范围', 0, `${basis}，不在 ${lo}–${Number.isFinite(hi) ? hi : '不限'} 元范围`, true);
      else if (range.min < lo || range.max > hi) add('settlement', '直播结算范围', null, `${basis}，区间跨越筛选边界，需核实`, false, true);
      else add('settlement', '直播结算范围', 100, `${basis}，符合 ${lo}–${Number.isFinite(hi) ? hi : '不限'} 元范围；不额外奖励大主播`);
    }
  }
  minimum('liveSessions', '直播场次', 'liveSessions', config.minLiveSessions);
  minimum('gpm', '直播 GPM', 'gpm', config.minGpm);
  if (config.minLiveShare !== null) {
    const range = parseRange(creator.liveShare), target = config.minLiveShare;
    if (!range || range.max > 100) add('liveShare', '直播结算占比', null, '直播结算占比缺失或超出 0–100%', false, true);
    else if (range.max < target) add('liveShare', '直播结算占比', 0, `直播结算占比 ${creator.liveShare} 低于门槛 ${target}%`, true);
    else if (range.min < target) add('liveShare', '直播结算占比', null, '直播结算占比区间跨越门槛', false, true);
    else add('liveShare', '直播结算占比', target === 100 ? 100 : 60 + 40 * ((range.min - target) / (100 - target)), `直播结算占比 ${creator.liveShare}；门槛 ${target}% 对应 60 分，100% 对应满分`);
  }
  if (config.weights.skincare > 0) {
    const sample = Number(creator.productSampleSize), hits = Number(creator.skincareHits);
    if (!Number.isInteger(sample) || sample < 1 || !Number.isInteger(hits) || hits < 0 || hits > sample || creator.skincareHits == null) add('skincare', '护肤商品样本', null, '未读取可核实的商品样本，不能推测护肤品历史占比', false, true);
    else add('skincare', '护肤商品样本', hits / sample * 100, `当前已读 ${sample} 件商品中 ${hits} 件命中护肤关键词，占 ${(hits / sample * 100).toFixed(1)}%；${creator.productTotal ? `页面共 ${creator.productTotal} 件商品，` : ''}仅反映当前可见样本，不等同完整历史`);
  }
  if (config.weights.scene > 0) {
    const scene = compareScene(creator);
    add('scene', '直播在线与观看时长', scene.score, scene.reason, false, scene.score === null);
  }
  if (config.weights.liveProductSales > 0) {
    const samples = (creator.liveProductSalesScope === 'single-live-product' && Array.isArray(creator.liveProductSales) ? creator.liveProductSales : []).map(parseRange).filter(Boolean);
    if (!samples.length) add('liveProductSales', '单场商品销量', null, '未读取到可核实的单场直播商品销量；不能用近30天总销量代替', false, true);
    else {
      const clear = samples.filter(range => range.min >= 250).length;
      const uncertainCount = samples.filter(range => range.min < 250 && range.max >= 250).length;
      if (uncertainCount) add('liveProductSales', '单场商品销量', null, `已读 ${samples.length} 项单场商品销量，其中 ${uncertainCount} 项区间跨越 250 件，需核实`, false, true);
      else {
        const value = samples.reduce((sum, range) => sum + (range.min <= 250 ? 70 * range.min / 250 : Math.min(100, 70 + 30 * (range.min / 250 - 1))), 0) / samples.length;
        add('liveProductSales', '单场商品销量', value, `已读 ${samples.length} 项单场商品销量中 ${clear} 项达到 250 件；250 件计 70 分，500 件计满分，仅表示已读样本`);
      }
    }
  }
  const totalWeight = dimensions.reduce((n, x) => n + x.weight, 0);
  if (!totalWeight) throw new Error('已启用评分项的权重合计不能为 0');
  const knownWeight = dimensions.reduce((n, x) => n + (x.score === null ? 0 : x.weight), 0);
  const score = Math.round(dimensions.reduce((n, x) => n + (x.score ?? 0) * x.weight, 0) / totalWeight);
  const grade = hardFailures.length ? '不符合' : uncertain ? '待核实' : score >= 85 ? 'S' : score >= 70 ? 'A' : score >= 55 ? 'B' : 'C';
  return { score, grade, coverage: Math.round(knownWeight / totalWeight * 100), eligible: hardFailures.length ? false : uncertain ? null : true, dimensions, reasons, missing: [...new Set(missing)], hardFailures };
}
