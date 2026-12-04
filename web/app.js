import { demoApi } from './demo.js';
import { signedApi, telegramApp } from './api.js';
import { GUIDE, HOLD_TIME, UPDATE_WINDOW } from './domain.js';

const markers = [
  { x: 94 / 1440, y: 263 / 900, title: 'Книги, которые остаются', copy: 'Заголовок запоминается. Чтобы читатель сразу понял, куда может прийти, стоит назвать клуб и частоту встреч.' },
  { x: 96 / 1440, y: 575 / 900, title: '19 декабря, 19:00', copy: 'Дата видна. Название встречи подскажет, что именно состоится и чего ждать от вечера.' },
  { x: 96 / 1440, y: 659 / 900, title: 'Подробнее', copy: '«Посмотреть ближайшую встречу» лучше описывает, куда приведёт кнопка.' },
];
const statuses = {
  confirmed: 'Заявка подтверждена', working: 'В работе', issued: 'Разбор выдан',
  recheck: 'Обновление на повторном просмотре', finished: 'Повторный просмотр готов', cancelled: 'Заявка отменена',
};
const nextStep = {
  confirmed: 'Видео и правки появятся в этой заявке.',
  working: 'Мира смотрит ваш первый экран и готовит рекомендации.',
};
const sample = {
  url: 'https://knizhnaya.example/',
  question: 'Понятно ли по первому экрану, что здесь можно присоединиться к книжному клубу?',
  comment: 'С первого экрана легко понять, что это книжная. Возможность присоединиться к клубу стоит назвать до первого действия.',
  edits: ['Назвать книжный клуб и частоту встреч в заголовке.', 'Поставить название ближайшего обсуждения рядом с датой.', 'Заменить «Подробнее» на «Посмотреть ближайшую встречу».'],
  answer: 'Теперь видно, что у книжной есть клуб и в какую дату можно прийти. Оставьте действие рядом с датой.',
};
const main = document.querySelector('main');
const authorLink = document.querySelector('#author-link');
const query = new URLSearchParams(location.search);
const signedPage = document.documentElement.dataset.runtime === 'signed';
const telegramFields = ['tgWebAppVersion', 'tgWebAppPlatform', 'tgWebAppData'];
const launchFragment = isTelegramLaunch(new URLSearchParams(location.hash.slice(1)));
const shell = signedPage || inTelegram() ? telegramApp() : Promise.resolve();
const api = signedPage ? signedApi(shell) : demoApi(localStorage, query.get('ref') ?? GUIDE);
let actor;
let activeMarker = 0;
let stateVersion = 0;
let timer;
let draft = { url: '', question: '', screenshot: null };
let confirmedId;
const mediaUrls = new Set();
const escapeMap = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const safe = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => escapeMap[char]);
const dateFormatter = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });
const clockFormatter = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });
const date = (millis) => `${dateFormatter.format(millis)} МСК`;
const route = () => location.hash.slice(1).split('/')[0] || 'example';
const go = (where) => { if (location.hash === `#${where}`) void render(); else location.hash = where; };
const routeParent = new Map([
  ['sample', 'example'], ['booking', 'example'], ['requests', 'example'], ['author', 'example'], ['review', 'requests'],
]);
let backButton;
function isTelegramLaunch(params) { return telegramFields.some((field) => params.has(field)); }
function inTelegram() {
  const launched = launchFragment || isTelegramLaunch(query);
  try {
    if (launched) sessionStorage.setItem('close-up:telegram-shell', '1');
    return Boolean(window.Telegram?.WebApp || launched || sessionStorage.getItem('close-up:telegram-shell'));
  } catch { return Boolean(window.Telegram?.WebApp || launched); }
}
function syncBack() {
  if (routeParent.has(route())) backButton?.show?.();
  else backButton?.hide?.();
}
void shell.then((app) => {
  app?.ready?.();
  const button = app?.BackButton;
  if (!button?.onClick) return;
  backButton = button;
  backButton.onClick(() => {
    const parent = routeParent.get(route());
    if (parent) location.replace(`#${parent}`);
  });
  syncBack();
});
const saveDraft = () => {
  try {
    sessionStorage.setItem(`draft:${actor.user}`, JSON.stringify({ url: draft.url, question: draft.question }));
  } catch { /* The current form stays usable when storage is disabled. */ }
};
function err(error, target = main.querySelector('.message')) {
  if (target) { target.textContent = error.message || 'Не удалось сохранить. Попробуйте ещё раз.'; target.focus(); }
}
function busy(button, action, problem) {
  button.disabled = true;
  return Promise.resolve().then(action).catch((error) => err(error, problem)).finally(() => { button.disabled = false; });
}
const message = () => '<p class="message" role="alert" tabindex="-1"></p>';
const page = (title, body, lead = '') => `<section class="page">${route() === 'review'
  ? '<a class="text-link" href="#requests">← Мои заявки</a>'
  : '<a class="text-link" href="#example">← На главную</a>'}<h1>${title}</h1>${lead ? `<p class="muted">${lead}</p>` : ''}${body}</section>`;

