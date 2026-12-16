// Serves dist/ with the headers of public/_headers, the way Cloudflare Pages does.
// Usage: node scripts/serve.mjs [port]     LOCAL_CONNECT adds one origin to the workers' connect-src.
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const port = Number(process.argv[2] ?? 4173);
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.json': 'application/json',
  '.wasm': 'application/wasm',
};

/** Parses a Cloudflare Pages _headers file into rules, in order. */
export function parseHeaders(text) {
  const rules = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith('#')) continue;
    if (!/^\s/.test(line)) rules.push({ path: line.trim(), remove: [], set: [] });
    else if (line.trim().startsWith('!')) rules.at(-1).remove.push(line.trim().slice(1).trim().toLowerCase());
    else {
      const at = line.indexOf(':');
      rules.at(-1).set.push([line.slice(0, at).trim(), line.slice(at + 1).trim()]);
    }
  }
  return rules;
}

const rules = parseHeaders(readFileSync(join(root, '_headers'), 'utf8'));

createServer((request, response) => {
  const path = decodeURIComponent(new URL(request.url, 'http://x').pathname);
  const headers = new Map();
  for (const rule of rules) {
    if (rule.path.endsWith('*') ? !path.startsWith(rule.path.slice(0, -1)) : rule.path !== path) continue;
    for (const name of rule.remove) headers.delete(name);
    for (const [name, value] of rule.set) headers.set(name.toLowerCase(), value);
  }
  if (process.env.LOCAL_CONNECT && path.startsWith('/workers/')) {
    headers.set(
      'content-security-policy',
      headers.get('content-security-policy').replace("connect-src 'self'", `connect-src 'self' ${process.env.LOCAL_CONNECT}`),
    );
  }
  let file = normalize(join(root, path));
  if (!file.startsWith(root)) return response.writeHead(403).end();
  if (!existsSync(file) || statSync(file).isDirectory()) {
    if (extname(path)) return response.writeHead(404).end();
    file = join(root, 'index.html');
  }
  response.writeHead(200, { ...Object.fromEntries(headers), 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(response);
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}`));
