import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { chromium, webkit } from 'playwright';

const url = process.env.BROWSER_URL ?? 'http://127.0.0.1:4187/';
const evidence = process.env.BROWSER_EVIDENCE;
const runs = [[chromium, 1280, 900], [chromium, 390, 844], [webkit, 360, 800]];

for (const [engine, width, height] of runs) {
  test(`${engine.name()} ${width}: markers, both videos, booking and one review cycle`, { timeout: 45_000 }, async () => {
    const browser = await engine.launch({ headless: true });
    try {
      const session = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
      const page = await session.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('response', (res) => { if (res.status() >= 400) errors.push(`${res.status()} ${res.url()}`); });
      await page.goto(url, { waitUntil: 'networkidle' });
      const main = page.locator('main');
      await main.getByRole('heading', { name: /Первые секунды/ }).waitFor();
      assert.equal(await main.locator('.intro .button').count(), 1);
      const pins = await main.getByRole('button', { name: /^Метка/ }).all();
      assert.equal(pins.length, 3);
      for (let i = 0; i < pins.length; i++) {
        const a = await pins[i].boundingBox();
        assert.ok(a.width >= 44 && a.height >= 44, `Small marker ${i+1}`);
        for (const other of pins.slice(i+1)) {
          const b = await other.boundingBox();
          const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
          const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
          assert.ok(overlapX <= 0 || overlapY <= 0, 'Marker touch areas overlap');
        }
        await pins[i].focus();
        await page.keyboard.press('Enter');
        assert.equal(await pins[i].getAttribute('aria-pressed'), 'true');
        assert.equal(await pins[i].evaluate((pin) => getComputedStyle(pin).outlineWidth), '3px');
      }
      assert.equal(await main.locator('.annotation strong').textContent(), 'Подробнее');
      const extent = await page.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
      assert.ok(extent[0] <= extent[1], 'Horizontal scroll on the example');

      if (evidence) {
        await mkdir(evidence, { recursive: true });
        await page.screenshot({ path: `${evidence}/${engine.name()}-${width}.png`, fullPage: false, animations: 'disabled' });
      }

      async function playable(locator) {
        const result = await locator.evaluate(async (video) => {
          const status = await new Promise((resolve) => {
            const timeout = setTimeout(() => resolve('timeout'), 8000);
            video.addEventListener('loadeddata', () => { clearTimeout(timeout); resolve('ready'); }, { once: true });
            video.addEventListener('error', () => { clearTimeout(timeout); resolve('error'); }, { once: true });
            video.preload = 'auto'; video.load();
          });
          return { status, duration: video.duration, width: video.videoWidth };
        });
        assert.equal(result.status, 'ready');
        assert.ok(result.duration >= 20 && result.width > 0);
      }

      const videoToggle = page.getByText('Смотреть видеоразбор', { exact: true });
      const publicVideo = main.locator('.public-clip video');
      await videoToggle.click();
      await playable(publicVideo);
      await publicVideo.evaluate(async (video) => { video.muted = true; await video.play(); });
      await videoToggle.click();
      await page.waitForFunction(() => document.querySelector('.public-clip video').paused);
      await main.getByRole('link', { name: 'Забронировать разбор' }).click();
      await main.locator('[data-slot]').first().click();
      await main.getByText('Слот в резерве').waitFor();
      await main.getByRole('button', { name: 'Подставить вымышленный пример' }).click();
      await main.getByRole('button', { name: 'Подтвердить заявку' }).click();
      await main.getByRole('heading', { name: 'Заявка подтверждена' }).waitFor();
      await main.getByText('Видео и правки появятся в этой заявке.').waitFor();
      await page.reload({ waitUntil: 'networkidle' });
      await main.getByRole('heading', { name: 'Заявка подтверждена' }).waitFor();
      await page.getByRole('link', { name: 'Автор демо' }).click();
      await main.getByRole('button', { name: 'Взять в работу' }).click();
      await main.getByRole('button', { name: 'Подставить пример разбора' }).click();
      await main.getByRole('button', { name: 'Выдать разбор' }).click();
      await main.getByRole('heading', { name: 'Разбор выдан' }).waitFor();
      await page.getByRole('link', { name: 'Мои заявки' }).click();
      await main.getByText('Смотреть видео', { exact: true }).click();
      await playable(main.locator('.result video'));
      await main.getByText('Отправить обновлённый экран', { exact: true }).click();
      await main.getByLabel('Ссылка на обновление').fill('https://knizhnaya.example/new');
      await main.getByLabel('Что изменилось').fill('Назвал книжный клуб и дату встречи.');
      await main.getByRole('button', { name: 'Отправить на повторный просмотр' }).click();
      await main.getByRole('heading', { name: 'Обновление на повторном просмотре' }).waitFor();
      await page.getByRole('link', { name: 'Автор демо' }).click();
      await main.getByRole('button', { name: 'Подставить пример ответа' }).click();
      await main.getByRole('button', { name: 'Выдать ответ' }).click();
      await main.getByRole('heading', { name: 'Повторный просмотр готов' }).waitFor();
      await page.getByRole('link', { name: 'Мои заявки' }).click();
      const review = main.getByRole('link', { name: 'Личная страница разбора' });
      const privateHash = await review.getAttribute('href');
      await main.getByText('Теперь видно, что у книжной есть клуб', { exact: false }).waitFor();
      const outsider = await browser.newContext({ viewport: { width, height } });
      const other = await outsider.newPage();
      await other.goto(`${url}${privateHash}`);
      await other.getByText('Разбор недоступен.').waitFor();
      await outsider.close();
      assert.deepEqual(errors, []);
      await session.close();
    } finally { await browser.close(); }
  });
}

