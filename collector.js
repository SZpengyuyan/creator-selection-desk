(function () {
  'use strict';
  if (location.hostname !== 'buyin.jinritemai.com' || location.protocol !== 'https:') return;
  const Parser = globalThis.CreatorParser;
  if (!Parser || !globalThis.chrome?.runtime?.onMessage) return;

  const previous = globalThis.__CREATOR_COLLECTOR_V3__;
  if (previous?.listener && chrome.runtime.onMessage.hasListener(previous.listener)) return;
  if (previous?.task) previous.task.stopped = true;
  const state = { task: null, syncTask: null, discoveringFilters: false, cancelledRuns: new Set(), listener: null };
  globalThis.__CREATOR_COLLECTOR_V3__ = state;
  const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
  const cleanSourceUrl = () => `${location.origin}${location.pathname}`;
  const isProfile = () => /(?:^|\/)daren-profile\/?$/.test(location.pathname);
  const isList = () => /(?:^|\/)(?:daren-square|author-square|daren-search)\/?$/.test(location.pathname);

  function visible(element) {
    if (!element || !element.isConnected || !element.getClientRects().length) return false;
    const style = getComputedStyle(element);
    return style.display !== 'none' && style.visibility !== 'hidden';
  }

  function pageText() {
    return document.body?.innerText || '';
  }

  function wechatRow() {
    // The observed contact line contains its own eye control. Never click an
    // unrelated eye, copy button, or a contact reference in the biography.
    const labels = Array.from(document.querySelectorAll('span, div, p, label')).filter(element => {
      const text = (element.innerText || '').trim();
      return visible(element) && text.length <= 350 && /^(?:达人)?微信号\s*[:：]/.test(text);
    }).sort((a, b) => a.innerText.length - b.innerText.length);
    let fallback = labels.length ? labels[0] : null;
    for (const label of labels) {
      for (let row = label, depth = 0; row && row !== document.body && depth < 4; row = row.parentElement, depth++) {
        const text = (row.innerText || '').trim();
        if (text.length > 350 || !/^(?:达人)?微信号\s*[:：]/.test(text)) break;
        // Some versions split the label and masked value into sibling spans.
        // Keep their shared local row even if no recognized eye is present.
        if (text.replace(/^(?:达人)?微信号\s*[:：]\s*/, '').trim()) fallback = row;
        const eye = row.querySelector('[class*="contact-item-btn"]');
        if (eye && visible(eye)) return { row, eye };
      }
    }
    return fallback ? { row: fallback, eye: null } : null;
  }

  async function extractWechat() {
    const read = () => Parser.parseWechatText(wechatRow()?.row.innerText || pageText());
    let result = read();
    if (result.wechatStatus === 'masked') {
      const eye = wechatRow()?.eye;
      if (eye) {
        eye.click();
        result = await waitFor(() => {
          const current = read();
          if (['collected', 'unavailable', 'restricted'].includes(current.wechatStatus)) return current;
          const blocked = Array.from(document.querySelectorAll('[role="dialog"], [role="alert"], [class*="message-notice"]')).find(element => visible(element) && /(?:微信|联系方式|查看).*(?:次数|上限|限额|不足|权限|验证)|(?:今日|每日).*(?:次数|上限|限额)/.test(element.innerText || ''));
          return blocked ? { wechat: null, wechatStatus: 'restricted', evidence: { wechat: '平台提示联系方式查看受限，请在原页核实。' } } : null;
        }, 6500) || read();
        if (result.wechatStatus === 'masked') result.evidence.wechat = '已点击微信行的小眼睛，但等待后仍为掩码，未保存星号。';
      } else result.evidence.wechat = '微信仍为掩码，未找到可识别的微信查看按钮。';
    }
    if (result.wechatStatus === 'collected') result.wechatCapturedAt = new Date().toISOString();
    return result;
  }

  function assertAccessiblePage() {
    const text = pageText();
    const blockMessage = text.match(/拖动滑块完成验证|请完成下方验证|请完成安全验证|访问过于频繁|操作过于频繁|请先登录|登录后查看|账号无权访问|暂无查看权限/);
    if (blockMessage) throw new Error(`页面提示“${blockMessage[0]}”，扫描已暂停，请在原网页处理后重新开始。`);
  }

  function activeTask(task) {
    return state.task === task && !task.stopped;
  }

  async function notify(task, type, data) {
    if (!activeTask(task)) return false;
    try {
      const response = await chrome.runtime.sendMessage({ type, runId: task.runId, ...data });
      if (response?.ok === false) {
        task.stopped = true;
        return false;
      }
      return activeTask(task);
    } catch (_) {
      task.stopped = true;
      return false;
    }
  }

  function profileAnchors(root = document) {
    return Array.from(root.querySelectorAll('a[href]')).filter(anchor => visible(anchor) && Parser.safeProfileUrl(anchor.href));
  }

  function cardContainer(anchor) {
    const row = anchor.closest('tr, [role="row"], [data-row-key]');
    if (row && row.innerText?.length < 7000) return row;
    let chosen = anchor;
    let element = anchor;
    for (let depth = 0; element?.parentElement && depth < 7; depth++) {
      element = element.parentElement;
      if (element === document.body || element === document.documentElement) break;
      const urls = new Set(profileAnchors(element).map(link => Parser.safeProfileUrl(link.href)));
      const text = element.innerText?.trim() || '';
      if (urls.size > 1 || text.length > 5000) break;
      if (urls.size === 1 && text.length >= (chosen.innerText?.length || 0)) chosen = element;
    }
    return chosen;
  }

  function linkName(anchor) {
    const direct = (anchor.innerText || '').trim();
    if (direct && direct.length <= 70 && !/^(查看|进入|打开|达人)?(主页|详情|达人主页)$/.test(direct) && !/\n/.test(direct)) return direct;
    const labelled = anchor.getAttribute('aria-label') || anchor.getAttribute('title') || '';
    if (labelled && labelled.length <= 70 && !/(查看|进入|打开).*(主页|详情)/.test(labelled)) return labelled;
    return undefined;
  }

  function nextPageControl() {
    if (!isList()) return { element: null, hasNext: null, reason: '当前地址不是已支持的达人列表页，不执行分页。' };
    const selectors = '[title="下一页"], [aria-label="下一页"], [aria-label="Next Page"], [title="Next Page"], .ant-pagination-next, [class*="pagination-next"]';
    const candidates = Array.from(document.querySelectorAll(selectors)).filter(element => {
      if (!visible(element) || element.closest('[role="dialog"]')) return false;
      return Boolean(element.closest('[class*="pagination"], nav, [role="navigation"], [aria-label*="分页"]'));
    });
    const controls = Array.from(new Set(candidates.map(element => element.closest('li') || element)));
    if (controls.length !== 1) {
      return { element: null, hasNext: null, candidateCount: controls.length, reason: controls.length ? '发现多个分页区域，为防止翻错表格已停止。' : '未识别到达人列表分页控件。' };
    }
    const control = controls[0];
    const button = control.matches('button') ? control : control.querySelector('button');
    const disabled = control.getAttribute('aria-disabled') === 'true' || control.hasAttribute('disabled') || /(?:^|[\s_-])disabled(?:[\s_-]|$)/i.test(String(control.className)) || Boolean(button?.disabled) || button?.getAttribute('aria-disabled') === 'true';
    return { element: control, hasNext: !disabled, candidateCount: 1, reason: disabled ? '已到最后一页。' : '' };
  }

  function extractList() {
    assertAccessiblePage();
    if (isProfile()) throw new Error('当前是达人主页，请切换到达人广场列表后开始扫描。');
    const deduplicated = new Map();
    // This rendered DOM layout was observed in the live creator square: the
    // header and body use separate tables; data-row-key is the profile UID.
    const headerTable = Array.from(document.querySelectorAll('table')).find(table => {
      const headers = Array.from(table.querySelectorAll('thead th')).map(cell => cell.innerText || '');
      return headers.some(label => /达人信息/.test(label)) && headers.some(label => /直播结算总额/.test(label));
    });
    if (headerTable) {
      const headers = Array.from(headerTable.querySelectorAll('thead th')).map(cell => (cell.innerText || cell.getAttribute('aria-label') || '').trim());
      const infoIndex = headers.findIndex(label => /达人信息/.test(label));
      const periodText = pageText().match(/以下数据均为达人\s*近\s*(?:7|15|30|60|90)\s*天数据[^\n]*/)?.[0] || '';
      const period = periodText.match(/近\s*(?:7|15|30|60|90)\s*天/)?.[0] || null;
      for (const row of document.querySelectorAll('tbody tr[data-row-key]')) {
        if (!visible(row) || row.getAttribute('aria-hidden') === 'true' || /measure-row/.test(String(row.className))) continue;
        const uid = row.getAttribute('data-row-key');
        const profileUrl = Parser.safeProfileUrl(`https://buyin.jinritemai.com/dashboard/servicehall/daren-profile?uid=${encodeURIComponent(uid || '')}`);
        if (!profileUrl) continue;
        const cells = Array.from(row.children).filter(cell => cell.tagName === 'TD' || cell.getAttribute('role') === 'cell');
        const infoCell = cells[infoIndex];
        if (!infoCell) continue;
        const name = (infoCell.querySelector('[class*="index-module__title___"]')?.innerText || '').trim();
        const descriptors = Array.from(infoCell.querySelectorAll('._daren-cell-desc > div > span')).map(span => (span.innerText || '').trim()).filter(Boolean);
        const category = descriptors[0] || null;
        const contentTheme = descriptors.slice(1).find(value => !/[·•]|所在地|省|市/.test(value)) || null;
        const location = descriptors.slice(1).find(value => /[·•]|所在地/.test(value)) || null;
        const creator = Parser.parseListRow(cells.map(cell => cell.innerText || ''), headers, name, profileUrl, { category, contentTheme, location, period, periodEvidence: periodText, sourceUrl: cleanSourceUrl() });
        const level = (infoCell.innerText || '').match(/(?:^|\s)(LV[0-6])(?:\s|$)/i);
        if (creator && level) {
          creator.creatorLevel = level[1].toUpperCase().replace('LV', 'L');
          creator.evidence.creatorLevel = `达人信息显示 ${level[1].toUpperCase()}`;
        }
        if (creator) deduplicated.set(creator.id, creator);
      }
    }
    for (const anchor of profileAnchors()) {
      const profileUrl = Parser.safeProfileUrl(anchor.href);
      const container = cardContainer(anchor);
      const creator = Parser.parseCardText(container.innerText || '', profileUrl, linkName(anchor));
      if (!creator) continue;
      creator.sourceUrl = cleanSourceUrl();
      const previous = deduplicated.get(creator.id);
      if (!previous || Object.keys(creator.evidence).length > Object.keys(previous.evidence).length) deduplicated.set(creator.id, creator);
    }
    const creators = Array.from(deduplicated.values());
    const next = nextPageControl();
    return {
      creators,
      profileUrls: creators.map(creator => creator.profileUrl),
      pageUrl: cleanSourceUrl(),
      hasNext: next.hasNext,
      issues: creators.length ? (next.reason && next.hasNext === null ? [next.reason] : []) : ['没有识别到达人数据行身份或同域主页链接；当前列表结构可能需要适配，未采集任何虚构记录。'],
    };
  }

  async function waitFor(predicate, timeout = 10000, task) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (task && !activeTask(task)) throw new Error('扫描已停止。');
      assertAccessiblePage();
      const result = predicate();
      if (result) return result;
      await delay(350);
    }
    return null;
  }

  function extractProducts() {
    const productNames = [], observedProductPrices = [];
    const visitedRows = new Set();
    const productHeaders = table => {
      const headers = Array.from(table.querySelectorAll('thead th, [role="columnheader"]')).map(cell => (cell.innerText || '').trim());
      return headers.some(label => /^商品信息(?:\s|$)/.test(label)) && headers.some(label => /^店铺信息/.test(label)) && headers.some(label => /到手价/.test(label)) ? headers : null;
    };
    for (const table of document.querySelectorAll('table, [role="table"]')) {
      if (!visible(table)) continue;
      const headers = productHeaders(table);
      if (!headers) continue;
      const productIndex = headers.findIndex(label => /^商品信息(?:\s|$)/.test(label));
      const priceIndex = headers.findIndex(label => /^到手价(?:\s|$)/.test(label));
      let scope = table;
      // Sticky headers can live in a different table from the product rows.
      // Stay inside one table component and require one unambiguous product header.
      for (let ancestor = table.parentElement, depth = 0; ancestor && depth < 7; ancestor = ancestor.parentElement, depth++) {
        if (!/table-(?:wrapper|container|content)/.test(String(ancestor.className))) continue;
        const tables = Array.from(ancestor.querySelectorAll('table, [role="table"]'));
        if (tables.filter(candidate => productHeaders(candidate)).length === 1) {
          scope = ancestor;
          if (tables.length > 1) break;
        }
      }
      for (const row of scope.querySelectorAll('tbody tr, [role="row"]')) {
        if (visitedRows.has(row) || !visible(row) || row.getAttribute('aria-hidden') === 'true' || /measure-row/.test(String(row.className))) continue;
        visitedRows.add(row);
        const cells = Array.from(row.children).filter(cell => cell.tagName === 'TD' || cell.getAttribute('role') === 'cell' || cell.getAttribute('role') === 'gridcell');
        let headerLength = headers.length;
        while (headerLength > cells.length && !headers[headerLength - 1]) headerLength--;
        if (cells.length !== headerLength) continue;
        const name = (cells[productIndex]?.innerText || '').trim();
        if (name && name.length <= 500 && !/^商品信息$/.test(name)) {
          productNames.push(name);
          const priceCell = cells[priceIndex];
          const text = (priceCell?.innerText || '').trim();
          const prices = text.match(/[¥￥]\s*[\d,]+(?:\.\d+)?/g) || [];
          // When the cell contains two prices, without a verified visual/DOM
          // distinction neither is safely attributable to the actual price.
          if (prices.length === 1) observedProductPrices.push(prices[0].replace(/\s/g, ''));
        }
      }
    }
    const totalText = pageText().replace(/\s+/g, ' ').match(/共\s*([\d,]+)\s*个带货商品/);
    const total = totalText ? Number(totalText[1].replace(/,/g, '')) : null;
    return { ...Parser.summarizeProducts(productNames, total), observedProductPrices };
  }

  function scenePanel(sceneTab) {
    const panelId = sceneTab.getAttribute('aria-controls');
    const panel = panelId ? document.getElementById(panelId) : document.querySelector('[role="tabpanel"][aria-labelledby="daren-profile-main-tabs-tab-3"]');
    // The current live site exposes an empty ARIA tab panel; its actual scene
    // content is rendered as a sibling. Do not let the empty stub hide it.
    return panel && visible(panel) && (panel.innerText || '').trim() ? panel : null;
  }

  function liveSceneControl(sceneTab) {
    const panel = scenePanel(sceneTab) || document.body;
    if (!panel || !visible(panel)) return null;
    const controls = Array.from(panel.querySelectorAll('[role="tab"], [role="radio"], input[type="radio"]'));
    return controls.find(control => {
      if (!visible(control) && !visible(control.closest('label'))) return false;
      const label = (control.innerText || control.getAttribute('aria-label') || control.closest('label')?.innerText || '').trim();
      return /^(?:直播|直播带货|直播场景)$/.test(label);
    }) || null;
  }

  function selectedControl(control) {
    return Boolean(control && (control.getAttribute('aria-selected') === 'true' || control.getAttribute('aria-checked') === 'true' || control.checked === true));
  }

  function sceneText(sceneTab) {
    const panel = scenePanel(sceneTab);
    if (panel && visible(panel)) {
      const ownText = panel.innerText || '';
      const globalPeriod = pageText().match(/(?:数据统计时间|统计周期|数据周期)\s*[:：]?\s*(?:\d{4}[\/年.-]\d{1,2}[\/月.-]\d{1,2}日?\s*(?:至|到|~|～|—|–|-)\s*\d{4}[\/年.-]\d{1,2}[\/月.-]\d{1,2}日?|近\s*\d+\s*天)/)?.[0];
      return globalPeriod && !/(?:数据统计时间|统计周期|数据周期)/.test(ownText) ? `${globalPeriod}\n${ownText}` : ownText;
    }
    // If a tab panel is not exposed, only read after the data pane has gone away.
    return !/直播带货数据/.test(pageText()) ? pageText() : '';
  }

  async function extractProfile(options = {}) {
    assertAccessiblePage();
    const profileUrl = Parser.safeProfileUrl(location.href);
    if (!profileUrl) throw new Error('当前页面不是受支持的精选联盟达人主页。');
    const expectedName = typeof options.expectedName === 'string' ? options.expectedName.trim() : '';
    const containsExpectedName = text => !expectedName || text.replace(/\s+/g, '').includes(expectedName.replace(/\s+/g, ''));
    // SPA navigation may finish before the creator identity or tabs mount.
    // A generic “粉丝分析” skeleton is not evidence that a profile has loaded.
    const mounted = await waitFor(() => {
      const text = pageText();
      const parsed = Parser.parseProfileText(text, profileUrl);
      const tab = document.getElementById('daren-profile-main-tabs-tab-4');
      return parsed?.name && tab && visible(tab) && containsExpectedName(text) ? { dataTab: tab } : null;
    }, 15000);
    if (!mounted) throw new Error('达人身份或带货分析页签尚未加载，未将页面骨架记为采集成功。');
    const originalTab = document.querySelector('[id^="daren-profile-main-tabs-tab-"][aria-selected="true"]');
    let switched = false;
    let creator;
    let contact;
    try {
      try { contact = await extractWechat(); }
      catch (_) { contact = { wechat: null, wechatStatus: 'failed', evidence: { wechat: '读取微信时发生错误，可在原主页重试。' } }; }
      if (options.switchTabs) {
        const dataTab = document.getElementById('daren-profile-main-tabs-tab-4') || mounted.dataTab;
        if (dataTab && visible(dataTab) && dataTab.getAttribute('aria-selected') !== 'true') {
          dataTab.click();
          switched = true;
        }
      }
      let stableSignature = '', stableSince = 0;
      creator = await waitFor(() => {
        const text = pageText();
        const parsed = Parser.parseProfileText(text, profileUrl);
        if (!parsed?.name || !containsExpectedName(text)) return null;
        if (options.switchTabs && !/直播带货数据|直播平均件单价|直播平均客单价/.test(text)) return null;
        const keys = ['settlement', 'liveSettlement', 'liveShare', 'avgPrice', 'gpm'];
        const hasActualValue = keys.some(key => Number.parseFloat(String(parsed[key] || '').replace(/[¥￥,，\s]/g, '')) > 0);
        if (!hasActualValue) return null;
        const signature = JSON.stringify(keys.map(key => parsed[key]));
        if (signature !== stableSignature) { stableSignature = signature; stableSince = Date.now(); return null; }
        return Date.now() - stableSince >= 800 ? parsed : null;
      }, 12000);
      if (!creator) {
        creator = Parser.parseProfileText(pageText(), profileUrl);
        if (!creator?.name || !containsExpectedName(pageText())) throw new Error('带货分析达人身份无法核实，已暂停。');
        for (const key of ['settlement', 'liveSettlement', 'liveShare', 'avgPrice', 'gpm']) { creator[key] = null; delete creator.evidence[key]; }
        creator.issues.push('未读取到稳定的带货分析数值；未将加载占位的零值当成真实业绩，仍尝试补充商品样本与直播场景。');
      }
      let productSample = extractProducts();
      if (!productSample.productSampleSize) productSample = await waitFor(() => {
        const sample = extractProducts();
        return sample.productSampleSize ? sample : null;
      }, 4500) || productSample;
      Object.assign(creator, productSample);
      creator.evidence.productNames = `当前可见商品表采样${creator.productSampleSize}个商品，其中${creator.skincareHits}个名称命中护肤关键词；不代表完整历史商品。`;
      creator.evidence.observedProductPrices = `带货商品表到手价：读取到 ${creator.observedProductPrices.length} 个单一明确价格；多价格或缺失的商品未计入，仅为当前页面样本。`;
      if (options.switchTabs) {
        const sceneTab = document.getElementById('daren-profile-main-tabs-tab-3');
        if (sceneTab && visible(sceneTab)) {
          sceneTab.click();
          switched = true;
          await waitFor(() => sceneTab.getAttribute('aria-selected') === 'true' && sceneText(sceneTab).trim(), 4500);
          const liveControl = await waitFor(() => liveSceneControl(sceneTab), 4500);
          if (liveControl && !selectedControl(liveControl)) {
            liveControl.click();
            await waitFor(() => selectedControl(liveControl), 4500);
          }
          let lastScene = null;
          const sceneResult = await waitFor(() => {
            if (sceneTab.getAttribute('aria-selected') !== 'true') return null;
            const text = sceneText(sceneTab);
            if (!text.trim()) return null;
            const parsed = Parser.parseSceneText(text, { confirmedLive: selectedControl(liveControl) });
            lastScene = parsed;
            return Object.values(parsed.scene).some(value => value !== null) ? parsed : null;
          }, 4500);
          if (sceneResult) {
            creator.scene = sceneResult.scene;
            creator.scenePeriod = sceneResult.scenePeriod;
            creator.sceneVerifiedLive = sceneResult.sceneVerifiedLive;
            Object.assign(creator.evidence, sceneResult.evidence);
            if (sceneResult.scene.settlement && sceneResult.scenePeriod && sceneResult.scenePeriod === creator.period) {
              creator.liveSettlement = sceneResult.scene.settlement;
              creator.evidence.liveSettlement = `场景分析（已确认同统计周期）直接展示直播结算额：${sceneResult.evidence['scene.settlement']}`;
              if (Number.parseFloat(creator.liveSettlement.replace(/[¥￥,，\s]/g, '')) > 0) {
                creator.contentType = '直播带货';
                creator.evidence.contentType = '同周期直播场景存在已展示的直播结算记录。';
              }
            }
            if (!creator.liveSessions && sceneResult.scene.liveSessions && sceneResult.scenePeriod && sceneResult.scenePeriod === creator.period) {
              creator.liveSessions = sceneResult.scene.liveSessions;
              creator.evidence.liveSessions = `场景分析（已确认同统计周期）：${sceneResult.evidence['scene.liveSessions']}`;
            }
            if (sceneResult.scenePeriod !== creator.period) {
              creator.issues.push('场景分析单独保存统计周期，不与带货分析跨周期合并。');
            }
          } else {
            creator.scene = null;
            creator.scenePeriod = null;
            creator.sceneVerifiedLive = false;
            creator.issues.push(...(lastScene?.issues || []));
            creator.issues.push('未读取到明确的场景分析指标，需在原页核实；未猜测图表数值。');
          }
        }
      }
      if (contact) {
        const { evidence, ...fields } = contact;
        Object.assign(creator, fields);
        Object.assign(creator.evidence, evidence);
      }
      return creator;
    } finally {
      if (switched && originalTab?.isConnected && originalTab.getAttribute('aria-selected') !== 'true') originalTab.click();
    }
  }

  function recognizedListRows() {
    return Array.from(document.querySelectorAll('tbody tr[data-row-key]')).filter(row => {
      if (!visible(row) || row.getAttribute('aria-hidden') === 'true' || /measure-row/.test(String(row.className))) return false;
      const uid = row.getAttribute('data-row-key');
      return Boolean(uid && Parser.safeProfileUrl(`https://buyin.jinritemai.com/dashboard/servicehall/daren-profile?uid=${encodeURIComponent(uid)}`));
    });
  }

  async function advanceVirtualList(task) {
    if (!isList()) return { advanced: false, end: false, reason: '当前不是已支持的达人列表页，未滚动未知区域。' };
    const rows = recognizedListRows();
    if (!rows.length) return { advanced: false, end: false, reason: '未识别到达人数据行，无法确认安全的列表滚动区域。' };
    const initialIds = new Set(rows.map(row => row.getAttribute('data-row-key')));
    let scroller = null;
    for (let ancestor = rows[0].closest('tbody')?.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const overflow = getComputedStyle(ancestor).overflowY;
      if (/^(?:auto|scroll)$/.test(overflow) && ancestor.clientHeight > 0 && ancestor.scrollHeight > ancestor.clientHeight + 1) {
        scroller = ancestor;
        break;
      }
    }
    scroller ||= document.scrollingElement;
    if (!scroller || !(scroller.clientHeight > 0) || typeof scroller.scrollBy !== 'function') return { advanced: false, end: false, reason: '未找到可确认的达人列表滚动容器，已停止。' };
    const hidden = document.visibilityState === 'hidden' || document.hidden === true;
    const maxSteps = 10;
    const waitPerStep = hidden ? 6000 : 4500;
    for (let step = 0; step < maxSteps; step++) {
      if (task && !activeTask(task)) return { advanced: false, end: false, reason: '扫描已停止。' };
      assertAccessiblePage();
      scroller.scrollBy({ top: Math.max(1, Math.floor(scroller.clientHeight * 0.8)), behavior: 'instant' });
      const deadline = Date.now() + waitPerStep;
      await delay(500);
      while (Date.now() <= deadline) {
        if (task && !activeTask(task)) return { advanced: false, end: false, reason: '扫描已停止。' };
        assertAccessiblePage();
        if (recognizedListRows().some(row => !initialIds.has(row.getAttribute('data-row-key')))) {
          return { advanced: true, end: false, reason: '有限滚动后已读取到新的达人数据行。' };
        }
        const remaining = deadline - Date.now();
        if (remaining <= 0) break;
        await delay(Math.min(350, remaining));
      }
      if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2) {
        return { advanced: false, end: true, reason: '已到当前达人列表底部，等待后未出现新的达人数据行。' };
      }
    }
    return { advanced: false, end: false, reason: `已连续滚动 ${maxSteps} 次，未读取到新达人，且列表尚未到达可确认的底部；请将达人广场切到前台，在达人列表区域继续向下滚动并确认是否还有结果，再重试。` };
  }

  async function advancePage(task) {
    assertAccessiblePage();
    const next = nextPageControl();
    if (isList() && next.candidateCount === 0) return advanceVirtualList(task);
    if (next.hasNext !== true) return { advanced: false, reason: next.reason, end: next.hasNext === false };
    const before = extractList().profileUrls.sort().join('|');
    if (!before) throw new Error('当前页无可识别达人，不执行分页。');
    if (task && !activeTask(task)) return { advanced: false, reason: '扫描已停止。', end: false };
    next.element.click();
    const changed = await waitFor(() => {
      const current = extractList();
      const signature = current.profileUrls.sort().join('|');
      return signature && signature !== before ? current : null;
    }, 14000, task);
    if (!changed) throw new Error('点击下一页后未识别到新达人，已停止扫描；请检查页面是否加载成功。');
    return { advanced: true, reason: '', end: false };
  }

  async function gatherPage(task, capacity, previouslySeen = new Set()) {
    const collected = new Map();
    const pageSeen = new Set();
    const duplicates = new Set();
    let quietPasses = 0;
    // Bounded scrolling picks up rows already rendered by virtualized lists.
    for (let pass = 0; pass < 5 && activeTask(task); pass++) {
      const snapshot = extractList();
      const previousCount = collected.size;
      for (const creator of snapshot.creators) {
        if (pageSeen.has(creator.id)) continue;
        pageSeen.add(creator.id);
        if (previouslySeen.has(creator.id)) { duplicates.add(creator.id); continue; }
        if (!collected.has(creator.id) && collected.size < capacity) collected.set(creator.id, creator);
      }
      if (collected.size >= capacity) break;
      quietPasses = collected.size === previousCount ? quietPasses + 1 : 0;
      if (quietPasses >= 2) break;
      window.scrollBy({ top: Math.max(400, window.innerHeight * 0.8), behavior: 'instant' });
      await delay(450);
    }
    return { creators: Array.from(collected.values()), duplicates: duplicates.size, observed: pageSeen.size };
  }

  async function runScan(task, options) {
    let pages = 0;
    let discovered = 0;
    let duplicates = 0;
    let completionReason = '';
    const seen = new Set();
    try {
      if (!isList()) throw new Error('请在精选联盟“达人广场”列表页开始扫描；当前地址不是已支持的列表页。');
      await notify(task, 'CREATOR_SCAN_PROGRESS', { patch: { status: 'running', message: '正在读取当前达人列表…', pages, discovered } });
      for (let index = 0; index < options.maxPages && activeTask(task); index++) {
        const gathered = await gatherPage(task, options.maxCreators - discovered, seen);
        if (!activeTask(task)) return;
        const pageCreators = gathered.creators;
        duplicates += gathered.duplicates;
        if (!gathered.observed) throw new Error('未识别到可读取的达人数据行或主页链接，当前列表可能需要适配；未采集任何虚构记录。');
        const fresh = pageCreators.filter(creator => !seen.has(creator.id)).slice(0, options.maxCreators - discovered);
        for (const creator of fresh) seen.add(creator.id);
        discovered += fresh.length;
        pages++;
        if (fresh.length) await notify(task, 'CREATOR_BATCH', { creators: fresh, page: pages });
        await notify(task, 'CREATOR_SCAN_PROGRESS', { patch: { status: 'running', message: `已读取 ${pages} 页，发现 ${discovered} 条不同主页记录（可能重复）。`, pages, discovered } });
        if (discovered >= options.maxCreators) { completionReason = `已达到${options.maxCreators}人上限`; break; }
        if (pages >= options.maxPages) { completionReason = `已达到${options.maxPages}批次上限`; break; }
        if (!activeTask(task)) return;
        const next = await advancePage(task);
        if (!next.advanced) {
          if (next.end) { completionReason = next.reason || '已到达人列表末尾'; break; }
          throw new Error(next.reason || '没有识别到安全的列表分页控件，已停止。');
        }
        await delay(650);
      }
      if (!completionReason) completionReason = discovered >= options.maxCreators ? `已达到${options.maxCreators}人上限` : pages >= options.maxPages ? `已达到${options.maxPages}批次上限` : '列表读取结束';
      const duplicateNote = duplicates ? `，跳过 ${duplicates} 位跨页重复达人` : '';
      await notify(task, 'CREATOR_SCAN_PROGRESS', { patch: { status: 'completed', message: `扫描完成：读取 ${pages} 页，发现 ${discovered} 位不同达人${duplicateNote}；${completionReason}。`, pages, discovered, duplicates, completionReason } });
    } catch (error) {
      await notify(task, 'CREATOR_SCAN_PROGRESS', { patch: { status: 'error', message: String(error?.message || error), pages, discovered } });
    } finally {
      if (state.task === task) state.task = null;
    }
  }

  const filterLabels = ['结算总额','直播结算总额','视频结算总额','图文结算总额','橱窗结算总额','场均结算额','直播观看次数','单视频结算额','视频观看次数','视频非推广流量占比','单图文结算额','图文观看次数','橱窗订单量','橱窗出单商品数','达人等级','粉丝指数','合作等级'];
  const complexLabels = ['达人画像','粉丝画像','粉丝偏好'];
  const personalCarePath = '个护家清/个人护理';
  const toggleLabels = ['结算率高','回复率高','有联系方式','未看过联系方式','可在线沟通','未沟通过','达人号','隐藏新闻号'];
  const norm = value => String(value || '').replace(/\s+/g, '').replace(/[–—]/g, '-');
  function selectedPlatformFilters() {
    const text = pageText(), section = text.split('已筛选')[1]?.split('重置筛选')[0] || '';
    return section.split('\n').map(s => s.trim()).filter(Boolean).map(s => {
      const match = s.match(/^([^：:]+)[：:]\s*(.+)$/);
      return match ? { key: match[1].trim(), values: match[2].split(/[,，、]/).map(v => v.trim()).filter(Boolean) } : { key: s, values: toggleLabels.includes(s) ? ['on'] : [] };
    });
  }
  function filterButton(label) {
    const matches = Array.from(document.querySelectorAll('button')).filter(b => visible(b) && norm(b.innerText) === norm(label));
    return matches.length === 1 ? matches[0] : null;
  }
  function contentTypeButtons() {
    // Collapsed rows keep clipped buttons in the DOM. Coordinates can overlap
    // another row, so find the label's own button container instead.
    const marker = name => Array.from(document.querySelectorAll('span, div, label')).filter(node => visible(node) && !node.children.length && norm(node.innerText) === name);
    const starts = marker('内容类型'), ends = marker('带货数据');
    if (starts.length !== 1 || ends.length !== 1) throw new Error('内容类型区域无法唯一识别，请在原页面设置');
    for (let scope = starts[0].parentElement; scope && scope !== document.body; scope = scope.parentElement) {
      if (scope.contains(ends[0])) break;
      const buttons = Array.from(scope.querySelectorAll('button')).filter(visible).map(button => ({ element: button, label: norm(button.innerText) })).filter(item => item.label && item.label !== '全部');
      if (!buttons.length) continue;
      if (new Set(buttons.map(item => item.label)).size !== buttons.length) break;
      return buttons;
    }
    throw new Error('内容类型选项无法唯一识别，请在原页面设置');
  }
  let openedFilter = null;
  function visibleFilterMenuElement(element) {
    if (!visible(element)) return false;
    const ancestors = [];
    for (let node = element; node; node = node.parentElement) ancestors.push(node);
    // In a background tab the platform's enter animation may remain at zero
    // opacity indefinitely even though this is the newly opened listbox.
    // Exiting nodes always take precedence if the animation is interrupted.
    const enteringAt = ancestors.findIndex(node => /(?:^|\s)aurora-slide-up-(?:enter|appear)(?:-prepare|-start|-active)?(?:\s|$)/.test(String(node.className || '')));
    // A cancelled enter animation can leave its class on an already closed
    // popup. Once closing starts, opacity must confirm closure normally.
    const closingThisMenu = openedFilter?.closing && (!openedFilter.root || ancestors.includes(openedFilter.root));
    const entering = enteringAt !== -1 && !closingThisMenu;
    if (ancestors.some(node => /(?:^|\s)aurora-slide-up-leave(?:-start|-active)?(?:\s|$)/.test(String(node.className || '')))) return false;
    try {
      if (element.checkVisibility?.({ checkOpacity: !entering, checkVisibilityCSS: true }) === false) return false;
    } catch { /* Older engines may not support the visibility options. */ }
    // Closed popup portals may retain their layout boxes while a parent fades
    // to opacity zero. Keep this check local to menus, not list/content rows.
    for (const [index, node] of ancestors.entries()) {
      const style = getComputedStyle(node);
      if ((Number.parseFloat(style.opacity) === 0 && (!entering || index > enteringAt)) || style.visibility === 'hidden' || style.visibility === 'collapse' || style.display === 'none') return false;
    }
    return true;
  }
  const visibleFilterMenus = () => Array.from(document.querySelectorAll('[role="listbox"]')).filter(visibleFilterMenuElement);
  function controlledFilterMenus(button) {
    const ids = (button.getAttribute?.('aria-controls') || '').split(/\s+/).filter(Boolean);
    return visibleFilterMenus().filter(menu => ids.includes(menu.id || menu.getAttribute('id')));
  }
  function currentOptions(menu) {
    return Array.from(menu.querySelectorAll('[role="option"]')).filter(visibleFilterMenuElement).map(el => ({ element: el, label: (el.innerText || el.getAttribute('aria-label') || '').trim() })).filter(x => x.label);
  }
  function closeFilter() {
    const menu = openedFilter;
    if (!menu || menu.closing) return;
    const stillOpen = menu.button.isConnected && menu.button.getAttribute?.('aria-expanded') !== 'false' && (!menu.root || visibleFilterMenuElement(menu.root));
    menu.closing = true;
    // These menus stay open after Escape. Toggle their own trigger instead;
    // an option may already have closed the menu, so do not reopen it.
    if (stillOpen) menu.button.click();
  }
  async function closeFilterAndWait() {
    const menu = openedFilter;
    if (!menu) return;
    closeFilter();
    const isClosed = () => menu.root ? !visibleFilterMenuElement(menu.root) : !visibleFilterMenus().some(root => !menu.before.has(root)) && menu.button.getAttribute?.('aria-expanded') !== 'true';
    // Background tab timers can be heavily throttled; check once more after
    // the wait expires in case the last delayed poll crossed the deadline.
    const closed = await waitFor(isClosed, 8000) || isClosed();
    if (!closed) throw new Error(`「${menu.label || '上一个筛选'}」菜单未能确认关闭，请先在原页面关闭菜单后重试`);
    if (openedFilter === menu) openedFilter = null;
  }
  async function openFilter(label) {
    const task = state.syncTask;
    await closeFilterAndWait();
    await ensureSyncActive(task);
    const button = filterButton(label);
    if (!button) throw new Error(`未找到唯一的「${label}」筛选控件`);
    const controlled = controlledFilterMenus(button);
    if (controlled.length > 1) throw new Error(`无法唯一确认「${label}」的独立菜单，请在原页面手动设置`);
    if (controlled.length === 1) {
      openedFilter = { button, root: controlled[0], label, closing: false };
      await closeFilterAndWait();
      await ensureSyncActive(task);
    } else if (button.getAttribute?.('aria-expanded') === 'true') throw new Error(`「${label}」已有无法确认归属的展开菜单，请先在原页面关闭`);
    const menu = { button, root: null, before: new Set(visibleFilterMenus()), label, closing: false };
    openedFilter = menu;
    button.click();
    const options = await waitFor(() => {
      const linked = controlledFilterMenus(button);
      const candidates = linked.length ? linked : visibleFilterMenus().filter(root => !menu.before.has(root));
      if (candidates.length > 1) throw new Error(`无法唯一确认「${label}」的独立菜单，请在原页面手动设置`);
      if (candidates.length !== 1 || button.getAttribute?.('aria-expanded') === 'false') return null;
      menu.root = candidates[0];
      const entries = currentOptions(menu.root);
      return entries.length ? entries : null;
    }, 2000);
    if (!options) throw new Error(`无法读取「${label}」的独立菜单，请在原页面手动设置`);
    return options;
  }
  async function discoverFilters() {
    if (!isList()) throw new Error('请选择达人广场页面');
    const groups = [];
    for (const label of filterLabels) {
      try {
        const entries = await openFilter(label);
        const options = [...new Set(entries.map(x => x.label).filter(x => !/^(不限|全部)$/.test(x)))].map(value => ({ label: value, value }));
        groups.push({ key: label, label, kind: 'multi', options, unsupported: false });
      } catch (error) { groups.push({ key: label, label, kind: 'unsupported', options: [], unsupported: true, reason: error.message }); }
      finally { await closeFilterAndWait(); }
    }
    try { groups.push({ key: '内容类型', label: '内容类型', kind: 'multi', options: contentTypeButtons().map(item => ({ label: item.label, value: item.label })), unsupported: false }); }
    catch (error) { groups.push({ key: '内容类型', label: '内容类型', kind: 'unsupported', options: [], unsupported: true, reason: error.message }); }
    // This is the one category path verified on the live platform. Discovering
    // it must not click a menu item, because that would apply a real filter.
    groups.push({ key: '主推类目', label: '主推类目', kind: 'category-preset', options: [{label: personalCarePath, value: personalCarePath}], unsupported: false });
    for (const label of toggleLabels) {
      const available = Boolean(filterButton(label));
      groups.push(available ? { key: label, label, kind: 'toggle', options: [{label: '开启', value: 'on'}], unsupported: false } : { key: label, label, kind: 'unsupported', options: [], unsupported: true, reason: '无法唯一识别该开关，请在原页面设置' });
    }
    groups.push(...complexLabels.map(label => ({ key: label, label, kind: 'unsupported', options: [], unsupported: true, reason: '请在精选联盟原页面设置，此项暂不能从工作台同步' })));
    return { groups, selected: selectedPlatformFilters() };
  }
  async function ensureSyncActive(task) {
    if (!task) return; // test helper; production always passes a run id.
    if (state.syncTask !== task || task.stopped || state.cancelledRuns.has(task.runId)) throw new Error('筛选同步已停止');
    const { scan } = await chrome.storage.local.get('scan');
    if (task.stopped || state.syncTask !== task || scan?.runId !== task.runId || scan?.status !== 'running') throw new Error('筛选同步已停止');
  }
  async function waitForVisibleSyncPage(task, timeout = 10000) {
    const started = Date.now();
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      await ensureSyncActive(task);
      if (document.visibilityState === 'visible' && document.hidden !== true) {
        console.info('[达人筛选台] source visibility confirmed', { event: 'source-visible', waitMs: Date.now() - started });
        return true;
      }
      await delay(250);
    }
    const visible = document.visibilityState === 'visible' && document.hidden !== true;
    console.warn('[达人筛选台] source visibility timeout', { event: 'source-visibility-timeout', waitMs: Date.now() - started, visibilityState: document.visibilityState, hidden: document.hidden === true });
    return visible;
  }
  function filterListSnapshot() {
    const rows = recognizedListRows();
    const busy = Array.from(document.querySelectorAll('[aria-busy="true"], [role="progressbar"]')).some(visible);
    const tables = Array.from(document.querySelectorAll('table') || []);
    const headers = tables.map(table => Array.from(table.querySelectorAll?.('thead th') || []).map(cell => (cell.innerText || cell.getAttribute('aria-label') || '').trim())).find(labels => labels.some(label => /达人信息/.test(label)) && labels.some(label => /直播结算总额/.test(label))) || [];
    const dataSignature = rows.map(row => {
      const cells = Array.from(row.children || []).filter(cell => cell.tagName === 'TD' || cell.getAttribute('role') === 'cell');
      if (!cells.length || !headers.length) return '';
      return cells.map((cell, index) => /操作|联系|微信/.test(headers[index] || '') ? '' : `${index}:${cell.innerText || ''}`).join('\t');
    }).join('\n');
    return { rows, busy, identity: rows.map(row => row.getAttribute('data-row-key')).join('\n'), signature: rows.map(row => `${row.getAttribute('data-row-key')}:${row.innerText || ''}`).join('\n'), dataSignature };
  }
  async function waitForFilterRefresh(before, task) {
    const started = Date.now();
    const hidden = document.visibilityState === 'hidden' || document.hidden === true;
    const deadline = started + (hidden ? 60000 : 30000), hardDeadline = started + 90000;
    let stableSignature = null, stableSince = null, polls = 0;
    let sawIdle = !before.busy, sawNewBusyCycle = false, completedBusyCycle = false;
    while (Date.now() < hardDeadline) {
      await ensureSyncActive(task);
      assertAccessiblePage();
      const current = filterListSnapshot();
      polls++;
      if (!current.busy) {
        if (sawNewBusyCycle) completedBusyCycle = true;
        sawIdle = true;
      } else if (sawIdle) {
        sawNewBusyCycle = true;
      }
      // A chip update or temporary empty table can precede the response. Accept
      // a changed row identity, actual row-node replacement, changed non-action
      // cell data, or a completed list loading cycle. Same IDs alone are not
      // evidence; action-cell text and unrelated row labels are ignored.
      const rowNodesReplaced = current.rows.length === before.rows.length && current.rows.some((row, index) => row !== before.rows[index]);
      const rowDataChanged = current.dataSignature && before.dataSignature && current.dataSignature !== before.dataSignature;
      const refreshed = current.identity !== before.identity || rowNodesReplaced || rowDataChanged || completedBusyCycle;
      if (refreshed && current.rows.length && !current.busy) {
        if (current.signature !== stableSignature || stableSince === null) {
          stableSignature = current.signature;
          stableSince = Date.now();
        }
        if (Date.now() - stableSince >= 700) {
          if (state.pendingFilterRefresh === before) state.pendingFilterRefresh = null;
          return;
        }
      } else stableSince = null;
      // Background tabs may delay the first timer well beyond the ordinary
      // deadline. Allow at least three observations and a pending stability
      // check. A hidden source page gets a longer observation window, although
      // production scan startup activates the source tab before this wait.
      if (Date.now() >= deadline && polls >= 3 && stableSince === null) break;
      await delay(350);
    }
    const recovery = hidden
      ? '来源页在后台可能被浏览器节流；请切回来源页置于前台，等加载结束且达人行出现，再返回工作台重试。'
      : '请在来源页确认加载结束且达人行已出现，再返回工作台重试。';
    throw new Error(`筛选标签已更新，但未能确认达人列表刷新完成；已暂停扫描。${recovery}同步的筛选条件可能保留，请先核实。`);
  }
  async function applyFilters(filters, task) {
    if (!isList() || !Array.isArray(filters)) throw new Error('同步筛选需要达人广场和有效条件');
    await ensureSyncActive(task);
    if (task && (document.visibilityState === 'hidden' || document.hidden === true)) {
      const visiblePage = await waitForVisibleSyncPage(task);
      if (!visiblePage) throw new Error('来源页没有切到前台，无法可靠确认筛选刷新；请在达人广场置于前台后重试。');
    }
    if (state.pendingFilterRefresh) await waitForFilterRefresh(state.pendingFilterRefresh, task);
    let refreshBefore = null;
    const noteFilterChange = () => {
      if (!refreshBefore) refreshBefore = filterListSnapshot();
      state.pendingFilterRefresh = refreshBefore;
      return refreshBefore;
    };
    const desired = new Map(filters.map(f => [f.key, Array.isArray(f.values) ? f.values.map(String) : []]));
    const current = selectedPlatformFilters();
    // Reject an attempted category replacement before touching any other
    // filters, including when the request contains both old and new paths.
    const existingCategories = current.filter(item => item.key === '主推类目').flatMap(item => item.values);
    const wantedCategories = desired.get('主推类目');
    if (existingCategories.length && (!wantedCategories || wantedCategories.length !== existingCategories.length || existingCategories.some(value => !wantedCategories.some(v => norm(v) === norm(value))))) throw new Error('来源页面已有主推类目，与工作台条件不一致；不会覆盖已有类目。');
    for (const item of current) {
      const requested = desired.get(item.key);
      if (!requested || (!filterLabels.includes(item.key) && !toggleLabels.includes(item.key) && item.key !== '内容类型' && item.values.some(value => !requested.some(v => norm(v) === norm(value))))) throw new Error(`来源页面已有筛选「${item.key}」，与工作台条件不一致；请先在原页面调整后重试。`);
    }
    for (const [key, values] of desired) {
      await ensureSyncActive(task);
      if (toggleLabels.includes(key)) {
        if (values.some(value => value !== 'on') || values.length > 1) throw new Error(`「${key}」的开关值无效，已暂停扫描`);
        const wanted = values.includes('on');
        const selected = () => selectedPlatformFilters().some(item => item.key === key && item.values.includes('on'));
        if (selected() !== wanted) {
          const button = filterButton(key);
          if (!button) throw new Error(`无法唯一定位「${key}」开关，已暂停扫描`);
          noteFilterChange();
          button.click();
          const changed = await waitFor(() => selected() === wanted, 5000);
          if (!changed) throw new Error(`「${key}」未能确认更改，已暂停扫描`);
        }
        continue;
      }
      if (key === '内容类型') {
        const current = selectedPlatformFilters().filter(item => item.key === key).flatMap(item => item.values);
        const toggle = [...current.filter(value => !values.some(v => norm(v) === norm(value))), ...values.filter(value => !current.some(v => norm(v) === norm(value)))];
        for (const value of toggle) {
          await ensureSyncActive(task);
          const matches = contentTypeButtons().filter(item => norm(item.label) === norm(value));
          if (matches.length !== 1) throw new Error(`无法唯一定位内容类型「${value}」，已暂停扫描`);
          const wasSelected = current.some(v => norm(v) === norm(value));
          noteFilterChange();
          matches[0].element.click();
          const changed = await waitFor(() => selectedPlatformFilters().some(item => item.key === key && item.values.some(v => norm(v) === norm(value))) !== wasSelected, 5000);
          if (!changed) throw new Error(`内容类型「${value}」未能确认更改，已暂停扫描`);
        }
        continue;
      }
      if (key === '主推类目') {
        const existing = selectedPlatformFilters().filter(item => item.key === key).flatMap(item => item.values);
        if (values.length === existing.length && values.every(value => existing.some(v => norm(v) === norm(value)))) continue;
        if (existing.length || values.length !== 1 || norm(values[0]) !== norm(personalCarePath)) throw new Error('其他主推类目请在来源页面设置；不会覆盖已有类目。');
        const button = filterButton('个护家清');
        if (!button) throw new Error('无法唯一定位「个护家清」类目菜单，请在来源页面设置。');
        const menus = () => Array.from(document.querySelectorAll('[role="menu"]')).filter(visibleFilterMenuElement);
        const beforeMenus = new Set(menus());
        await ensureSyncActive(task);
        button.click();
        let menu;
        try {
          const findMenu = () => {
            const candidates = menus().filter(root => !beforeMenus.has(root) && Array.from(root.querySelectorAll('[role="menuitemcheckbox"]')).some(item => norm(item.innerText) === '个人护理'));
            return candidates.length === 1 ? candidates[0] : null;
          };
          menu = await waitFor(findMenu, 8000);
          // Background tabs can delay a timer beyond the whole deadline. Make
          // one last observation after checking the run has not been stopped.
          await ensureSyncActive(task);
          if (!menu) menu = findMenu();
          if (!menu) throw new Error('无法唯一确认「个护家清」类目菜单，请在来源页面设置。');
          const matches = Array.from(menu.querySelectorAll('[role="menuitemcheckbox"]')).filter(item => visibleFilterMenuElement(item) && norm(item.innerText) === '个人护理');
          if (matches.length !== 1) throw new Error('无法唯一定位「个人护理」类目，请在来源页面设置。');
          await ensureSyncActive(task);
          if (selectedPlatformFilters().some(item => item.key === key)) throw new Error('来源页面主推类目已变化，已暂停；请重新读取筛选项后重试，不会覆盖已有类目。');
          noteFilterChange();
          matches[0].click();
          const isApplied = () => selectedPlatformFilters().some(item => item.key === key && item.values.some(value => norm(value) === norm(personalCarePath)));
          let applied = await waitFor(isApplied, 5000);
          await ensureSyncActive(task);
          if (!applied) applied = isApplied();
          if (!applied) throw new Error('未能确认个人护理类目已选择，已暂停扫描。');
        } finally {
          // The category menu responds to Escape; do not click an item to close it.
          document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        }
        continue;
      }
      if (!filterLabels.includes(key)) {
        if (!values.length) continue;
        const found = current.find(item => item.key === key);
        if (!found || values.some(value => !found.values.some(v => norm(v) === norm(value)))) throw new Error(`「${key}」暂不能自动设置，请先在来源页面选择并确认。`);
        continue;
      }
      // Remove only explicitly observed, unwanted values in this known group.
      // Never reset other groups and never proceed if the page cannot verify it.
      const existing = selectedPlatformFilters().filter(item => item.key === key).flatMap(item => item.values);
      for (const value of existing.filter(value => !values.some(wanted => norm(wanted) === norm(value)))) {
        try {
          await ensureSyncActive(task);
          const options = await openFilter(key), matching = options.filter(item => norm(item.label) === norm(value));
          if (matching.length !== 1) throw new Error(`「${key}」没有唯一选项「${value}」`);
          await ensureSyncActive(task);
          noteFilterChange();
          matching[0].element.click();
          const removed = await waitFor(() => !selectedPlatformFilters().some(item => item.key === key && item.values.some(v => norm(v) === norm(value))), 5000);
          if (!removed) throw new Error(`「${key}：${value}」未能在页面确认取消，已暂停扫描`);
        } finally { await closeFilterAndWait(); }
      }
      for (const value of values) {
        if (selectedPlatformFilters().some(item => item.key === key && item.values.some(v => norm(v) === norm(value)))) continue;
        try {
          await ensureSyncActive(task);
          const options = await openFilter(key), matching = options.filter(item => norm(item.label) === norm(value));
          if (matching.length !== 1) throw new Error(`「${key}」没有唯一选项「${value}」`);
          await ensureSyncActive(task);
          noteFilterChange();
          matching[0].element.click();
          const applied = await waitFor(() => selectedPlatformFilters().some(item => item.key === key && item.values.some(v => norm(v) === norm(value))), 5000);
          if (!applied) throw new Error(`「${key}：${value}」未能在页面筛选结果中核实，已暂停扫描`);
        } finally { await closeFilterAndWait(); }
      }
    }
    // Apply every requested chip first. The platform may briefly show no rows
    // between clicks (for example, while selecting several creator levels),
    // so waiting for refreshed rows after each value can stop the remaining
    // selections from ever being applied.
    if (refreshBefore) await waitForFilterRefresh(refreshBefore, task);
    const final = selectedPlatformFilters();
    for (const item of current) if (!filterLabels.includes(item.key) && !toggleLabels.includes(item.key) && item.key !== '内容类型' && !item.values.length && !final.some(entry => entry.key === item.key)) throw new Error(`无法核实已有筛选「${item.key}」，已暂停扫描`);
    for (const [key, values] of desired) if (toggleLabels.includes(key) && final.some(item => item.key === key) !== values.includes('on')) throw new Error(`无法核实「${key}」开关状态，已暂停扫描`);
    for (const [key, values] of desired) for (const value of values) if (!final.some(item => item.key === key && item.values.some(v => norm(v) === norm(value)))) throw new Error(`无法核实「${key}：${value}」，已暂停扫描`);
    for (const item of final) if (!desired.has(item.key) || item.values.some(v => !desired.get(item.key).some(value => norm(v) === norm(value)))) throw new Error(`发现额外筛选「${item.key}」，已暂停扫描`);
    return final;
  }

  state.listener = (message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return false;
    if (message.type === 'CREATOR_FILTER_DISCOVER') {
      if (state.discoveringFilters || state.syncTask || (state.task && !state.task.stopped)) {
        sendResponse({ ok: false, error: '该页面正在读取筛选选项或扫描，请等待当前任务完成。' });
        return false;
      }
      state.discoveringFilters = true;
      discoverFilters().finally(() => { state.discoveringFilters = false; }).then(result => sendResponse({ ok: true, ...result })).catch(error => sendResponse({ ok: false, error: error.message })); return true;
    }
    if (message.type === 'CREATOR_FILTER_APPLY') {
      const runId = String(message.runId || '');
      if (!runId || runId.length > 200 || state.cancelledRuns.has(runId) || state.syncTask || state.discoveringFilters || (state.task && !state.task.stopped)) { sendResponse({ ok: false, error: '筛选任务已停止、页面忙碌或缺少有效标识' }); return false; }
      const task = { runId, stopped: false }; state.syncTask = task;
      applyFilters(message.filters, task).finally(() => { if (state.syncTask === task) state.syncTask = null; }).then(selected => sendResponse({ ok: true, selected })).catch(error => sendResponse({ ok: false, error: error.message })); return true;
    }
    if (message.type === 'CREATOR_SCAN_V3_START') {
      if (state.discoveringFilters || state.syncTask) {
        sendResponse({ ok: false, error: '正在读取或同步筛选选项，请等待完成后再开始扫描。' });
        return false;
      }
      if (state.task && !state.task.stopped) {
        sendResponse({ ok: false, error: '该页面已有扫描任务，请先停止再重新开始。' });
        return false;
      }
      const runId = String(message.runId || '');
      if (!runId || runId.length > 200) {
        sendResponse({ ok: false, error: '扫描任务缺少有效 runId。' });
        return false;
      }
      if (state.cancelledRuns.has(runId)) {
        sendResponse({ ok: false, error: '扫描任务已停止，不能重新启动。' });
        return false;
      }
      const task = { runId, stopped: false };
      state.task = task;
      const options = {
        maxPages: Math.min(50, Math.max(1, Number.parseInt(message.maxPages, 10) || 1)),
        maxCreators: Math.min(500, Math.max(1, Number.parseInt(message.maxCreators, 10) || 100)),
      };
      sendResponse({ ok: true, runId });
      void runScan(task, options);
      return false;
    }
    if (message.type === 'CREATOR_SCAN_V3_STOP') {
      if (message.runId) {
        if (state.cancelledRuns.size >= 100) state.cancelledRuns.clear();
        state.cancelledRuns.add(String(message.runId));
      }
      if (state.syncTask && (!message.runId || message.runId === state.syncTask.runId)) state.syncTask.stopped = true;
      const task = state.task;
      if (task && (!message.runId || message.runId === task.runId)) {
        task.stopped = true;
        state.task = null;
      }
      sendResponse({ ok: true, runId: task?.runId || null });
      return false;
    }
    if (message.type === 'CREATOR_EXTRACT_V3_LIST') {
      try { sendResponse({ ok: true, ...extractList() }); }
      catch (error) { sendResponse({ ok: false, error: String(error?.message || error) }); }
      return false;
    }
    if (message.type === 'CREATOR_EXTRACT_V3_PROFILE') {
      extractProfile(message.options || {}).then(creator => sendResponse({ ok: true, creator })).catch(error => sendResponse({ ok: false, error: String(error?.message || error) }));
      return true;
    }
    if (message.type === 'CREATOR_SCAN_V3_NEXT') {
      advancePage().then(result => sendResponse({ ok: true, ...result })).catch(error => sendResponse({ ok: false, error: String(error?.message || error) }));
      return true;
    }
    return false;
  };
  chrome.runtime.onMessage.addListener(state.listener);
})();