function example(jumpToSample) {
  main.innerHTML = `
  <section class="hero">
    <div class="intro">
      <p class="byline">Видеоразбор с Мирой Листовой</p>
      <h1>Первые<br><i>секунды.</i></h1>
      <p class="lede">Пришлите первый экран сайта или портфолио. Мира запишет личное видео, предложит до трёх правок и посмотрит один обновлённый вариант.</p>
      <div class="actions">${actor.invited ? '<a href="#booking" class="button">Забронировать разбор</a>' :
        '<a href="#sample" class="button">Открыть пример</a><p class="muted invite-note">Запись доступна по приглашению.</p>'}</div>
    </div>
    <figure class="figure" id="sample" aria-labelledby="sample-title">
      <figcaption class="sample-caption"><h2 id="sample-title" tabindex="-1">Книжная на углу</h2>
        <p>Нажмите метку, чтобы прочитать правку.</p></figcaption>
      <div class="figure-image"><img src="./assets/bookshop.png" width="1440" height="900" alt="Первый экран вымышленной книжной. Заголовок слева, дата встречи и кнопка рядом с иллюстрацией книг.">
      ${markers.map((marker, index) => `<div class="marker-position" style="--x:${100 * marker.x}%;--y:${100 * marker.y}%">
        <span class="pin-leader" aria-hidden="true"></span><span class="pin-elbow" aria-hidden="true"></span><span class="pin-target" aria-hidden="true"></span>
        <button type="button" class="pin" aria-label="Метка ${index + 1}, ${marker.title}" aria-pressed="${index === activeMarker}" data-marker="${index}">${index + 1}</button></div>`).join('')}</div>
      <div class="annotation" aria-live="polite" aria-atomic="true">
        <div class="annotation-note"><strong class="annotation-title"></strong><p class="annotation-copy"></p></div>
        ${markers.map(({ title, copy }) => `<div class="annotation-note annotation-reserve" aria-hidden="true">
          <span class="annotation-title">${safe(title)}</span><span class="annotation-copy">${safe(copy)}</span>
        </div>`).join('')}
      </div>
      <details class="public-clip"><summary class="video-toggle"><span class="play-icon" aria-hidden="true"></span><span>Смотреть видеоразбор</span><span class="clip-length">23 сек</span></summary>
        <video controls playsinline preload="none" aria-label="Учебный видеоразбор с титрами" src="./assets/bookshop-clip.mp4"></video>
      </details>
    </figure>
  </section>
  <section class="offer-strip"><h2>Одна страница, один вопрос</h2><p>Выберите дату выдачи и пришлите ссылку. После видеоразбора у вас будет семь дней, чтобы отправить обновлённый экран на повторный просмотр.</p></section>`;
  function select(index) {
    activeMarker = index;
    for (const button of main.querySelectorAll('.pin')) button.setAttribute('aria-pressed', Number(button.dataset.marker) === index);
    main.querySelector('.annotation strong').textContent = markers[index].title;
    main.querySelector('.annotation p').textContent = markers[index].copy;
  }
  for (const button of main.querySelectorAll('.pin')) button.onclick = () => select(Number(button.dataset.marker));
  select(activeMarker);
  if (jumpToSample) {
    main.querySelector('#sample-title').focus({ preventScroll: true });
    main.querySelector('#sample').scrollIntoView({ block: 'start' });
  }
}

