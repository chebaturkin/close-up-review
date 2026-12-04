import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../server/http.mjs';

const TOKEN = 'locally-generated-test-secret';
const INVITE = 'example-invite-key';
const AUTHOR = '901';
function telegram(id, now, start, token = TOKEN, offset = 0) {
  const values = {
    auth_date: String(Math.floor(now / 1000) + offset),
    query_id: `query-${id}`,
    user: JSON.stringify({ id: Number(id), first_name: 'Тест' }),
  };
  if (start) values.start_param = start;
  const content = Object.keys(values).sort().map((key) => `${key}=${values[key]}`).join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(token).digest();
  const hash = createHmac('sha256', secret).update(content).digest('hex');
  return new URLSearchParams({ ...values, hash }).toString();
}

async function setup(t) {
  await mkdir(join(process.cwd(), '.runtime'), { recursive: true });
  const data = await mkdtemp(join(process.cwd(), '.runtime/test-'));
  let now = Date.UTC(2026, 11, 4, 12);
  const app = await createApp({ data, botToken: TOKEN, sessionSecret: 'test-secret-not-a-production-credential', author: AUTHOR, invite: INVITE, now: () => now, secure: false, seed: true });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await app.close(); await rm(data, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${app.server.address().port}`;
  async function req(path, { cookie, json, body, method, headers = {} } = {}) {
    const response = await fetch(`${base}/api/${path}`, {
      method: method ?? (json === undefined ? 'GET' : 'POST'),
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(json === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      body: json === undefined ? body : JSON.stringify(json),
    });
    const data = response.headers.get('content-type')?.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer());
    return { status: response.status, data, headers: response.headers };
  }
  async function login(id, start = `invite_${INVITE}`) {
    const result = await req('session', { json: { initData: telegram(id, now, start) } });
    assert.equal(result.status, 200);
    return result.headers.get('set-cookie').split(';', 1)[0];
  }
  return { req, login, now: () => now, tick: (ms) => { now += ms; }, app, base };
}
async function reserve(req, cookie, slotId) {
  const { data } = await req('reserve', { cookie, json: { slotId } });
  assert.ok(data.id, JSON.stringify(data));
  return data;
}
const form = { url: 'https://knizhnaya.example/', question: 'Явно ли указано, когда встреча?' };

test('signed Telegram launch gives the invitation and rejects forged or stale data', async (t) => {
  const { req, now, login } = await setup(t);
  const customer = await login(902);
  assert.equal((await req('me', { cookie: customer })).data.invited, true);
  assert.equal((await req('session', { json: { initData: telegram(902, now(), '', 'wrong') } })).status, 401);
  assert.equal((await req('session', { json: { initData: telegram(902, now(), '', TOKEN, -301) } })).status, 401);
  assert.equal((await req('session', { json: { initData: telegram(902, now(), '', TOKEN, 60) } })).status, 401);
  const withoutInvite = await login(903, '');
  assert.equal((await req('me', { cookie: withoutInvite })).data.invited, false);
  assert.equal((await req('reserve', { cookie: withoutInvite, json: { slotId: 'irrelevant' } })).status, 403);
});

test('one slot survives concurrency and an expired reservation cannot book', async (t) => {
  const { req, login, tick } = await setup(t);
  const guest = await login(902);
  const second = await login(903);
  const slot = (await req('slots', { cookie: guest })).data.slots[0];
  const attempts = await Promise.all([guest, second].map((cookie) => req('reserve', { cookie, json: { slotId: slot.id } })));
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [200, 409]);
  const ownerIndex = attempts.findIndex(({ status }) => status === 200);
  const owner = [guest, second][ownerIndex];
  const other = [guest, second][1 - ownerIndex];
  const held = attempts[ownerIndex].data;
  tick(600_001);
  assert.equal((await req('bookings', { cookie: owner, json: { ...form, holdId: held.id } })).status, 409);
  assert.notEqual((await reserve(req, other, slot.id)).id, held.id);
});

test('confirmed booking is private and a single referral is created on confirmation', async (t) => {
  const { req, login, app } = await setup(t);
  const guest = await login(902);
  const str = await login(903);
  const slots = (await req('slots', { cookie: guest })).data.slots;
  const hold = await reserve(req, guest, slots[0].id);
  assert.equal(app.store.activationCount(), 0);
  const booking = (await req('bookings', { cookie: guest, json: { ...form, holdId: hold.id } })).data;
  assert.equal(booking.status, 'confirmed');
  assert.equal((await req('bookings', { cookie: guest, json: { ...form, holdId: hold.id } })).data.id, booking.id);
  const next = await reserve(req, guest, slots[1].id);
  assert.equal((await req('bookings', { cookie: guest, json: { ...form, holdId: next.id } })).status, 200);
  const author = await login(AUTHOR);
  const self = await reserve(req, author, slots[2].id);
  assert.equal((await req('bookings', { cookie: author, json: { ...form, holdId: self.id } })).status, 200);
  assert.equal(app.store.activationCount(), 1);
  assert.equal((await req(`bookings/${booking.id}`, { cookie: str })).status, 404);
  assert.equal((await req(`bookings/${booking.id}`)).status, 401);
  assert.equal((await req('author', { cookie: str })).status, 403);
  assert.equal((await req(`bookings/${booking.id}`, { cookie: guest })).data.question, form.question);
});

test('author issues private video, then accepts exactly one revision', async (t) => {
  const { req, login } = await setup(t);
  const guest = await login(902);
  const stranger = await login(903);
  const author = await login(AUTHOR);
  const { id } = (await req('slots', { cookie: guest })).data.slots[0];
  const hold = await reserve(req, guest, id);
  const screenshot = await readFile(new URL('../demo-fixtures/public-examples/bookshop/first-screen.png', import.meta.url));
  const screenshotData = 'data:image/png;base64,' + screenshot.toString('base64');
  const response = await req('bookings', { cookie: guest, json: { ...form, holdId: hold.id, screenshot: { data: screenshotData, markers: [{ x: 0.3, y: 0.5, question: 'Что здесь?' }] } } });
  assert.equal(response.status, 200, JSON.stringify(response.data));
  const booking = response.data;
  const base = `author/${booking.id}`;
  const asset = booking.screenshot.src.replace('./api/', '');
  assert.equal((await req(asset, { cookie: guest })).status, 200);
  assert.equal((await req(asset, { cookie: stranger })).status, 404);
  assert.equal((await req(`${base}/start`, { cookie: guest, json: {} })).status, 403);
  assert.equal((await req(`${base}/start`, { cookie: author, json: {} })).status, 200);
  assert.equal((await req(`${base}/draft`, { cookie: author, json: { comment: 'Черновик', edits: ['Назвать клуб'] } })).status, 200);
  assert.equal((await req(`bookings/${booking.id}`, { cookie: guest })).data.authorDraft, undefined);
  const bytes = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom0000000000000000')]);
  const uploaded = await req(`${base}/video`, { method: 'PUT', cookie: author, body: bytes, headers: { 'Content-Type': 'video/mp4' } });
  assert.equal(uploaded.status, 200);
  assert.equal((await req(uploaded.data.src.replace('./api/', ''), { cookie: guest })).status, 404);
  const issued = (await req(`${base}/issue`, { cookie: author, json: { comment: 'Личный вывод', edits: ['Назвать клуб'] } })).data;
  assert.equal(issued.status, 'issued');
  const video = issued.review.video.replace('./api/', '');
  assert.equal((await req(video, { cookie: stranger, headers: { Range: 'bytes=0-8' } })).status, 404);
  const range = await req(video, { cookie: guest, headers: { Range: 'bytes=0-7' } });
  assert.equal(range.status, 206);
  assert.deepEqual(range.data, bytes.subarray(0, 8));
  const update = { url: 'https://knizhnaya.example/new', note: 'Изменил заголовок', key: 'client-retry-key' };
  const path = `bookings/${booking.id}/update`;
  assert.equal((await req(path, { cookie: guest, json: update })).data.status, 'recheck');
  assert.equal((await req(path, { cookie: guest, json: update })).status, 200);
  assert.equal((await req(path, { cookie: guest, json: { ...update, key: 'different-key' } })).status, 409);
  const final = await req(`${base}/answer`, { cookie: author, json: { comment: 'Заголовок стал яснее.' } });
  assert.equal(final.data.update.answer, 'Заголовок стал яснее.');
  assert.equal(final.data.review.comment, 'Личный вывод');
});

test('signed sessions work without third-party cookies and still enforce record access', async (t) => {
  const { req, now } = await setup(t);
  const start = `invite_${INVITE}`;
  const subscriber = await req('session', { json: { initData: telegram(902, now(), start) } });
  const spectator = await req('session', { json: { initData: telegram(903, now(), start) } });
  assert.equal(typeof subscriber.data.token, 'string');
  const bearer = { Authorization: `Bearer ${subscriber.data.token}` };
  const slot = (await req('slots', { headers: bearer })).data.slots[0];
  const hold = (await req('reserve', { headers: bearer, json: { slotId: slot.id } })).data;
  const booking = (await req('bookings', { headers: bearer, json: { ...form, holdId: hold.id } })).data;
  assert.equal((await req(`bookings/${booking.id}`, { headers: bearer })).status, 200);
  assert.equal((await req(`bookings/${booking.id}`, { headers: { Authorization: `Bearer ${spectator.data.token}` } })).status, 404);
  assert.equal((await req('me', { headers: { Authorization: `Bearer ${subscriber.data.token}fake` } })).status, 401);
});
