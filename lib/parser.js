(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.CreatorParser = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const HOST = 'buyin.jinritemai.com';
  const PROFILE_PATH = '/dashboard/servicehall/daren-profile';
  const AMOUNT = '(?:[¥￥]\\s*)?\\d[\\d,，]*(?:\\.\\d+)?\\s*(?:亿|万|千|[kKwW])?(?:\\s*元)?';
  const NUMBER_VALUE = `${AMOUNT}(?:\\s*[-–—~～至]\\s*${AMOUNT})?(?:\\s*(?:以上|以下|以内|起|\\+))?`;
  const SKIP_NAME = /^(?:首页|推商品|找达人|管合作|看数据|概览|场景分析|粉丝分析|带货分析|评价详情|达人主页|达人广场|其他信息|带货评价|在线沟通|添加达人库|粉丝|抖音电商.*|精选联盟.*)$/;

  function cleanText(value) {
    return String(value ?? '').replace(/\r\n?/g, '\n').replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\u00a0/g, ' ').trim();
  }

  function flatText(value) {
    return cleanText(value).replace(/\s+/g, ' ');
  }

  function parseWechatText(input) {
    const lines = cleanText(input).split('\n').map(line => line.trim());
    const results = [];
    let inBiography = false;
    const result = (wechatStatus, label, reason, wechat = null) => ({
      wechat,
      wechatStatus,
      evidence: { wechat: wechat ? `${label}：${wechat}（平台字段实际显示）` : `${label || '微信号'}：${reason}` },
    });
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      if (/^(?:达人简介|个人简介|简介)\s*[:：]/.test(line)) inBiography = true;
      if (/^(?:达人手机号|手机号码|手机号|电话号码|电话|联系方式|联系信息|其他信息)(?:\s*[:：]|$)/.test(line)) inBiography = false;
      const match = line.match(/^(达人微信号|微信号)(?:\s*[:：]\s*|\s+|$)(.*)$/);
      if (!match || inBiography) continue;
      const label = match[1];
      let candidate = match[2].trim();
      if (!candidate) {
        for (let next = index + 1; next < Math.min(lines.length, index + 5); next++) {
          if (!lines[next]) continue;
          // The adjacent line must be the value, not a different contact/metric label.
          candidate = /^[\u4e00-\u9fffA-Za-z]{2,20}\s*[:：]/.test(lines[next]) ? '' : lines[next];
          break;
        }
      }
      if (/(?:未授权|暂无权限|无权查看|没有权限|权限不足|需(?:要)?授权|申请(?:后|通过)?(?:才)?(?:可见|查看)|需(?:要)?申请|建联后|合作后|仅.*可查看|查看次数.*(?:不足|已用完|上限)|额度不足|请先购买)/.test(candidate)) {
        results.push(result('restricted', label, '该微信字段提示授权、合作或查看额度限制，未读取账号。'));
        continue;
      }
      if (/[*＊•●⋯…]/.test(candidate) || /^[_·•●*＊]{3,}$/.test(candidate) || /(?:已隐藏|点击(?:小眼睛|查看)|查看微信|隐藏微信|尚未展示)/.test(candidate)) {
        results.push(result('masked', label, '页面显示掩码或待展开内容，未读取账号。'));
        continue;
      }
      candidate = candidate.replace(/\s*(?:点击复制|复制)(?:微信号)?\s*$/, '').replace(/\s+copy\s*$/i, '').trim();
      if (/^[A-Za-z0-9_-]{6,32}$/.test(candidate) && /[A-Za-z0-9]/.test(candidate)) {
        results.push(result('collected', label, '', candidate));
      } else {
        // Rejected text is not returned in evidence: it could be an unrelated phone or description.
        results.push(result('unavailable', label, candidate ? '未展示可明确识别的微信搜索号，需在原页核实。' : '字段未展示微信搜索号。'));
      }
    }
    const collected = results.filter(value => value.wechatStatus === 'collected');
    const ids = new Set(collected.map(value => value.wechat));
    if (ids.size === 1) return collected[0];
    if (ids.size > 1) return result('unavailable', '', '发现多个不同微信搜索号，未自动选择，请在原页核实。');
    for (const status of ['restricted', 'masked', 'unavailable']) {
      const found = results.find(value => value.wechatStatus === status);
      if (found) return found;
    }
    return result('not_collected', '', '未找到明确的达人微信号字段，未从电话或简介推测账号。');
  }

  function safeProfileUrl(input) {
    try {
      const url = new URL(String(input), `https://${HOST}`);
      if (url.protocol !== 'https:' || url.hostname !== HOST || url.username || url.password || (url.port && url.port !== '443')) return null;
      if (!/(?:^|\/)daren-profile\/?$/.test(url.pathname)) return null;
      const uid = url.searchParams.get('uid');
      if (!uid || !/^[A-Za-z0-9_.:-]{1,2048}$/.test(uid)) return null;
      return `https://${HOST}${PROFILE_PATH}?uid=${encodeURIComponent(uid)}`;
    } catch (_) {
      return null;
    }
  }

  function findMetric(text, label, kind) {
    const percentNumber = '\\d+(?:\\.\\d+)?';
    const valuePattern = kind === 'percent'
      ? `${percentNumber}\\s*(?:%\\s*[-–—~～至]\\s*${percentNumber}\\s*%|[-–—~～至]\\s*${percentNumber}\\s*%|%)`
      : NUMBER_VALUE;
    const regex = new RegExp(`(?:${label})\\s*[:：]?\\s*(${valuePattern})(?![\\d.])`, 'i');
    const match = flatText(text).match(regex);
    if (!match) return null;
    return { value: match[1].replace(/\s+/g, '').replace(/，/g, ','), source: match[0].trim() };
  }

  function section(text, start, end) {
    const normalized = cleanText(text);
    const index = normalized.search(start);
    if (index < 0) return null;
    const remainder = normalized.slice(index);
    const heading = remainder.match(start)?.[0] || '';
    const body = remainder.slice(heading.length);
    const endIndex = end ? body.search(end) : -1;
    return endIndex < 0 ? body : body.slice(0, endIndex);
  }

  function normalizeName(value) {
    const name = flatText(value);
    if (!name || name.length > 70 || SKIP_NAME.test(name) || /(?:微信|手机号|统计时间|数据周期|结算总额|带货商品数)/.test(name)) return null;
    if (/^[\d,.万亿千wWkK¥￥%+\s-]+$/.test(name) || /^(?:查看|进入|打开).*(?:主页|详情)$/.test(name)) return null;
    return name;
  }

  function findName(text, hint) {
    const hinted = normalizeName(hint);
    if (hinted) return hinted;
    const lines = cleanText(text).split('\n').map(line => line.trim()).filter(Boolean);
    const explicit = lines.find(line => /^达人(?:昵称|名称)\s*[:：]/.test(line));
    if (explicit) return normalizeName(explicit.replace(/^达人(?:昵称|名称)\s*[:：]\s*/, ''));
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index];
      const inline = line.match(/^(.+?)\s+(?:\d[\d,.]*\s*(?:万|亿|千|[wWkK])?)\s*粉丝/);
      if (inline) {
        const candidate = normalizeName(inline[1]);
        if (candidate) return candidate;
      }
      const countBeforeFans = /^(?:\d[\d,.]*\s*(?:万|亿|千|[wWkK])?\s*)?粉丝(?:数)?/.test(line);
      if (!countBeforeFans && !/^\d[\d,.]*\s*(?:万|亿|千|[wWkK])?\s*粉丝/.test(line)) continue;
      for (let offset = 1; offset <= 3 && index - offset >= 0; offset++) {
        const candidate = normalizeName(lines[index - offset]);
        if (candidate && !/^(?:LV\d|等级|抖音号)/i.test(candidate)) return candidate;
      }
    }
    return null;
  }

  function findFans(text) {
    const flat = flatText(text);
    const prefix = flat.match(/(?:粉丝数|粉丝)\s*[:：]?\s*(\d[\d,]*(?:\.\d+)?\s*(?:万|亿|千|[wWkK])?)(?![\d.])/);
    const suffix = flat.match(/(\d[\d,]*(?:\.\d+)?\s*(?:万|亿|千|[wWkK])?)\s*粉丝/);
    const match = suffix || prefix;
    return match ? { value: match[1].replace(/\s+/g, ''), source: match[0] } : null;
  }

  function findPeriod(text) {
    const flat = flatText(text);
    const dateRange = flat.match(/(?:数据统计时间|统计时间|统计周期|数据周期)\s*[:：]?\s*(\d{4}[\/年.-]\d{1,2}[\/月.-]\d{1,2}日?\s*(?:至|到|~|～|—|–|-)\s*\d{4}[\/年.-]\d{1,2}[\/月.-]\d{1,2}日?)/);
    if (dateRange) return { value: dateRange[1].trim(), source: dateRange[0] };
    const days = flat.match(/(?:^|[^\d])近\s*(7|15|30|60|90)\s*(?:天|日)(?![\d])/);
    return days ? { value: days[0].trim().replace(/^[^近]+/, '').replace(/\s+/g, ''), source: days[0].trim() } : null;
  }

  function findTopCategory(text) {
    const topSection = section(text, /带货商品最多品类\s*TOP\s*5/i, /品牌集中度|合作品牌|匹配维度|带货商品\s*\n/i);
    if (!topSection) return null;
    const match = flatText(topSection).match(/([^\s:：,，。()（）]{1,24})占比最高\s*(\d+(?:\.\d+)?)\s*%/);
    if (!match) return null;
    const category = match[1].replace(/^(?:一级类目|二级类目|三级类目)+/, '');
    if (!category) return null;
    return { value: category, source: `带货商品最多品类TOP5：${match[0]}（页面展示的商品品类）` };
  }

  function findCardCategory(text) {
    const lines = cleanText(text).split('\n').map(value => value.trim()).filter(Boolean);
    for (let index = 0; index < lines.length; index++) {
      const match = lines[index].match(/^(?:主推类目|主营类目|带货类目|所属类目)\s*[:：]?\s*(.*)$/);
      if (!match) continue;
      let value = match[1] || lines[index + 1] || '';
      value = value.split(/(?:内容类型|达人类型|粉丝数|直播结算|结算总额|场均|GPM|等级|带货数据|近\d+天)/i)[0].trim();
      if (!value || value === '不限' || value.length > 70 || /\(\d+\)|（\d+）/.test(value)) return null;
      return { value, source: `${lines[index]}${match[1] ? '' : ` ${value}`}` };
    }
    return null;
  }

  function findLocation(text) {
    const match = cleanText(text).match(/(?:^|\n|\s)([\u4e00-\u9fff]{2,12}\s*[·•]\s*[\u4e00-\u9fff]{1,12})(?=\n|\s|$)/);
    return match ? match[1].replace(/\s+/g, '') : null;
  }

  function summarizeProducts(input, total) {
    const names = Array.from(new Set((Array.isArray(input) ? input : []).map(flatText).filter(name => name && name.length <= 500)));
    const skincare = /洁面|洗面奶|面霜|精华|乳液|面膜|眼膜|手膜|身体精油|身体乳|护手霜|爽肤|防晒|水乳|护肤/;
    const productTotal = Number.isInteger(total) && total >= names.length ? total : null;
    return {
      productNames: names,
      productSampleSize: names.length,
      productTotal,
      skincareHits: names.filter(name => skincare.test(name)).length,
      productSampleScope: '当前可见商品表样本，非完整历史',
    };
  }

  function parseSceneText(input, options = {}) {
    const fullText = cleanText(input);
    const liveSection = section(fullText, /(?:^|\n)\s*(?:直播场景分析|直播场景|直播带货数据|直播数据)\s*(?:\n|[:：])/, /短视频(?:场景|数据|带货)?|视频带货数据/);
    const hasOnlyExplicitLive = !/短视频|视频带货/.test(fullText) && /(?:开播场次|直播总场次|直播场次|直播(?:带货)?结算(?:总额|额)|直播\s*GPM)\s*[:：]?\s*(?:[¥￥]\s*)?\d/i.test(fullText);
    const confirmed = Boolean(options.confirmedLive || liveSection?.trim() || hasOnlyExplicitLive);
    const text = options.confirmedLive ? fullText : liveSection || fullText;
    const scene = { liveSessions: null, viewers: null, avgViewers: null, avgOnline: null, avgWatchDuration: null, conversionRate: null, settlement: null, gpm: null };
    const evidence = {};
    if (!confirmed) return { scene, scenePeriod: null, evidence, sceneVerifiedLive: false, issues: ['场景分析尚未确认直播面板，未将通用观看或转化指标当作直播数据。'] };
    const labels = {
      liveSessions: '(?<!关联)(?:开播场次|直播总场次|直播场次)',
      viewers: '(?:总观看人数|累计观看人数|累计观看人次|直播观看人数|(?<!场均)(?<!平均)观看人数)',
      avgViewers: '(?:场均观看人数|场均观看人次)',
      avgOnline: '(?:平均在线人数|场均在线人数|平均在线观众)',
      conversionRate: '(?:观看成交转化率|成交转化率|商品点击成交转化率)',
      settlement: '(?:^|\\s)直播(?:带货)?结算(?:总额|额)',
      gpm: '直播\\s*GPM',
    };
    for (const [key, label] of Object.entries(labels)) {
      const metric = findMetric(text, label, key === 'conversionRate' ? 'percent' : undefined);
      if (metric) {
        scene[key] = metric.value;
        evidence[`scene.${key}`] = metric.source;
      }
    }
    const duration = flatText(text).match(/(?:人均观看时长|平均观看时长)\s*[:：]?\s*(\d+(?::\d{1,2}){1,2}|\d+(?:\.\d+)?\s*(?:小时|分钟|分|秒)(?:\s*\d+(?:\.\d+)?\s*(?:小时|分钟|分|秒)){0,2})/);
    if (duration) {
      scene.avgWatchDuration = duration[1].replace(/\s+/g, '');
      evidence['scene.avgWatchDuration'] = duration[0];
    }
    const period = findPeriod(text) || (liveSection ? findPeriod(fullText) : null);
    if (period) evidence.scenePeriod = period.source;
    evidence.sceneScope = options.confirmedLive ? '已确认所选直播面板。' : liveSection ? '只读取明确直播标题下的指标。' : '当前场景无短视频内容，且有明确直播指标标签。';
    return { scene, scenePeriod: period?.value || null, evidence, sceneVerifiedLive: true, issues: [] };
  }

  function baseCreator(text, url, options) {
    const profileUrl = safeProfileUrl(url);
    if (!profileUrl) return null;
    return {
      id: new URL(profileUrl).searchParams.get('uid'),
      name: findName(text, options?.name),
      profileUrl,
      category: null,
      contentType: null,
      followers: null,
      settlement: null,
      liveSettlement: null,
      avgPrice: null,
      liveShare: null,
      gpm: null,
      liveSessions: null,
      period: null,
      location: findLocation(text),
      sourceUrl: profileUrl,
      capturedAt: new Date().toISOString(),
      verified: false,
      evidence: {},
      issues: [],
    };
  }

  function assignMetric(creator, key, metric) {
    if (!metric) return;
    creator[key] = metric.value;
    creator.evidence[key] = metric.source;
  }

  function finish(creator) {
    if (!creator.name) creator.issues.push('未识别达人姓名，请打开原页核实。');
    if (!creator.period) creator.issues.push('页面未识别统计周期，暂不与其他周期直接比较。');
    if (!creator.category) creator.issues.push('未读取到明确类目；商品筛选项不会被当作达人类目。');
    return creator;
  }

  function parseProfileText(input, url, options) {
    const text = cleanText(input);
    const creator = baseCreator(text, url, options);
    if (!creator) return null;
    const core = section(text, /核心数据/, /直播带货数据|视频带货数据/) || text;
    const live = section(text, /直播带货数据/, /视频带货数据|带货商品最多品类|品牌集中度|带货商品\s*\n/) || '';
    assignMetric(creator, 'followers', findFans(text));
    assignMetric(creator, 'period', findPeriod(text));
    assignMetric(creator, 'settlement', findMetric(core, '(?:^|\\s)结算总额'));
    assignMetric(creator, 'liveSettlement', findMetric(live || text, '(?:^|\\s)直播(?:带货)?结算(?:总额|额)'));
    assignMetric(creator, 'liveShare', findMetric(live || text, '直播带货结算占比|直播结算(?:额)?占比', 'percent'));
    assignMetric(creator, 'avgPrice', findMetric(live || text, '直播平均件单价|直播平均客单价'));
    assignMetric(creator, 'gpm', findMetric(live || text, '直播\\s*GPM'));
    assignMetric(creator, 'liveSessions', findMetric(text, '(?<!关联)(?:开播场次|直播总场次|直播场次)'));
    assignMetric(creator, 'topCategory', findTopCategory(text));
    const explicitType = text.match(/(?:内容类型|达人类型)\s*[:：]?\s*(直播带货|短视频带货|直播达人|短视频达人|直播[／/]短视频)/);
    if (explicitType) {
      creator.contentType = explicitType[1];
      creator.evidence.contentType = explicitType[0];
    } else if (creator.liveShare && Number.parseFloat(creator.liveShare) > 0) {
      creator.contentType = '直播带货';
      creator.evidence.contentType = `页面直播带货结算占比为${creator.liveShare}，存在直播带货记录。`;
    }
    if (/回复率低/.test(text)) creator.issues.push('页面标记“回复率低”。');
    if (Array.isArray(options?.productNames)) {
      Object.assign(creator, summarizeProducts(options.productNames, options.productTotal));
      creator.evidence.productNames = `当前可见商品表共采样${creator.productSampleSize}个商品，其中${creator.skincareHits}个商品名称命中护肤关键词；不代表完整历史商品。`;
    }
    return finish(creator);
  }

  function parseCardText(input, url, name) {
    const text = cleanText(input);
    const creator = baseCreator(text, url, { name });
    if (!creator) return null;
    assignMetric(creator, 'followers', findFans(text));
    assignMetric(creator, 'period', findPeriod(text));
    assignMetric(creator, 'category', findCardCategory(text));
    assignMetric(creator, 'settlement', findMetric(text, '(?:^|\\s)(?:近\\s*\\d+\\s*天\\s*)?(?:结算总额|带货结算额)'));
    assignMetric(creator, 'liveSettlement', findMetric(text, '(?:^|\\s)直播(?:带货)?结算(?:总额|额)'));
    assignMetric(creator, 'liveShare', findMetric(text, '直播带货结算占比|直播结算(?:额)?占比', 'percent'));
    assignMetric(creator, 'avgPrice', findMetric(text, '直播平均件单价|直播平均客单价|平均件单价'));
    assignMetric(creator, 'gpm', findMetric(text, '直播\\s*GPM|GPM'));
    assignMetric(creator, 'liveSessions', findMetric(text, '(?<!关联)(?:开播场次|直播总场次|直播场次)'));
    const type = text.match(/(?:内容类型|达人类型)\s*[:：]?\s*(直播带货|短视频带货|直播达人|短视频达人|直播[／/]短视频)/);
    if (type) {
      creator.contentType = type[1];
      creator.evidence.contentType = type[0];
    }
    return finish(creator);
  }

  function normalizeColumnHeader(value) {
    return flatText(value).replace(/caret-up|caret-down|升序|降序|排序|[↑↓]/gi, '').replace(/\s+/g, '').trim();
  }

  function parseListRow(cells, headers, name, profileUrl, context = {}) {
    if (!Array.isArray(cells) || !Array.isArray(headers)) return null;
    const columnNames = headers.map(normalizeColumnHeader);
    // The live split-table header has a trailing, empty scrollbar column.
    // Only trim surplus empty columns at the end; never shift real columns.
    while (columnNames.length > cells.length && columnNames[columnNames.length - 1] === '') columnNames.pop();
    const infoIndex = columnNames.indexOf('达人信息');
    const infoText = infoIndex >= 0 ? cleanText(cells[infoIndex]) : '';
    const creator = baseCreator(infoText, profileUrl, { name });
    if (!creator) return null;
    if (cells.length !== columnNames.length || infoIndex < 0) {
      creator.issues.push('达人列表表头与数据列未能对应，未按固定位置猜测数值。');
      return finish(creator);
    }
    const field = (column, key) => {
      const index = columnNames.indexOf(column);
      if (index < 0) return;
      const metric = findMetric(`数值 ${cleanText(cells[index])}`, '数值');
      if (!metric) return;
      creator[key] = metric.value;
      creator.evidence[key] = `达人广场「${column}」列：${cleanText(cells[index])}`;
    };
    field('粉丝指数', 'followers');
    if (!creator.followers) field('粉丝数', 'followers');
    field('结算总额', 'settlement');
    field('直播结算总额', 'liveSettlement');
    field('直播平均件单价', 'avgPrice');
    field('直播GPM', 'gpm');
    field('直播场次', 'liveSessions');
    const explicitCategory = flatText(context.category || '');
    const category = explicitCategory && explicitCategory.length <= 100 && explicitCategory !== '不限' && !/\(\d+\)|（\d+）/.test(explicitCategory)
      ? { value: explicitCategory, source: `达人广场「达人信息」单元格类目：${explicitCategory}` }
      : findCardCategory(infoText);
    assignMetric(creator, 'category', category);
    if (!creator.category) {
      const observedCategories = /^(?:智能家居|个护家清|3C数码家电|美妆|食品饮料|服饰内衣|生鲜|鞋靴箱包|滋补保健|钟表配饰|母婴宠物|玩具乐器)(?:[\/／、,，][^\s:：()（）]{1,30})*$/;
      const line = infoText.split('\n').map(value => value.trim()).find(value => observedCategories.test(value));
      if (line) assignMetric(creator, 'category', { value: line, source: `达人广场「达人信息」单元格类目行：${line}` });
    }
    const period = findPeriod(context.period || '');
    if (period) assignMetric(creator, 'period', { value: period.value, source: flatText(context.periodEvidence || `达人列表统计口径：${context.period}`) });
    if (context.location) creator.location = flatText(context.location).slice(0, 100);
    const theme = flatText(context.contentTheme || '');
    if (theme && theme.length <= 100) {
      creator.contentTheme = theme;
      creator.evidence.contentTheme = `达人信息内容主题：${theme}（非直播/短视频形式）`;
    }
    const directType = infoText.match(/(?:内容形式|带货形式|达人类型)\s*[:：]?\s*(直播带货|短视频带货|直播达人|短视频达人)/);
    if (directType) {
      creator.contentType = directType[1];
      creator.evidence.contentType = directType[0];
    } else if (creator.liveSettlement && Number.parseFloat(creator.liveSettlement.replace(/[¥￥,，\s]/g, '')) > 0) {
      creator.contentType = '直播带货';
      creator.evidence.contentType = `直播结算总额列为 ${creator.liveSettlement}，存在直播带货结算记录；未将内容主题当作带货形式。`;
    }
    if (context.sourceUrl) {
      try {
        const source = new URL(context.sourceUrl);
        if (source.origin === `https://${HOST}`) creator.sourceUrl = `${source.origin}${source.pathname}`;
      } catch (_) { /* preserve the validated profile source */ }
    }
    if (/回复率低/.test(infoText)) creator.issues.push('达人信息标记“回复率低”。');
    return finish(creator);
  }

  return { safeProfileUrl, parseProfileText, parseCardText, parseListRow, parseSceneText, parseWechatText, summarizeProducts, cleanText, findMetric };
});
