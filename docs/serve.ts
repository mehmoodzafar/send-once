// A tiny file server to look at the page on this computer: npm run page

import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';

const ROOT = import.meta.dirname;
const PORT = 5199;
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

/** The file for a request path, or null when it is not a page file inside docs/. */
export function fileFor(path: string): string | null {
  try {
    const name = decodeURIComponent(path.split('?')[0] ?? '');
    if (name.includes('\\')) return null; // Windows reads it as a folder mark, Linux as a letter.
    const file = resolve(ROOT, `.${name.endsWith('/') ? `${name}index.html` : name}`);
    return file.startsWith(ROOT + sep) && extname(file) in TYPES ? file : null;
  } catch {
    return null; // A broken %-code in the address.
  }
}

if (import.meta.main) {
  const server = createServer(async (request, response) => {
    const file = request.method === 'GET' ? fileFor(request.url ?? '/') : null;
    const content = file && (await readFile(file).catch(() => null));
    if (!file || !content) {
      response.writeHead(404).end('Not found');
      return;
    }
    response.writeHead(200, { 'content-type': TYPES[extname(file)] }).end(content);
  });
  server.listen(PORT, '127.0.0.1', () => console.log(`Open http://localhost:${PORT}`));
}
