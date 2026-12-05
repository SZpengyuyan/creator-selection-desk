const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');
const context = { module: { exports: {} }, URL, Date, console };
vm.runInNewContext(readFileSync(join(__dirname, '../lib/parser.js'), 'utf8'), context);
const { safeProfileUrl, parseProfileText, parseCardText, parseListRow, parseSceneText, parseWechatText, summarizeProducts } = context.module.exports;
const PROFILE = 'https://buyin.jinritemai.com/dashboard/servicehall/daren-profile?uid=v2_test123&tracking=remove-me';

test('personal care sample recognizes eye mask, hand mask and body oil', () => {
  const result = summarizeProducts(['修护眼膜', '滋润手膜', '身体精油', '清香洗发水'], 4);
  assert.equal(result.productSampleSize, 4);
  assert.equal(result.skincareHits, 3);
});

test('profile URL rejects unsafe origins and retains only uid', () => {
  assert.equal(safeProfileUrl(PROFILE), 'https://buyin.jinritemai.com/dashboard/servicehall/daren-profile?uid=v2_test123');
  assert.equal(safeProfileUrl('https://buyin.jinritemai.com.evil.test/dashboard/servicehall/daren-profile?uid=abc'), null);
  assert.equal(safeProfileUrl('javascript:alert(1)'), null);
  assert.equal(safeProfileUrl('http://buyin.jinritemai.com/dashboard/servicehall/daren-profile?uid=abc'), null);
  assert.equal(safeProfileUrl('https://buyin.jinritemai.com/dashboard/servicehall/daren-square?uid=abc'), null);
  assert.equal(safeProfileUrl('https://buyin.jinritemai.com/dashboard/servicehall/daren-profile'), null);
  assert.equal(safeProfileUrl('https://user@buyin.jinritemai.com/dashboard/servicehall/daren-profile?uid=abc'), null);
});

const OBSERVED_PROFILE = `首页
推商品
找达人
管合作
看数据
测试达人（示例）
4.2万
粉丝
江西·南昌
潜力合作
有联系方式
回复率低
达人微信号：
***********
数据统计时间：
2026/11/05 至 2026/12/05
核心数据
结算总额
¥
25
万
-
50
万
带货商品数
331
合作店铺数
279
直播带货数据
直播带货结算占比
92.1
%
场均结算额
¥
2,500
-
5,000
直播GPM
100
-
500
带货商品数
326
合作店铺数
275
直播平均件单价
¥
36.19
视频带货数据
视频结算额占比
0
%
单视频结算额
¥0-250
视频GPM
-
视频平均件单价
¥17.4
带货商品最多品类TOP5
一级类目
二级类目
三级类目
生鲜占比最高39.83%
品牌集中度TOP5
示例品牌占比最高11.15%
带货商品
主推类目
不限
个护家清(81)
食品饮料(80)
关联直播场次
43
`;

test('observed profile retains ranges, period and section-specific metrics', () => {
  const record = parseProfileText(OBSERVED_PROFILE, PROFILE);
  assert.equal(record.id, 'v2_test123');
  assert.equal(record.name, '测试达人（示例）');
  assert.equal(record.followers, '4.2万');
  assert.equal(record.settlement, '¥25万-50万');
  assert.equal(record.liveSettlement, null);
  assert.equal(record.avgPrice, '¥36.19');
  assert.equal(record.liveShare, '92.1%');
  assert.equal(record.gpm, '100-500');
  assert.equal(record.category, null, 'top-selling product category is not a creator primary-category label');
  assert.equal(record.topCategory, '生鲜');
  assert.equal(record.liveSessions, null, 'product-associated live sessions are not a creator activity metric');
  assert.equal(record.location, '江西·南昌');
  assert.equal(record.period, '2026/11/05 至 2026/12/05');
  assert.equal(record.contentType, '直播带货');
  assert.equal(record.verified, false);
  assert.ok(record.evidence.topCategory.includes('页面展示的商品品类'));
  assert.ok(!Object.keys(record).some(key => /wechat|phone/i.test(key)));
});

test('missing fields remain missing rather than using product filters or video data', () => {
  const record = parseProfileText(`达人名称：测试达人
粉丝数：1.2万
视频带货数据
视频平均件单价 ¥17.4
视频GPM 100-500
主推类目
不限
个护家清(81)
食品饮料(80)
`, PROFILE);
  assert.equal(record.name, '测试达人');
  assert.equal(record.avgPrice, null);
  assert.equal(record.gpm, null);
  assert.equal(record.category, null);
  assert.equal(record.period, null);
  assert.equal(record.contentType, null);
  assert.equal(record.settlement, null);
});

