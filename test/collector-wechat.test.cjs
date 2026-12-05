const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const collectorSource = readFileSync(join(__dirname, '../collector.js'), 'utf8');
const parserSource = readFileSync(join(__dirname, '../lib/parser.js'), 'utf8');
const listenerMarker = '  chrome.runtime.onMessage.addListener(state.listener);';
assert.equal(collectorSource.split(listenerMarker).length, 2, 'collector listener marker must be unique');
// Expose the private function only in this VM copy; production remains unchanged.
const instrumentedCollector = collectorSource.replace(listenerMarker, `  globalThis.__extractWechatForTest = extractWechat;\n${listenerMarker}`);

function fixture({ expanded = false, correctEye = true, restricted = false } = {}) {
  let elapsed = 0, revealAt = null, dialogAt = null;
  const clicks = { wechatEye: 0, phoneEye: 0, copy: 0, unrelated: 0, confirm: 0 };
  const value = 'fixture_wx_01'; // Synthetic, never a real contact.
  const epoch = Date.UTC(2020, 0, 1);

  class Element {
    constructor(tagName, { className = '', text = '', click } = {}) {
      this.tagName = tagName.toUpperCase();
      this.className = className;
      this.text = text;
      this.isConnected = true;
      this.parentElement = null;
      this.children = [];
      this.action = click;
    }
    get innerText() { return typeof this.text === 'function' ? this.text() : this.text; }
    getClientRects() { return [{}]; }
    append(...children) { for (const child of children) { child.parentElement = this; this.children.push(child); } }
    click() { this.action?.(); }
    querySelector(selector) {
      const matches = element => selector === '[class*="contact-item-btn"]'
        ? element.className.includes('contact-item-btn')
        : selector === 'button' && element.tagName === 'BUTTON';
      const search = node => {
        for (const child of node.children) {
          if (matches(child)) return child;
          const nested = search(child);
          if (nested) return nested;
        }
        return null;
      };
      return search(this);
    }
  }

  const shown = () => expanded || (revealAt !== null && elapsed >= revealAt);
  const rowText = () => `达人微信号：${shown() ? value : '***********'}`;
  const body = new Element('body');
  const row = new Element('div', { text: rowText });
  const label = new Element('span', { text: '达人微信号：' });
  const fieldValue = new Element('span', { text: () => shown() ? value : '***********' });
  const copy = new Element('button', { className: 'copy-contact', text: '复制', click: () => { clicks.copy++; } });
  row.append(label, fieldValue, copy);
  if (correctEye) {
    row.append(new Element('button', {
      className: 'profile-contact-item-btn',
      click() {
        clicks.wechatEye++;
        if (restricted) dialogAt = elapsed + 350;
        else revealAt = elapsed + 700;
      },
    }));
  }

  const phoneRow = new Element('div', { text: '达人手机号：***********' });
  const phoneLabel = new Element('span', { text: '达人手机号：***********' });
  phoneRow.append(phoneLabel, new Element('button', {
    className: 'profile-contact-item-btn',
    click: () => { clicks.phoneEye++; },
  }));
  const biography = new Element('div', { text: '达人简介：日常好物分享，合作请看联系方式。' });
  const unrelated = new Element('button', { text: '查看其他资料', click: () => { clicks.unrelated++; } });
  const dialog = new Element('div', { text: '今日查看联系方式次数已达上限' });
  dialog.append(new Element('button', { text: '确认', click: () => { clicks.confirm++; } }));
  body.append(biography, phoneRow, row, unrelated);
  body.text = () => [biography.innerText, phoneRow.innerText, row.innerText, dialogAt !== null && elapsed >= dialogAt ? dialog.innerText : ''].join('\n');

  const listeners = new Set();
  const context = vm.createContext({
    URL,
    Date: class extends Date {
      constructor(...args) { super(...(args.length ? args : [epoch + elapsed])); }
      static now() { return epoch + elapsed; }
    },
    setTimeout(callback, milliseconds) { elapsed += milliseconds; queueMicrotask(callback); },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    location: { hostname: 'buyin.jinritemai.com', protocol: 'https:', pathname: '/dashboard/servicehall/daren-profile', origin: 'https://buyin.jinritemai.com' },
    document: {
      body,
      querySelectorAll(selector) {
        if (selector === 'span, div, p, label') return [biography, phoneRow, phoneLabel, label, fieldValue, row];
        if (selector === '[role="dialog"], [role="alert"], [class*="message-notice"]') return dialogAt !== null && elapsed >= dialogAt ? [dialog] : [];
        if (selector === 'button') return [copy, unrelated, ...phoneRow.children.filter(child => child.tagName === 'BUTTON')];
        return [];
      },
    },
    chrome: { runtime: { onMessage: { hasListener: listener => listeners.has(listener), addListener: listener => listeners.add(listener) } } },
  });
  vm.runInContext(parserSource, context);
  vm.runInContext(instrumentedCollector, context);
  return { extract: () => context.__extractWechatForTest(), clicks, elapsed: () => elapsed, value };
}

test('masked WeChat reveals only through its own contact-row eye and waits for the rendered value', async () => {
  const page = fixture();
  const result = await page.extract();
  assert.equal(result.wechatStatus, 'collected');
  assert.equal(result.wechat, page.value);
  assert.equal(page.clicks.wechatEye, 1);
  assert.equal(page.clicks.phoneEye, 0);
  assert.equal(page.clicks.copy, 0);
  assert.equal(page.clicks.unrelated, 0);
  assert.equal(page.clicks.confirm, 0);
  assert.equal(page.elapsed(), 700, 'the collector must await asynchronous field rendering');
  assert.equal(result.wechatCapturedAt, new Date(Date.UTC(2020, 0, 1) + 700).toISOString());
});

test('an already visible WeChat value is read repeatedly without toggling the eye', async () => {
  const page = fixture({ expanded: true });
  const first = await page.extract();
  const second = await page.extract();
  assert.equal(first.wechatStatus, 'collected');
  assert.equal(second.wechatStatus, 'collected');
  assert.equal(second.wechat, page.value);
  assert.equal(page.clicks.wechatEye, 0);
  assert.equal(page.clicks.phoneEye, 0);
  assert.equal(page.clicks.copy, 0);
  assert.equal(page.elapsed(), 0);
});

test('a missing WeChat eye never clicks another contact eye or the copy button', async () => {
  const page = fixture({ correctEye: false });
  const result = await page.extract();
  assert.equal(result.wechatStatus, 'masked');
  assert.equal(result.wechat, null);
  assert.equal(Object.values(page.clicks).reduce((sum, count) => sum + count, 0), 0);
  assert.match(result.evidence.wechat, /未找到/);
  assert.equal(result.wechatCapturedAt, undefined);
});

test('a contact-view quota dialog yields restricted without confirming or clicking the dialog', async () => {
  const page = fixture({ restricted: true });
  const result = await page.extract();
  assert.equal(result.wechatStatus, 'restricted');
  assert.equal(result.wechat, null);
  assert.equal(page.clicks.wechatEye, 1);
  assert.equal(page.clicks.confirm, 0);
  assert.equal(page.clicks.phoneEye, 0);
  assert.equal(page.clicks.copy, 0);
  assert.equal(page.clicks.unrelated, 0);
  assert.equal(result.wechatCapturedAt, undefined);
  assert.match(result.evidence.wechat, /受限/);
});
