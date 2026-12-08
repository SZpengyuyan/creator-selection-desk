import { readFile, readdir, access } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(await readFile(path.join(root, 'manifest.json'), 'utf8'));
for (const file of ['dashboard.html', 'dashboard.css', 'dashboard.js', manifest.background.service_worker, 'collector.js', 'lib/ai.js', 'lib/parser.js', 'lib/scoring.js', 'lib/store.js']) await access(path.join(root, file));
for (const folder of ['', 'lib', 'scripts']) {
  for (const filename of await readdir(path.join(root, folder))) {
    if (!/\.(?:m?js)$/.test(filename)) continue;
    execFileSync(process.execPath, ['--check', path.join(root, folder, filename)], { stdio: 'inherit' });
  }
}
if (manifest.host_permissions.length !== 1 || manifest.host_permissions[0] !== 'https://buyin.jinritemai.com/*') throw new Error('Unexpected host permission');
const html = await readFile(path.join(root, 'dashboard.html'), 'utf8');
if (/<script(?![^>]*\bsrc=)[^>]*>/i.test(html) || /\son(?:click|change|submit)=/i.test(html)) throw new Error('Extension CSP disallows inline JavaScript');
if (/<\/[a-z]+\s+[^>]*>/i.test(html)) throw new Error('Malformed HTML closing tag');
console.log('检查通过：扩展文件、JavaScript 语法、站点权限与 CSP。');