test('profile does not relabel explicit live total as overall total', () => {
  const record = parseProfileText('达人名称：测试达人\n直播结算总额 ¥10万-25万', PROFILE);
  assert.equal(record.liveSettlement, '¥10万-25万');
  assert.equal(record.settlement, null);
});

test('card parsing only accepts explicit labels and keeps intervals', () => {
  const record = parseCardText(`测试达人
粉丝数：8.6万
主推类目：个护家清/个人护理
内容类型：直播带货
近30天
直播结算总额：10w-100w
直播平均件单价：29.9
直播GPM：100-500
开播场次：21
`, PROFILE, '测试达人');
  assert.equal(record.category, '个护家清/个人护理');
  assert.equal(record.contentType, '直播带货');
  assert.equal(record.liveSettlement, '10w-100w');
  assert.equal(record.settlement, null);
  assert.equal(record.avgPrice, '29.9');
  assert.equal(record.gpm, '100-500');
  assert.equal(record.liveSessions, '21');
  assert.equal(record.period, '近30天');
});

test('zero is retained and unavailable fields do not become zero', () => {
  const record = parseProfileText(`达人名称：零值测试
核心数据
结算总额 ¥0-250
直播带货数据
直播带货结算占比 0%
直播平均件单价 暂无
直播GPM -
`, PROFILE);
  assert.equal(record.settlement, '¥0-250');
  assert.equal(record.liveShare, '0%');
  assert.equal(record.avgPrice, null);
  assert.equal(record.gpm, null);
});

test('inline profile title near fans and unavailable title handling', () => {
  assert.equal(parseProfileText('一位主播 4.2万粉丝\n江西·南昌', PROFILE).name, '一位主播');
  assert.equal(parseProfileText('首页\n粉丝分析\n核心数据\n结算总额 ¥500', PROFILE).name, null);
  assert.equal(parseProfileText('测试', 'https://evil.test/daren-profile?uid=abc'), null);
});

test('skincare history is explicitly a current-page sample and shampoo is not counted', () => {
  const sample = summarizeProducts(['洗面奶洁面乳', '二硫化硒洗发水', '精华面霜', '黑糯玉米', '精华面霜'], 331);
  assert.equal(sample.productSampleSize, 4);
  assert.equal(sample.productTotal, 331);
  assert.equal(sample.skincareHits, 2);
  assert.match(sample.productSampleScope, /非完整历史/);
  const profile = parseProfileText(OBSERVED_PROFILE, PROFILE, { productNames: ['洗发水', '防晒面霜'], productTotal: 331 });
  assert.equal(profile.skincareHits, 1);
  assert.equal(profile.productSampleSize, 2);
  assert.match(profile.evidence.productNames, /不代表完整历史/);
});

test('scene data retains its own period and explicit fields', () => {
  const result = parseSceneText(`场景分析
数据统计时间：2026/11/29 至 2026/12/05
整体数据
直播场次：8
累计观看人数：2.5万-5万
流量数据
场均观看人数：1,000-2,500
平均在线人数：120
人均观看时长：1分35秒
带货数据
观看成交转化率：2.5%
直播结算总额：¥10万-25万
直播GPM：100-500
`);
  assert.equal(result.scenePeriod, '2026/11/29 至 2026/12/05');
  assert.equal(result.scene.liveSessions, '8');
  assert.equal(result.scene.viewers, '2.5万-5万');
  assert.equal(result.scene.avgViewers, '1,000-2,500');
  assert.equal(result.scene.avgOnline, '120');
  assert.equal(result.scene.avgWatchDuration, '1分35秒');
  assert.equal(result.scene.conversionRate, '2.5%');
  assert.equal(result.scene.settlement, '¥10万-25万');
  assert.equal(result.scene.gpm, '100-500');
  assert.match(result.evidence['scene.avgOnline'], /平均在线人数/);
});

test('unknown scene labels stay null and product association is excluded', () => {
  const result = parseSceneText('关联直播场次 43\n视频GPM 100\n商品信息 20');
  assert.ok(Object.values(result.scene).every(value => value === null));
  assert.equal(result.scenePeriod, null);
});

test('scene percentage intervals are preserved rather than truncated', () => {
  const result = parseSceneText('直播场景\n成交转化率 2.5%-5%\n人均观看时长 1小时2分30秒');
  assert.equal(result.scene.conversionRate, '2.5%-5%');
  assert.equal(result.scene.avgWatchDuration, '1小时2分30秒');
});