function screenshotEditor(form, state) {
  const panel = form.querySelector('[data-screenshot]');
  if (!panel) return;
  const file = panel.querySelector('input[type=file]');
  const preview = panel.querySelector('[data-editor]');
  const markersList = panel.querySelector('[data-questions]');
  const redraw = () => {
    const shot = state.screenshot;
    preview.innerHTML = shot ? `<img alt="Ваш скриншот для разметки" src="${safe(shot.data)}">${shot.markers.map((mark, i) =>
      `<span class="pin" aria-hidden="true" style="left:${mark.x * 100}%;top:${mark.y * 100}%">${i + 1}</span>`).join('')}` : '';
    markersList.innerHTML = shot ? shot.markers.map((mark, i) => `<label>Вопрос у метки ${i + 1}<input maxlength="200" value="${safe(mark.question)}" data-index="${i}"></label>`).join('') : '';
    for (const input of markersList.querySelectorAll('input')) input.oninput = () => { shot.markers[Number(input.dataset.index)].question = input.value; };
    panel.querySelector('[data-remove]').hidden = !shot;
  };
  file.onchange = () => {
    const selected = file.files[0];
    if (!selected) return;
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(selected.type) || selected.size > 8 * 1024 ** 2) {
      err(new Error('Выберите PNG, JPEG или WebP до 8 МиБ.')); file.value = ''; return;
    }
    const reader = new FileReader();
    reader.onload = () => { state.screenshot = { data: reader.result, markers: [] }; redraw(); };
    reader.onerror = () => err(new Error('Скриншот не удалось прочитать.'));
    reader.readAsDataURL(selected);
  };
  preview.onclick = (event) => {
    if (!state.screenshot || state.screenshot.markers.length >= 3) return;
    const rect = preview.querySelector('img')?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return;
    const x = (event.clientX - rect.left) / rect.width;
    const y = (event.clientY - rect.top) / rect.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return;
    state.screenshot.markers.push({ x, y, question: '' });
    redraw();
    [...markersList.querySelectorAll('input')].at(-1)?.focus();
  };
  panel.querySelector('[data-remove]').onclick = () => { state.screenshot = null; file.value = ''; redraw(); };
  redraw();
}
function shotField() {
  return `<details data-screenshot><summary>Приложить скриншот и вопросы к нему</summary>
    <label>Скриншот <span class="muted">PNG, JPEG или WebP до 8 МиБ</span><input type="file" accept="image/png,image/jpeg,image/webp"></label>
    <p class="caption">Нажмите на нужное место, чтобы добавить метку. Всего можно добавить три.</p>
    <div class="marker-editor" data-editor></div><div class="marker-list" data-questions></div>
    <button class="button quiet" type="button" data-remove hidden>Убрать скриншот</button></details>`;
}

