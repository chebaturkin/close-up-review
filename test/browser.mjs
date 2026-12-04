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

      await page.getByText('Смотреть учебный разбор', { exact: false }).click();
      await playable(main.locator('.public-clip video'));
      await main.getByRole('link', { name: 'Забронировать разбор' }).click();
      await main.locator('[data-slot]').first().click();
      await main.getByText('Слот в резерве').waitFor();
      await main.getByRole('button', { name: 'Подставить вымышленный пример' }).click();
      await main.getByRole('button', { name: 'Подтвердить заявку' }).click();
      await main.getByRole('heading', { name: 'Заявка подтверждена' }).waitFor();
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
