import type { ServerResponse } from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, sep } from 'node:path';

const pages = new Set(['/', '/dashboard', '/sessions', '/bots', '/logs', '/config']);
const contentTypes: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

/** Serve the Vite production bundle through the authenticated local console. */
export function createVueConsole(root: string) {
  return async (pathname: string, method: string | undefined, res: ServerResponse): Promise<boolean> => {
    if (method !== 'GET' && method !== 'HEAD') return false;
    const route = pathname.replace(/\/$/, '') || '/';
    const entry = pages.has(route);
    const asset = /^\/assets\/[A-Za-z0-9_.-]+\.(?:js|css|svg|png|ico|woff2)$/.test(route);
    if (!entry && !asset && route !== '/vite.svg') return false;
    const name = entry ? 'index.html' : route.slice(1);
    try {
      const base = await realpath(root);
      const path = await realpath(join(base, name));
      const location = relative(base, path);
      if (isAbsolute(location) || location === '..' || location.startsWith('..' + sep)) {
        res.writeHead(404).end();
        return true;
      }
      const body = await readFile(path);
      res.writeHead(200, {
        'Content-Type': contentTypes[extname(name)]!,
        'Content-Length': body.length,
        'Cache-Control': asset ? 'private, max-age=31536000, immutable' : 'no-store',
        'X-Content-Type-Options': 'nosniff',
      });
      res.end(method === 'HEAD' ? undefined : body);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw err;
      res.writeHead(404, { 'Cache-Control': 'no-store' }).end();
    }
    return true;
  };
}
