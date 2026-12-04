import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
const types = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', png: 'image/png', mp4: 'video/mp4' };
const publicFiles = new Set(['index.html', 'styles.css', 'app.js', 'domain.js', 'demo.js', 'api.js', 'assets/bookshop.png', 'assets/bookshop-clip.mp4']);

export async function staticFile(request, response, signedPage = false) {
  const path = new URL(request.url, 'http://localhost').pathname.slice(1) || 'index.html';
  if (!publicFiles.has(path)) return false;
  try {
    const body = await readFile(new URL(`../dist/${path}`, import.meta.url));
    const headers = {
      'Content-Type': types[path.split('.').at(-1)], 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; script-src 'self' https://telegram.org; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob:; frame-ancestors https://web.telegram.org https://telegram.org; base-uri 'none'; form-action 'self'",
      'Cache-Control': 'no-cache',
    };
    let status = 200;
    let payload = signedPage && path === 'index.html'
      ? Buffer.from(body.toString('utf8').replace('data-runtime="demo"', 'data-runtime="signed"'))
      : body;
    if (path.endsWith('.mp4')) {
      headers['Accept-Ranges'] = 'bytes';
      if (request.headers.range) {
        const match = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range);
        const first = Number(match?.[1]);
        const last = match?.[2] ? Math.min(Number(match[2]), body.length - 1) : body.length - 1;
        if (!match || first >= body.length || first > last) {
          response.writeHead(416, { ...headers, 'Content-Range': `bytes */${body.length}` }).end();
          return true;
        }
        status = 206;
        payload = body.subarray(first, last + 1);
        headers['Content-Range'] = `bytes ${first}-${last}/${body.length}`;
      }
    }
    response.writeHead(status, { ...headers, 'Content-Length': payload.length });
    response.end(request.method === 'HEAD' ? undefined : payload);
    return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const port = Number(process.env.PORT ?? 4187);
  const server = createServer(async (request, response) => {
    if (await staticFile(request, response)) return;
    response.writeHead(404).end();
  });
  server.listen(port, '127.0.0.1', () => console.log(`Close-up Review demo: http://127.0.0.1:${port}/`));
}