async function booking(active) {
  if (!actor.invited) {
    main.innerHTML = page('Нужно приглашение', '<p>Открытый пример доступен по обычной ссылке. Для бронирования откройте приглашение Миры.</p>'); return;
  }
  const { slots, hold } = await api.slots();
  if (!active()) return;
  main.innerHTML = page('Заявка на разбор', `
  <div class="booking-workspace">
  <section class="booking-dates" aria-labelledby="booking-dates-title"><h2 id="booking-dates-title">Выберите дату выдачи</h2><p class="muted">К этой дате будет готово видео. С момента выбора у вас ${HOLD_TIME / 60_000} минут на подтверждение.</p>
  ${slots.length ? `<ul class="dates">${slots.map((slot) => `<li><button type="button" class="date" aria-pressed="${hold?.slotId === slot.id}" data-slot="${safe(slot.id)}">${date(slot.due)}</button></li>`).join('')}</ul>` : '<p>Свободных дат пока нет.</p>'}
  ${hold ? `<div class="hold"><p><strong>Слот в резерве</strong> до ${clockFormatter.format(hold.expires)} МСК<span id="hold-clock" class="reserve-clock" aria-hidden="true"></span></p></div>` : ''}
  </section>
  <form id="booking-form" aria-labelledby="booking-form-title">
  <h2 id="booking-form-title">Ссылка и вопрос</h2>
  <label>Ссылка на страницу<input name="url" type="url" maxlength="2048" placeholder="https://knizhnaya.example/" value="${safe(draft.url)}" required></label>
  <label>Главный вопрос<textarea name="question" maxlength="500" placeholder="Что вы хотите уточнить про первый экран?" required>${safe(draft.question)}</textarea></label>
  ${api.isDemo ? '<div><button type="button" class="button quiet" id="fill-sample">Подставить вымышленный пример</button></div>' : shotField()}
  ${message()}
  ${!hold && slots.length ? '<small>Выберите дату выдачи, чтобы подтвердить заявку.</small>' : ''}
  <div class="actions"><button type="submit" class="button" ${hold ? '' : 'disabled'}>Подтвердить заявку</button></div>
  ${api.isDemo ? '<small>Заявка в демо сохранится в этом браузере.</small>' : ''}
  </form></div>`);
  const form = main.querySelector('#booking-form');
  const problem = form.querySelector('.message');
  const save = () => { draft.url = form.elements.url.value; draft.question = form.elements.question.value; saveDraft(); };
  form.oninput = save;
  if (api.isDemo) {
    main.querySelector('#fill-sample').onclick = () => {
      form.elements.url.value = sample.url; form.elements.question.value = sample.question; save();
    };
  } else screenshotEditor(form, draft);
  for (const button of main.querySelectorAll('[data-slot]')) {
    button.onclick = () => busy(button, async () => {
      save();
      await api.reserve(button.dataset.slot);
      await render(false);
      main.querySelector('.date[aria-pressed="true"]')?.focus({ preventScroll: true });
    }, problem);
  }
  if (hold) {
    const count = main.querySelector('#hold-clock');
    const tick = () => {
      const remaining = Math.max(0, Math.ceil((hold.expires - Date.now()) / 1000));
      count.textContent = ` · осталось ${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`;
      if (!remaining) { clearInterval(timer); save(); void render(false); }
    };
    timer = setInterval(tick, 1000);
    tick();
  }
  form.onsubmit = (event) => {
    event.preventDefault();
    const button = form.querySelector('[type=submit]');
    if (!hold || button.disabled) return;
    busy(button, async () => {
      save();
      const saved = await api.confirm({ ...draft, holdId: hold.id });
      confirmedId = saved.id;
      draft = { url: '', question: '', screenshot: null }; saveDraft();
      go('requests');
    }, problem);
  };
}
const labels = (item) => `<p class="booking-meta">Видео до ${date(item.extendedDue ?? item.due)}
  ${item.extensionReason ? `<br>Первый срок ${date(item.due)}. Причина переноса ${safe(item.extensionReason)}` : ''}
  ${!item.review && item.status !== 'cancelled' && Date.now() > (item.extendedDue ?? item.due) ? ' · Срок прошёл' : ''}</p>`;
