import { createServer } from 'node:http';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import sharp from 'sharp';
import { Problem, text } from '../web/domain.js';
import { staticFile } from '../scripts/preview.mjs';
import { sessions } from './auth.mjs';
import { openStore } from './store.mjs';

const MB = 1024 ** 2;
const ID = '([a-f0-9-]{36})';
const imageTypes = { png: 'png', jpeg: 'jpeg', webp: 'webp' };
const privateHeaders = {
  'Cache-Control': 'private, no-store', Vary: 'Cookie, Authorization',
  'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
};

function reply(res, status, body, extra) {
  res.writeHead(status, { ...privateHeaders, 'Content-Type': 'application/json; charset=utf-8', ...extra });
  res.end(JSON.stringify(body));
}
async function json(req, limit = 12 * MB) {
  if (!req.headers['content-type']?.startsWith('application/json')) throw new Problem(415, 'Ожидается JSON.');
  if (Number(req.headers['content-length']) > limit) throw new Problem(413, 'Файл слишком большой.');
  let size = 0;
  const chunks = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw new Problem(413, 'Файл слишком большой.');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error();
    return value;
  } catch { throw new Problem(400, 'Не удалось прочитать форму.'); }
}
async function screenshot(input) {
  if (input == null) return null;
  if (!Array.isArray(input.markers) || input.markers.length > 3 || typeof input.data !== 'string') {
    throw new Problem(400, 'На скриншоте можно разместить до трёх меток.');
  }
  const markers = input.markers.map((mark) => {
    if (!mark || ![mark.x, mark.y].every((v) => Number.isFinite(v) && v >= 0 && v <= 1)) {
      throw new Problem(400, 'Метка должна находиться внутри скриншота.');
    }
    return { x: mark.x, y: mark.y, question: text(mark.question, 200, 'Вопрос у метки') };
  });
  const image = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(input.data);
  if (!image) throw new Problem(400, 'Выберите PNG, JPEG или WebP.');
  const raw = Buffer.from(image[2], 'base64');
  if (raw.length > 8 * MB) throw new Problem(413, 'Скриншот должен быть до 8 МиБ.');
  try {
    const pipeline = sharp(raw, { limitInputPixels: 16_000_000, autoOrient: true });
    if ((await pipeline.metadata()).format !== imageTypes[image[1]]) throw new Error('Wrong image format');
    const buffer = await pipeline.resize({ width: 2200, height: 2200, fit: 'inside', withoutEnlargement: true }).png().toBuffer();
    if (buffer.length > 8 * MB) throw new Error('Oversize normalized image');
    return { buffer, markers };
  } catch { throw new Problem(400, 'Не удалось обработать скриншот. Попробуйте сохранить его в другом формате.'); }
}

async function loadVideo(req, file) {
  if (req.headers['content-type']?.split(';')[0] !== 'video/mp4') throw new Problem(415, 'Загрузите видео в MP4.');
  if (Number(req.headers['content-length']) > 120 * MB) throw new Problem(413, 'Видео должно быть до 120 МиБ.');
  let size = 0;
  const limit = new Transform({
    transform(chunk, _encoding, done) {
      size += chunk.length;
      done(size <= 120 * MB ? null : new Problem(413, 'Видео должно быть до 120 МиБ.'), chunk);
    },
  });
  await pipeline(req, limit, createWriteStream(file, { flags: 'wx', mode: 0o600 }));
  const handle = await open(file, 'r');
  try {
    const start = Buffer.alloc(12);
    const { bytesRead } = await handle.read(start, 0, 12, 0);
    if (bytesRead < 12 || start.toString('ascii', 4, 8) !== 'ftyp') throw new Problem(400, 'Не удалось прочитать MP4.');
  } finally { await handle.close(); }
  return size;
}

function assetResponse(req, res, asset, data) {
  const size = asset.length;
  const headers = { ...privateHeaders, 'Content-Type': asset.kind === 'video' ? 'video/mp4' : 'image/png' };
  if (asset.kind === 'image') {
    res.writeHead(200, { ...headers, 'Content-Length': size }).end(req.method === 'HEAD' ? undefined : asset.bytes);
    return;
  }
  let start = 0;
  let end = size - 1;
  let partial = false;
  const range = req.headers.range;
  if (range) {
    const parts = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!parts || (!parts[1] && !parts[2])) return res.writeHead(416, { ...privateHeaders, 'Content-Range': `bytes */${size}` }).end();
    if (parts[1]) {
      start = Number(parts[1]); end = parts[2] ? Math.min(Number(parts[2]), end) : end;
    } else start = Math.max(0, size - Number(parts[2]));
    if (!Number.isSafeInteger(start) || start >= size || start > end) {
      return res.writeHead(416, { ...privateHeaders, 'Content-Range': `bytes */${size}` }).end();
    }
    partial = true;
    headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  }
  headers['Accept-Ranges'] = 'bytes';
  headers['Content-Length'] = end - start + 1;
  res.writeHead(partial ? 206 : 200, headers);
  if (req.method === 'HEAD') return res.end();
  const stream = createReadStream(join(data, asset.filename), { start, end });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}