test('mixed or unconfirmed scene metrics do not get attributed to live', () => {
  const mixed = parseSceneText('直播\n短视频\n平均在线人数 120\n成交转化率 3%');
  assert.equal(mixed.sceneVerifiedLive, false);
  assert.ok(Object.values(mixed.scene).every(value => value === null));
  assert.ok(mixed.issues.length);
  const confirmed = parseSceneText('平均在线人数 120\n成交转化率 3%', { confirmedLive: true });
  assert.equal(confirmed.sceneVerifiedLive, true);
  assert.equal(confirmed.scene.avgOnline, '120');
  const sections = parseSceneText('直播场景\n平均在线人数 120\n短视频数据\n平均在线人数 999');
  assert.equal(sections.scene.avgOnline, '120');
  const navigation = parseSceneText('直播场景\n短视频\n平均在线人数 999');
  assert.equal(navigation.sceneVerifiedLive, false);
  assert.equal(navigation.scene.avgOnline, null);
});

const LIST_HEADERS = ['Select all', '达人信息', '粉丝指数', '综合匹配度', '结算总额', '直播结算总额', '视频结算总额', '图文结算总额', '橱窗结算总额', '操作'];

test('observed creator-square row parses explicit columns from a separate header', () => {
  const cells = ['', '家居好物达人\n黑马达人\n智能家居/个护家清/3C数码家电\n生活家居\n江西·南昌\n有联系方式', '55.9万', '高匹配', '¥10万-25万', '¥10万-25万', '¥0-250', '-', '¥0-250', '邀请带货'];
  const row = parseListRow(cells, LIST_HEADERS, '家居好物达人', PROFILE, { period: '近30天', periodEvidence: '以下数据均为达人近30天数据 (数据更新延迟一天)', category: '智能家居/个护家清/3C数码家电', contentTheme: '生活家居' });
  assert.equal(row.name, '家居好物达人');
  assert.equal(row.followers, '55.9万');
  assert.equal(row.settlement, '¥10万-25万');
  assert.equal(row.liveSettlement, '¥10万-25万');
  assert.equal(row.category, '智能家居/个护家清/3C数码家电');
  assert.equal(row.contentTheme, '生活家居');
  assert.equal(row.contentType, '直播带货');
  assert.equal(row.period, '近30天');
  assert.match(row.evidence.liveSettlement, /「直播结算总额」列/);
  assert.match(row.evidence.period, /延迟一天/);
});

test('list rows map by header name, keep total and live separate and do not infer form from theme', () => {
  const headers = ['达人信息', '视频结算总额', '粉丝指数', '直播结算总额', '结算总额'];
  const cells = ['护肤达人\n个护家清\n生活家居', '¥10万-25万', '1.05万', '¥0-250', '¥25万-50万'];
  const row = parseListRow(cells, headers, '护肤达人', PROFILE, { period: '近30天', contentTheme: '生活家居' });
  assert.equal(row.followers, '1.05万');
  assert.equal(row.settlement, '¥25万-50万');
  assert.equal(row.liveSettlement, '¥0-250');
  assert.equal(row.category, '个护家清');
  assert.equal(row.contentType, null);
  assert.equal(row.contentTheme, '生活家居');
});

test('list column mismatch never shifts values into the wrong metric', () => {
  const row = parseListRow(['达人\n个护家清', '10万', '¥25万-50万'], LIST_HEADERS, '达人', PROFILE, { period: '近30天' });
  assert.equal(row.liveSettlement, null);
  assert.equal(row.settlement, null);
  assert.equal(row.followers, null);
  assert.match(row.issues[0], /表头与数据列未能对应/);
});

test('live split table accepts an extra empty scrollbar header without shifting columns', () => {
  const headers = ['', ...LIST_HEADERS.slice(1), ''];
  const cells = ['', '实际达人\n个护家清', '1.05万', '高匹配', '¥25万-50万', '¥10万-25万', '¥0-250', '¥0-250', '¥0-250', '邀请带货'];
  const row = parseListRow(cells, headers, '实际达人', PROFILE, { period: '近30天', category: '个护家清' });
  assert.equal(headers.length, 11);
  assert.equal(cells.length, 10);
  assert.equal(row.followers, '1.05万');
  assert.equal(row.settlement, '¥25万-50万');
  assert.equal(row.liveSettlement, '¥10万-25万');
  assert.equal(row.period, '近30天');
  assert.ok(!row.issues.some(issue => /表头与数据列/.test(issue)));
  const mismatched = parseListRow(cells, [...headers.slice(0, -1), '额外真实指标'], '实际达人', PROFILE);
  assert.equal(mismatched.liveSettlement, null);
  assert.match(mismatched.issues[0], /表头与数据列未能对应/);
});