function reviewHtml(item) {
  if (!item.review) return '';
  const review = item.review;
  return `<div class="result"><h3>Комментарий Миры</h3><p>${safe(review.comment)}</p>
    <h3 class="edit-title">Правки по порядку</h3>
    <ol>${review.edits.map((edit) => `<li>${safe(edit)}</li>`).join('')}</ol>
    ${review.video || api.isDemo ? `<details class="private-clip"><summary class="video-toggle"><span class="play-icon" aria-hidden="true"></span><span>Смотреть видео</span></summary><video controls playsinline preload="none" ${review.video ? `data-private-src="${safe(review.video)}"` : 'src="./assets/bookshop-clip.mp4"'}></video></details>` : ''}
    ${item.update ? `<p><strong>Повторный просмотр</strong> · ответ до ${date(item.update.due)}</p><p>${safe(item.update.answer ?? 'Обновление получено.')}</p>` : ''}
    </div>`;
}
function wireMedia() {
  for (const clip of main.querySelectorAll('.public-clip, .private-clip')) {
    clip.addEventListener('toggle', () => {
      if (!clip.open) clip.querySelector('video').pause();
    });
  }
  if (api.isDemo) return;
  for (const media of main.querySelectorAll('[data-private-src]')) {
    const details = media.closest('details');
    const status = document.createElement('p');
    status.className = 'caption';
    status.setAttribute('role', 'status');
    media.before(status);
    let loading = false;
    const load = async () => {
      if (!details.open || media.hasAttribute('src') || loading) return;
      loading = true;
      status.textContent = 'Загружаем личный файл…';
      try {
        const url = await api.media(media.dataset.privateSrc);
        if (!media.isConnected) { URL.revokeObjectURL(url); return; }
        mediaUrls.add(url);
        media.src = url;
        status.textContent = '';
      } catch (error) {
        status.textContent = error.message;
      } finally { loading = false; }
    };
    details.addEventListener('toggle', load);
    void load();
  }
}
function attachHtml(shot) {
  if (!shot?.src) return '';
  return `<details><summary>Скриншот и вопросы</summary><img class="inline-image" data-private-src="${safe(shot.src)}" alt="Скриншот первого экрана из заявки"><ul>${shot.markers.map((mark) => `<li>${safe(mark.question)}</li>`).join('')}</ul></details>`;
}
async function requests(active, selected) {
  const { bookings } = await api.mine();
  if (!active()) return;
  const list = selected ? bookings.filter((item) => item.id === selected) : bookings;
  main.innerHTML = page('Мои заявки', !list.length ? `<p>${selected ? 'Разбор недоступен.' : 'У вас пока нет подтверждённых заявок.'}</p><a class="button" href="#example">К открытому примеру</a>` :
    list.map((item) => `<article class="booking" data-booking="${safe(item.id)}">
      <h2 tabindex="-1">${statuses[item.status]}</h2>${labels(item)}
      ${nextStep[item.status] ? `<p class="next-step">${nextStep[item.status]}</p>` : ''}
      <p>${safe(item.question)}</p>
      ${item.cancelReason ? `<p class="muted">${safe(item.cancelReason)}</p>` : ''}
      ${attachHtml(item.screenshot)}${reviewHtml(item)}
      ${item.review ? `<p><a class="text-link" href="#review/${safe(item.id)}">Личная страница разбора</a></p>` : ''}
      ${item.status === 'issued' && item.review.issued + UPDATE_WINDOW > Date.now() ? `
      <details class="recheck"><summary>Отправить обновлённый экран</summary><p class="caption">Один вариант до ${date(item.review.issued + UPDATE_WINDOW)}.</p>
      <form data-recheck><label>Ссылка на обновление<input type="url" name="url" required></label>
      <label>Что изменилось<textarea name="note" maxlength="500" required></textarea></label>
      ${api.isDemo ? '' : shotField()}${message()}<div><button class="button" type="submit">Отправить на повторный просмотр</button></div></form></details>` : ''}
    </article>`).join(''));
  for (const form of main.querySelectorAll('[data-recheck]')) {
    const upload = { screenshot: null };
    if (!api.isDemo) screenshotEditor(form, upload);
    const key = crypto.randomUUID();
    form.onsubmit = (event) => {
      event.preventDefault();
      busy(form.querySelector('button[type=submit]'), async () => {
        await api.update(form.closest('[data-booking]').dataset.booking, { ...Object.fromEntries(new FormData(form)), key, ...upload });
        await render(false);
      }, form.querySelector('.message'));
    };
  }
  if (confirmedId) {
    main.querySelector(`[data-booking="${CSS.escape(confirmedId)}"] h2`)?.focus();
    confirmedId = null;
  }
}

