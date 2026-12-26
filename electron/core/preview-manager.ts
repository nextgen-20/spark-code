// Live preview: decide how a project can be shown in a browser and serve static
// sites with automatic reload. Electron-free so it can be tested.
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as path from 'node:path';

export type PreviewPlan =
  | { kind: 'static'; reason: string }
  | { kind: 'script'; command: string; reason: string }
  | { kind: 'none'; reason: string };

export async function detectPreviewPlan(root: string): Promise<PreviewPlan> {
  const exists = (p: string) => fs.stat(path.join(root, p)).then(() => true, () => false);
  if (await exists('package.json')) {
    let pkg: any = {};
    try { pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')); } catch { return { kind: 'none', reason: 'package.json could not be read.' }; }
    const scripts = pkg.scripts || {};
    const command = scripts.dev ? 'npm run dev' : scripts.start ? 'npm start' : scripts.serve ? 'npm run serve' : '';
    if (command) {
      const hasDeps = Object.keys({ ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) }).length > 0;
      if (hasDeps && !(await exists('node_modules'))) return { kind: 'none', reason: 'The project dependencies are not installed yet, so the app cannot start.' };
      return { kind: 'script', command, reason: `Runs with "${command}".` };
    }
  }
  if (await exists('index.html')) return { kind: 'static', reason: 'Plain web page served from the project folder.' };
  return { kind: 'none', reason: 'This project has no web page to preview. Check the build or test result instead.' };
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8', '.woff2': 'font/woff2', '.wasm': 'application/wasm',
};
const RELOAD_SNIPPET = `<script>(function(){var v=null;setInterval(function(){fetch('/__spark/version',{cache:'no-store'}).then(function(r){return r.text()}).then(function(t){if(v===null)v=t;else if(t!==v)location.reload()}).catch(function(){})},1000)})()</script>`;
const SKIP = new Set(['node_modules', '.git']);

async function newestMtime(root: string, depth = 0): Promise<number> {
  let newest = 0;
  let entries: import('node:fs').Dirent[] = [];
  try { entries = await fs.readdir(root, { withFileTypes: true }); } catch { return 0; }
  for (const e of entries) {
    if (SKIP.has(e.name)) continue;
    const full = path.join(root, e.name);
    if (e.isDirectory()) { if (depth < 5) newest = Math.max(newest, await newestMtime(full, depth + 1)); }
    else { try { newest = Math.max(newest, (await fs.stat(full)).mtimeMs); } catch { /* removed meanwhile */ } }
  }
  return newest;
}

export class PreviewManager {
  private servers = new Map<string, { server: http.Server; url: string }>();

  async startStatic(root: string): Promise<{ url: string; reused: boolean }> {
    const key = path.resolve(root);
    const existing = this.servers.get(key);
    if (existing) return { url: existing.url, reused: true };
    const server = http.createServer(async (req, res) => {
      try {
        const u = new URL(req.url || '/', 'http://127.0.0.1');
        if (u.pathname === '/__spark/version') {
          res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
          return void res.end(String(await newestMtime(key)));
        }
        let rel = decodeURIComponent(u.pathname);
        if (rel.endsWith('/')) rel += 'index.html';
        const abs = path.resolve(key, '.' + rel);
        const inside = abs === key || abs.startsWith(key + path.sep);
        const hidden = path.relative(key, abs).split(path.sep).some(part => part.startsWith('.') || part === 'node_modules');
        if (!inside || hidden) { res.writeHead(403); return void res.end('Forbidden'); }
        let data: Buffer;
        try { data = await fs.readFile(abs); } catch { res.writeHead(404, { 'content-type': 'text/plain' }); return void res.end('Not found'); }
        const ext = path.extname(abs).toLowerCase();
        res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        if (ext === '.html' || ext === '.htm') {
          const html = data.toString('utf8');
          return void res.end(html.includes('</body>') ? html.replace('</body>', `${RELOAD_SNIPPET}</body>`) : html + RELOAD_SNIPPET);
        }
        res.end(data);
      } catch { res.writeHead(500); res.end('Preview error'); }
    });
    await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve()); });
    const url = `http://127.0.0.1:${(server.address() as any).port}/`;
    this.servers.set(key, { server, url });
    return { url, reused: false };
  }

  urlFor(root: string) { return this.servers.get(path.resolve(root))?.url; }

  async stop(root: string) {
    const key = path.resolve(root);
    const s = this.servers.get(key);
    if (!s) return false;
    this.servers.delete(key);
    s.server.closeAllConnections?.();
    await new Promise<void>(r => s.server.close(() => r()));
    return true;
  }
  async stopAll() { for (const k of [...this.servers.keys()]) await this.stop(k); }
}