test('observed scene labels are read without using the per-session amount as a total', () => {
  const result = parseSceneText(`数据统计时间：2026/11/05 至 2026/12/05
重点指标
直播
视频
整体数据
直播场次 2
直播天数 2
直播观看人数 6.23万
场均直播时长 4时2分11秒
流量数据
平均在线人数 800
在线人数峰值 1594
人均观看时长 1分24秒
互动率 5.53%
带货数据
直播结算总额 10万-25万
场均直播结算额 10万-25万
直播GPM 50-100
直播数据趋势
直播场次
直播观看人数`, { confirmedLive: true });
  assert.equal(result.scenePeriod, '2026/11/05 至 2026/12/05');
  assert.equal(result.scene.liveSessions, '2');
  assert.equal(result.scene.viewers, '6.23万');
  assert.equal(result.scene.avgOnline, '800');
  assert.equal(result.scene.avgWatchDuration, '1分24秒');
  assert.equal(result.scene.settlement, '10万-25万');
  assert.equal(result.scene.gpm, '50-100');
  const onlyAverage = parseSceneText('直播场景\n场均直播结算额 1万-2.5万', { confirmedLive: true });
  assert.equal(onlyAverage.scene.settlement, null);
  const unselected = parseSceneText('平均在线人数 800\n直播数据趋势\n观看人数');
  assert.equal(unselected.sceneVerifiedLive, false);
});

test('wechat parsing reads the explicit visible field including a separate value line', () => {
  for (const text of ['达人微信号：wxid_abc123456', '微信号\nBusiness_99', '达人微信号：\n\n16812345678', '微信号 abc-123 复制']) {
    const parsed = parseWechatText(text);
    assert.equal(parsed.wechatStatus, 'collected');
    assert.ok(parsed.wechat);
    assert.match(parsed.evidence.wechat, /平台字段实际显示/);
  }
  assert.equal(parseWechatText('达人微信号：\n\n16812345678').wechat, '16812345678');
});

test('wechat parsing distinguishes masked, unavailable, restricted and not collected', () => {
  assert.equal(parseWechatText('达人微信号：***********').wechatStatus, 'masked');
  assert.equal(parseWechatText('微信号：wxid_ab****').wechatStatus, 'masked');
  assert.equal(parseWechatText('达人微信号：\n点击小眼睛查看').wechatStatus, 'masked');
  assert.equal(parseWechatText('达人微信号：暂无').wechatStatus, 'unavailable');
  assert.equal(parseWechatText('微信号：未授权').wechatStatus, 'restricted');
  assert.equal(parseWechatText('微信号：\n查看次数已用完').wechatStatus, 'restricted');
  assert.equal(parseWechatText('未采集微信字段').wechatStatus, 'not_collected');
});

test('wechat field status is local and is not polluted by an unauthorized metric elsewhere', () => {
  const parsed = parseWechatText('达人微信号：\nwxid_visible123\n直播GPM\n未授权');
  assert.equal(parsed.wechat, 'wxid_visible123');
  assert.equal(parsed.wechatStatus, 'collected');
  assert.equal(parseWechatText('达人微信号：********\n直播GPM：未授权').wechatStatus, 'masked');
});

test('phone fields and biography prose never become a guessed wechat account', () => {
  for (const text of ['达人手机号：13800138000', '电话：12345678', '达人简介：商务合作加微信 abc123', '达人简介：\n微信号：abc123']) {
    const parsed = parseWechatText(text);
    assert.equal(parsed.wechat, null);
    assert.equal(parsed.wechatStatus, 'not_collected');
    assert.ok(!JSON.stringify(parsed).includes('13800138000'));
  }
  const actualContact = parseWechatText('达人简介：\n欢迎合作\n达人手机号：13800138000\n达人微信号：\nwxid_realcontact');
  assert.equal(actualContact.wechat, 'wxid_realcontact');
  assert.ok(!JSON.stringify(actualContact).includes('13800138000'));
});

test('wechat parsing rejects ambiguous or malformed values and never repairs a mask', () => {
  for (const value of ['abc', 'a'.repeat(33), 'abc123@example.com', '<img src=x>', 'wxid_ab***', 'abc123 电话 13800138000']) {
    assert.equal(parseWechatText(`达人微信号：${value}`).wechat, null);
  }
  const distinct = parseWechatText('微信号：abc123\n微信号：xyz789');
  assert.equal(distinct.wechat, null);
  assert.equal(distinct.wechatStatus, 'unavailable');
  assert.equal(parseWechatText('微信号：abc123\n微信号：abc123').wechat, 'abc123');
});
