import http from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.CREATOR_PREVIEW_PORT || 4173);
const allowed = new Set(['dashboard.html', 'dashboard.css', 'dashboard.js', 'lib/scoring.js', 'lib/store.js']);
const mime = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
http.createServer(async (request, response) => {
  try {
    const pathname = new URL(request.url, `http://127.0.0.1:${port}`).pathname;
    const filename = pathname === '/' ? 'dashboard.html' : decodeURIComponent(pathname.slice(1));
    if (!allowed.has(filename)) { response.writeHead(404); response.end('Not found'); return; }
    const content = await readFile(path.join(root, filename));
    response.writeHead(200, { 'Content-Type': mime[path.extname(filename)], 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    response.end(content);
  } catch { response.writeHead(500); response.end('Preview error'); }
}).listen(port, '127.0.0.1', () => console.log(`Local: http://127.0.0.1:${port}/dashboard.html`));