function authorAction(item) {
  if (item.status === 'confirmed') return '<button class="button" data-action="start" type="button">Взять в работу</button>';
  if (item.status === 'working') return `<form data-action="issue"><label>Комментарий<textarea name="comment" maxlength="3000" required>${safe(item.authorDraft?.comment)}</textarea></label>
  ${[1, 2, 3].map((n) => `<label>Правка ${n}<input name="edit" maxlength="500" ${n === 1 ? 'required' : ''} value="${safe(item.authorDraft?.edits[n - 1])}"></label>`).join('')}
  ${api.isDemo ? '<div><button class="button quiet" type="button" data-sample>Подставить пример разбора</button></div>' :
    `<label>Видео MP4 до 120 МиБ<input type="file" name="video" accept="video/mp4">${item.authorDraft?.videoReady ? '<span>Видео загружено.</span>' : ''}</label>`}
  <div class="actions"><button class="button" type="submit">Выдать разбор</button><button class="button quiet" type="submit" formnovalidate data-draft>Сохранить черновик</button></div></form>`;
  if (item.status === 'recheck') return `<form data-action="answer"><label>Ответ на повторный просмотр<textarea name="comment" maxlength="1500" required></textarea></label>
  ${api.isDemo ? '<div><button class="button quiet" type="button" data-sample>Подставить пример ответа</button></div>' : ''}
  <div><button class="button" type="submit">Выдать ответ</button></div></form>`;
  return '';
}
async function author(active) {
  if (!actor.author) { main.innerHTML = page('Раздел автора', '<p>Доступен только автору услуги.</p>'); return; }
  const queue = await api.queue();
  if (!active()) return;
  main.innerHTML = page(api.isDemo ? 'Автор демо' : 'Заявки автора',
    `<section class="panel"><h2>Очередь</h2>${queue.bookings.length ? queue.bookings.map((item) => `
    <article class="booking" data-id="${safe(item.id)}"><h3>${statuses[item.status]}</h3>${labels(item)}
      <p>${safe(item.question)}</p><p><a class="text-link" href="${safe(item.url)}" target="_blank" rel="noopener noreferrer">Открыть присланную страницу</a></p>
      ${attachHtml(item.screenshot)}
      ${item.update ? `<p>Обновление · ${safe(item.update.note)} · ответ до ${date(item.update.due)}</p><p><a class="text-link" href="${safe(item.update.url)}" target="_blank" rel="noopener noreferrer">Открыть обновлённый экран</a></p>${attachHtml(item.update.screenshot)}` : ''}
      ${message()}<div class="actions">${authorAction(item)}</div>
      ${['confirmed', 'working'].includes(item.status) ? '<details><summary>Перенести срок или отменить</summary><form data-action="extend"><label>Новая дата и время (МСК)<input type="datetime-local" name="due" required></label><label>Причина<input name="reason" maxlength="500" required></label><div><button class="button quiet" type="submit">Перенести срок</button></div></form><form data-action="cancel"><label>Причина отмены<input name="reason" maxlength="500" required></label><div><button class="button quiet" type="submit">Отменить заявку</button></div></form></details>' : ''}
    </article>`).join('') : '<p>Здесь появятся подтверждённые заявки.</p>'}</section>
    <section class="panel"><h2>Доступность</h2>${message()}
    <div class="actions">${queue.slots.map((slot) => `<button type="button" class="button quiet author-toggle" data-author-slot="${safe(slot.id)}" data-open="${slot.open}">${date(slot.due)} · ${slot.open ? 'Закрыть' : 'Открыть'}</button>`).join('')}</div>
    <form id="new-slot"><label>Новый срок (МСК)<input type="datetime-local" name="due" required></label><div><button type="submit" class="button">Добавить слот</button></div></form></section>`,
    api.isDemo ? 'Тестовая роль видит только вымышленные заявки в этом браузере.' : '');
  for (const row of main.querySelectorAll('[data-id]')) {
    for (const button of row.querySelectorAll('[data-sample]')) {
      button.onclick = () => {
        const form = button.closest('form');
        form.elements.comment.value = form.dataset.action === 'issue' ? sample.comment : sample.answer;
        [...form.querySelectorAll('[name=edit]')].forEach((input, i) => { input.value = sample.edits[i]; });
      };
    }
    const problem = row.querySelector('.message');
    for (const action of row.querySelectorAll('[data-action]')) {
      if (action.tagName === 'BUTTON') action.onclick = () => busy(action, async () => { await api.act(row.dataset.id, action.dataset.action); await render(false); }, problem);
      else action.onsubmit = (event) => {
        event.preventDefault();
        busy(event.submitter ?? action.querySelector('[type=submit]'), async () => {
          const values = new FormData(action);
          const input = {
            comment: values.get('comment'), edits: values.getAll('edit').filter((edit) => edit.trim()),
            reason: values.get('reason'), due: dateInput(values.get('due')),
          };
          const file = values.get('video');
          if (file?.size) await api.uploadVideo(row.dataset.id, file);
          await api.act(row.dataset.id, event.submitter?.hasAttribute('data-draft') ? 'draft' : action.dataset.action, input);
          await render(false);
        }, problem);
      };
    }
  }
  const slotForm = main.querySelector('#new-slot');
  const slotError = slotForm.closest('section').querySelector('.message');
  for (const button of main.querySelectorAll('[data-author-slot]')) {
    button.onclick = () => busy(button, async () => {
      await api.slot({ id: button.dataset.authorSlot, open: button.dataset.open !== 'true' }); await render(false);
    }, slotError);
  }
  slotForm.onsubmit = (event) => {
    event.preventDefault();
    busy(slotForm.querySelector('button'), async () => {
      await api.slot({ due: dateInput(slotForm.elements.due.value) }); await render(false);
    }, slotError);
  };
}
function dateInput(input) { return input ? Date.parse(`${input}+03:00`) : null; }