async function openWebView(engine, width, loadSdk = false) {
  const browser = await engine.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width, height: 750 }, hasTouch: true });
  function installShell() {
    const calls = new Set();
    const flags = { reads: 0, ready: 0, backVisible: false };
    const insets = {
      'safe-area': { top: 21, right: 20, bottom: 17, left: 23 },
      'content-safe-area': { top: 31, right: 5, bottom: 13, left: 5 },
    };
    window.shellProbe = {
      flags, back: () => { for (const listener of calls) listener(); },
      inset(name, side, value) { document.documentElement.style.setProperty(`--tg-${name}-inset-${side}`, `${value}px`); },
    };
    const setInsets = () => {
      for (const [name, sides] of Object.entries(insets)) {
        for (const [side, value] of Object.entries(sides)) window.shellProbe.inset(name, side, value);
      }
    };
    if (document.documentElement) setInsets();
    else document.addEventListener('DOMContentLoaded', setInsets, { once: true });
    const webApp = {
      ready() { flags.ready++; },
      BackButton: {
        onClick(listener) { calls.add(listener); },
        offClick(listener) { calls.delete(listener); },
        show() { flags.backVisible = true; },
        hide() { flags.backVisible = false; },
      },
    };
    Object.defineProperty(webApp, 'initData', {
      get() { flags.reads++; return 'mock-telegram-launch-data'; },
    });
    window.Telegram = { WebApp: webApp };
  }
  if (loadSdk) {
    await context.route('https://telegram.org/js/telegram-web-app.js', (route) =>
      route.fulfill({ contentType: 'text/javascript', body: `(${installShell.toString()})()` }));
  } else {
    await context.addInitScript(installShell);
  }
  const page = await context.newPage();
  const apiRequests = [];
  await page.route('**/api/**', (request) => {
    apiRequests.push(request.request().url());
    return request.fulfill({ status: 418, json: { error: 'Unexpected private API request' } });
  });
  return { browser, page, apiRequests };
}
for (const engine of [chromium, webkit]) {
  test(`${engine.name()}: a Pages URL cannot select a signed session in a Telegram shell`, async () => {
    const { browser, page, apiRequests } = await openWebView(engine, 390, true);
    try {
      const entry = new URL(url);
      entry.searchParams.set('mode', 'server');
      entry.hash = 'tgWebAppVersion=9.0&tgWebAppPlatform=ios';
      await page.goto(entry.href, { waitUntil: 'networkidle' });
      assert.deepEqual(apiRequests, []);
      assert.equal(await page.evaluate(() => window.shellProbe.flags.reads), 0);
      assert.equal(await page.evaluate(() => window.shellProbe.flags.ready), 1);
      assert.match(await page.locator('h1').textContent(), /Первые\s*секунды/);
      assert.match(await page.locator('#mode-note').textContent(), /Веб-демо/);
    } finally { await browser.close(); }
  });

  test(`${engine.name()}: narrow insets, native Back and application draft after refresh`, { timeout: 20_000 }, async () => {
    const { browser, page, apiRequests } = await openWebView(engine, 320);
    try {
      await page.goto(url, { waitUntil: 'networkidle' });
      assert.equal(await page.evaluate(() => window.shellProbe.flags.backVisible), false);
      const header = await page.locator('.site-head').boundingBox();
      const footer = await page.locator('.site-foot').boundingBox();
      const viewport = await page.evaluate(() => ({
        width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight,
        bottomPadding: parseFloat(getComputedStyle(document.body).paddingBottom),
      }));
      assert.ok(header.y >= 52 && header.x >= 28 && header.x + header.width <= 295, 'Header overlaps the Telegram safe areas');
      assert.equal(viewport.bottomPadding, 30);
      assert.ok(viewport.width <= 320 && viewport.height - footer.y - footer.height >= 29, 'Bottom inset or viewport width is lost');
      await page.evaluate(() => window.shellProbe.inset('content-safe-area', 'top', 40));
      assert.ok((await page.locator('.site-head').boundingBox()).y >= 61, 'Updated safe area is ignored');
      const pins = await page.getByRole('button', { name: /^Метка/ }).all();
      assert.equal(pins.length, 3);
      const clipPosition = () => page.locator('.public-clip summary')
        .evaluate((element) => element.getBoundingClientRect().top + scrollY);
      const initialClipPosition = await clipPosition();
      let bottom = 0;
      for (const pin of pins) {
        const rect = await pin.boundingBox();
        assert.ok(rect.width >= 44 && rect.height >= 44 && rect.y >= bottom, 'Nearby markers have overlapping hit areas');
        bottom = rect.y + rect.height;
        await pin.tap();
        assert.equal(await pin.getAttribute('aria-pressed'), 'true');
        assert.ok(Math.abs(await clipPosition() - initialClipPosition) < 1, 'Changing the annotation moved the video control');
      }
      assert.equal(await pins[0].evaluate((pin) => getComputedStyle(pin).webkitTapHighlightColor), 'rgba(0, 0, 0, 0)');
      assert.equal(await page.locator('.annotation strong').textContent(), 'Подробнее');
      const sample = page.getByRole('link', { name: 'Посмотреть пример' });
      assert.equal(await sample.count(), 1);
      assert.equal(await sample.getAttribute('href'), '#sample');
      await sample.tap();
      await page.waitForURL(/#sample$/);
      await page.waitForFunction(() => document.activeElement?.id === 'sample-title');
      await page.evaluate(() => window.shellProbe.back());
      await page.waitForURL(/#example$/);
      await page.getByRole('link', { name: 'Забронировать разбор' }).tap();
      await page.getByRole('heading', { name: 'Выберите дату выдачи' }).waitFor();
      await page.getByText('С момента выбора у вас 10 минут на подтверждение.', { exact: false }).waitFor();
      await page.getByRole('heading', { name: 'Ссылка и вопрос' }).waitFor();
      await page.locator('[data-slot]').first().tap();
      await page.getByText('Слот в резерве').waitFor();
      await page.waitForFunction(() => document.activeElement?.matches('.date[aria-pressed="true"]'));
      await page.getByLabel('Ссылка на страницу').fill('https://knizhnaya.example/draft');
      await page.getByLabel('Главный вопрос').fill('Черновик заявки для WebView');
      await page.reload({ waitUntil: 'networkidle' });
      await page.getByText('Слот в резерве').waitFor();
      assert.equal(await page.getByLabel('Ссылка на страницу').inputValue(), 'https://knizhnaya.example/draft');
      assert.equal(await page.getByLabel('Главный вопрос').inputValue(), 'Черновик заявки для WebView');
      assert.equal(await page.evaluate(() => window.shellProbe.flags.backVisible), true);
      assert.equal(await page.evaluate(() => window.shellProbe.flags.ready), 1);
      await page.evaluate(() => window.shellProbe.back());
      await page.getByRole('link', { name: 'Забронировать разбор' }).waitFor();
      assert.equal(await page.evaluate(() => window.shellProbe.flags.backVisible), false);
      await page.getByRole('link', { name: 'Забронировать разбор' }).tap();
      assert.equal(await page.getByLabel('Главный вопрос').inputValue(), 'Черновик заявки для WebView');
      assert.deepEqual(apiRequests, []);
    } finally { await browser.close(); }
  });
}