export async function createApp(config) {
  await mkdir(config.data, { recursive: true, mode: 0o700 });
  const store = openStore(config);
  const auth = sessions(config);
  function viewer(session) {
    const actor = auth.actor(session);
    return { user: actor.id, author: actor.author, invited: actor.invited, openBooking: session.openBooking };
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const path = url.pathname;
      if (!path.startsWith('/api/')) {
        const signedPage = url.searchParams.get('mode') === 'server';
        if (['GET', 'HEAD'].includes(req.method) && await staticFile(req, res, signedPage)) return;
        return res.writeHead(404, privateHeaders).end();
      }
      const method = req.method;
      if (['POST', 'PUT'].includes(method) && req.headers.origin) {
        const origin = config.origin ?? `http://${req.headers.host}`;
        if (req.headers.origin !== origin) throw new Problem(403, 'Запрос с другого сайта отклонён.');
      }
      if (method === 'POST' && path === '/api/session') {
        const { session, cookie, token } = auth.login((await json(req, 16_384)).initData);
        return reply(res, 200, { ...viewer(session), token }, { 'Set-Cookie': cookie });
      }
      const session = auth.read(req.headers.cookie, req.headers.authorization);
      const actor = auth.actor(session);
      if (method === 'GET' && path === '/api/me') return reply(res, 200, viewer(session));
      if (method === 'GET' && path === '/api/slots') return reply(res, 200, store.slots(actor));
      if (method === 'POST' && path === '/api/reserve') {
        return reply(res, 200, store.reserve(actor, text((await json(req, 4096)).slotId, 100, 'Слот')));
      }
      if (path === '/api/bookings' && method === 'GET') return reply(res, 200, { bookings: store.mine(actor) });
      if (path === '/api/bookings' && method === 'POST') {
        const input = await json(req);
        text(input.holdId, 64, 'Резерв');
        return reply(res, 200, store.confirm(actor, input, await screenshot(input.screenshot)));
      }
      if (path === '/api/author' && method === 'GET') return reply(res, 200, store.queue(actor));
      if (path === '/api/author/slots' && method === 'POST') return reply(res, 200, store.slot(actor, await json(req, 4096)));
      const view = new RegExp(`^/api/bookings/${ID}$`).exec(path);
      if (view && method === 'GET') return reply(res, 200, store.get(actor, view[1]));
      const update = new RegExp(`^/api/bookings/${ID}/update$`).exec(path);
      if (update && method === 'POST') {
        const input = await json(req);
        return reply(res, 200, store.update(actor, update[1], input, await screenshot(input.screenshot)));
      }
      const action = new RegExp(`^/api/author/${ID}/(start|draft|issue|answer|cancel|extend)$`).exec(path);
      if (action && method === 'POST') return reply(res, 200, store.act(actor, action[1], action[2], await json(req, 16_384)));
      const upload = new RegExp(`^/api/author/${ID}/video$`).exec(path);
      if (upload && method === 'PUT') {
        store.checkUpload(actor, upload[1]);
        const id = randomUUID();
        const file = join(config.data, `${id}.mp4`);
        let result;
        try {
          const length = await loadVideo(req, file);
          result = store.attachVideo(actor, upload[1], id, length);
        } catch (error) {
          await rm(file, { force: true });
          throw error;
        }
        if (result.old) await rm(join(config.data, `${result.old}.mp4`), { force: true });
        return reply(res, 200, { src: result.src });
      }
      const asset = new RegExp(`^/api/assets/${ID}$`).exec(path);
      if (asset && ['GET', 'HEAD'].includes(method)) return assetResponse(req, res, store.asset(actor, asset[1]), config.data);
      return reply(res, 404, { error: 'Разбор недоступен.' });
    } catch (error) {
      if (res.headersSent || res.destroyed) return;
      if (error instanceof Problem) return reply(res, error.status, { error: error.message });
      console.error(error.name, error.code);
      return reply(res, 500, { error: 'Сохранить данные не удалось. Попробуйте ещё раз.' });
    }
  });
  return { server, store, close: async () => { await new Promise((resolve) => server.close(resolve)); store.close(); } };
}
