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
