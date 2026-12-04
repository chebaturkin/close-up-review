import { resolve } from 'node:path';
import { createApp } from './http.mjs';

const mode = process.env.CLOSEUP_LOCAL === '1' ? 'local' : 'secure';
const local = mode === 'local';
const config = {
  local,
  data: resolve(process.env.CLOSEUP_DATA ?? '.runtime/server'),
  botToken: process.env.CLOSEUP_BOT_TOKEN,
  sessionSecret: process.env.CLOSEUP_SESSION_SECRET,
  author: process.env.CLOSEUP_AUTHOR_ID,
  invite: process.env.CLOSEUP_INVITE_CODE,
  inviteUntil: process.env.CLOSEUP_INVITE_UNTIL ? Date.parse(process.env.CLOSEUP_INVITE_UNTIL) : null,
  now: Date.now,
  origin: process.env.CLOSEUP_ORIGIN,
  secure: !local,
  seed: local && process.env.CLOSEUP_SEED === '1',
};

if (!config.botToken || (config.sessionSecret?.length ?? 0) < 32 || !/^[1-9]\d+$/.test(config.author ?? '') ||
    !/^[A-Za-z0-9_-]{12,48}$/.test(config.invite ?? '') ||
    (process.env.CLOSEUP_INVITE_UNTIL && !Number.isFinite(config.inviteUntil)) ||
    (!local && !/^https:\/\/[^/]+$/.test(config.origin ?? ''))) {
  console.error('Укажите параметры CLOSEUP_* из .env.example. Для внешнего режима нужен HTTPS origin.');
  process.exit(1);
}

const app = await createApp(config);
const port = Number(process.env.PORT ?? 4191);
app.server.listen(port, local ? '127.0.0.1' : process.env.HOST ?? '127.0.0.1', () => {
  console.log(local ? `Подписанный режим: http://127.0.0.1:${port}/?mode=server` : `API доступен на порту ${port} за HTTPS-прокси.`);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void app.close(); });