async function render(focus = true) {
  clearInterval(timer);
  for (const url of mediaUrls) URL.revokeObjectURL(url);
  mediaUrls.clear();
  const ownVersion = ++stateVersion;
  const active = () => ownVersion === stateVersion;
  const view = route();
  syncBack();
  main.classList.toggle('route-enter', focus);
  try {
    for (const link of document.querySelectorAll('nav a')) {
      if (link.hash.slice(1) === view) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    if (view === 'booking') await booking(active);
    else if (view === 'requests' || view === 'review') await requests(active, view === 'review' && location.hash.split('/')[1]);
    else if (view === 'author') await author(active);
    else example(view === 'sample');
    if (active()) wireMedia();
    if (focus && active() && !main.contains(document.activeElement)) {
      main.focus({ preventScroll: true });
      window.scrollTo(0, 0);
    }
  } catch (error) {
    if (active()) { main.innerHTML = page('Не удалось открыть страницу', `${message()}<a class="text-link" href="#example">К примеру</a>`); err(error); }
  }
}

try {
  actor = await api.session();
  try { draft = { ...draft, ...JSON.parse(sessionStorage.getItem(`draft:${actor.user}`)) }; } catch { /* Nothing to recover. */ }
  authorLink.hidden = !actor.author;
  authorLink.textContent = api.isDemo ? 'Автор демо' : 'Заявки автора';
  document.querySelector('#mode-note').textContent = api.isDemo ? 'Веб-демо · вымышленные данные' : 'Личный вход через Telegram';
  if (signedPage && actor.openBooking && (!location.hash || launchFragment)) {
    history.replaceState(history.state, '', `#review/${actor.openBooking}`);
  }
  window.addEventListener('hashchange', () => void render());
  await render(false);
} catch (error) {
  main.innerHTML = page('Вход через Telegram', `${message()}<p>Откройте Mini App в Telegram. Для ознакомления доступно веб-демо.</p><a class="button" href="./">Открыть веб-демо</a>`);
  err(error);
}
