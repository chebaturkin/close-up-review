import { Problem } from './domain.js';

export function signedApi() {
  let token;
  const authHeader = () => token ? { Authorization: `Bearer ${token}` } : {};
  async function request(path, data) {
    const response = await fetch(`./api/${path}`, {
      method: data === undefined ? 'GET' : 'POST',
      headers: { ...authHeader(), ...(data === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: data === undefined ? undefined : JSON.stringify(data),
      credentials: 'same-origin',
    });
    let body;
    try { body = await response.json(); } catch { body = {}; }
    if (!response.ok) throw new Problem(response.status, body.error || 'Сервер пока недоступен.');
    return body;
  }
  async function telegramInit() {
    if (!window.Telegram?.WebApp) {
      await new Promise((resolve) => {
        const script = document.createElement('script');
        script.src = 'https://telegram.org/js/telegram-web-app.js';
        script.onload = script.onerror = resolve;
        document.head.append(script);
      });
    }
    const app = window.Telegram?.WebApp;
    if (app?.initData) { app.ready?.(); return app.initData; }
    return '';
  }
  return {
    isDemo: false,
    async session() {
      const signed = await telegramInit();
      if (signed) {
        try {
          const { token: credential, ...session } = await request('session', { initData: signed });
          token = credential;
          return session;
        }
        catch (error) { if (error.status !== 401) throw error; }
      }
      return request('me');
    },
    slots: () => request('slots'),
    reserve: (slotId) => request('reserve', { slotId }),
    confirm: (input) => request('bookings', input),
    mine: () => request('bookings'),
    queue: () => request('author'),
    act: (id, action, input = {}) => request(`author/${id}/${action}`, input),
    async uploadVideo(id, file) {
      if (file.type !== 'video/mp4' || file.size > 120 * 1024 ** 2) throw new Problem(400, 'Выберите видео MP4 до 120 МиБ.');
      const response = await fetch(`./api/author/${id}/video`, {
        method: 'PUT', headers: { ...authHeader(), 'Content-Type': 'video/mp4' }, body: file, credentials: 'same-origin',
      });
      const result = await response.json();
      if (!response.ok) throw new Problem(response.status, result.error);
      return result;
    },
    async media(path) {
      if (!/^\.\/api\/assets\/[a-f0-9-]{36}$/.test(path)) throw new Problem(404, 'Разбор недоступен.');
      const response = await fetch(path, { headers: authHeader(), credentials: 'same-origin' });
      if (!response.ok) throw new Problem(response.status, 'Не удалось открыть личный файл.');
      return URL.createObjectURL(await response.blob());
    },
    slot: (input) => request('author/slots', input),
    update: (id, input) => request(`bookings/${id}/update`, input),
  };
}
