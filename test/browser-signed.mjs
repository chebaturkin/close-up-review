import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { webkit } from 'playwright';
import { createApp } from '../server/http.mjs';

test('WebKit uses signed headers without cookies to play a privately issued video', { timeout: 45_000 }, async (t) => {
  const parent = join(process.cwd(), '.runtime');
  await mkdir(parent, { recursive: true });
  const dir = await mkdtemp(join(parent, 'signed-browser-'));
  const config = {
    data: dir, botToken: randomBytes(32).toString('hex'), sessionSecret: randomBytes(32).toString('hex'),
    author: '901', invite: 'local-example-invite', now: Date.now, secure: false, seed: true,
  };
  const app = await createApp(config);
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => { await app.close(); await rm(dir, { recursive: true, force: true }); });
  const root = `http://127.0.0.1:${app.server.address().port}`;
  const browser = await webkit.launch({ headless: true });
  t.after(() => browser.close());

  async function signedPage(id, start = `invite_${config.invite}`, hashFragment = '') {
    const fields = {
      auth_date: String(Math.floor(Date.now() / 1000)), start_param: start,
      user: JSON.stringify({ id: Number(id), first_name: 'Тест' }),
    };
    const message = Object.entries(fields).sort().map(([key, value]) => `${key}=${value}`).join('\n');
    const key = createHmac('sha256', 'WebAppData').update(config.botToken).digest();
    const hash = createHmac('sha256', key).update(message).digest('hex');
    const initData = new URLSearchParams({ ...fields, hash }).toString();
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addInitScript((data) => { window.Telegram = { WebApp: { initData: data, ready() {} } }; }, initData);
    const page = await context.newPage();
    await page.goto(`${root}/?mode=server${hashFragment}`, { waitUntil: 'networkidle' });
    await context.clearCookies();
    return { page, context };
  }

  const guest = await signedPage('902');
  await guest.page.getByRole('link', { name: 'Забронировать разбор' }).click();
  await guest.page.locator('[data-slot]').first().click();
  await guest.page.getByText('Слот в резерве').waitFor();
  await guest.page.getByLabel('Ссылка на страницу').fill('https://knizhnaya.example/');
  await guest.page.getByLabel('Главный вопрос').fill('Что уточнить в заголовке?');
  await guest.page.reload({ waitUntil: 'networkidle' });
  await guest.context.clearCookies();
  await guest.page.getByText('Слот в резерве').waitFor();
  assert.equal(await guest.page.getByLabel('Ссылка на страницу').inputValue(), 'https://knizhnaya.example/');
  assert.equal(await guest.page.getByLabel('Главный вопрос').inputValue(), 'Что уточнить в заголовке?');
  await guest.page.getByText('Приложить скриншот и вопросы к нему').click();
  await guest.page.locator('input[type=file]').setInputFiles(process.env.CLOSEUP_TEST_SCREENSHOT ??
    'demo-fixtures/public-examples/bookshop/first-screen.png');
  await guest.page.getByAltText('Ваш скриншот для разметки').click();
  await guest.page.getByLabel('Вопрос у метки 1').fill('Этот текст помогает?');
  await guest.page.getByRole('button', { name: 'Подтвердить заявку' }).click();
  await guest.page.getByRole('heading', { name: 'Заявка подтверждена' }).waitFor();
  assert.equal((await guest.context.cookies()).length, 0);

  const author = await signedPage('901');
  await author.page.getByRole('link', { name: 'Заявки автора' }).click();
  await author.page.getByRole('button', { name: 'Взять в работу' }).click();
  await author.page.getByLabel('Комментарий', { exact: true }).fill('Скажите, что здесь есть книжный клуб.');
  await author.page.getByLabel('Правка 1', { exact: true }).fill('Назвать клуб и периодичность встреч.');
  await author.page.locator('input[type=file]').setInputFiles('demo-fixtures/public-examples/bookshop/bookshop-clip.mp4');
  await author.page.getByRole('button', { name: 'Выдать разбор' }).click();
  await author.page.getByRole('heading', { name: 'Разбор выдан' }).waitFor();
  await guest.page.reload({ waitUntil: 'networkidle' });
  await guest.page.getByRole('heading', { name: 'Разбор выдан' }).waitFor();
  await guest.context.clearCookies();
  const privateFetch = guest.page.waitForRequest((request) => request.url().includes('/api/assets/'));
  await guest.page.getByText('Смотреть видео', { exact: true }).click();
  const mediaRequest = await privateFetch;
  assert.ok((await mediaRequest.headerValue('authorization')).startsWith('Bearer '));
  assert.equal(await mediaRequest.headerValue('cookie'), null);
  await guest.page.locator('video[src^="blob:"]').waitFor();
  await guest.page.locator('video').evaluate((video) => { video.preload = 'auto'; video.load(); });
  await guest.page.waitForFunction(() => document.querySelector('video')?.readyState >= 2);
  assert.ok(await guest.page.locator('video').evaluate((video) => video.duration >= 20));
  const privateHash = await guest.page.getByRole('link', { name: 'Личная страница разбора' }).getAttribute('href');
  const start = `review_${privateHash.split('/')[1]}`;
  const launch = '#tgWebAppVersion=9.0&tgWebAppPlatform=ios';
  const direct = await signedPage('902', start, launch);
  assert.equal(new URL(direct.page.url()).hash, privateHash);
  await direct.page.getByRole('heading', { name: 'Разбор выдан' }).waitFor();
  const outsider = await signedPage('903', start, launch);
  assert.equal(new URL(outsider.page.url()).hash, privateHash);
  await outsider.page.getByText('Разбор недоступен.').waitFor();
  assert.equal(app.store.activationCount(), 1);
});
