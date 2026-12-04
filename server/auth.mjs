import { createHmac, timingSafeEqual } from 'node:crypto';
import { Problem } from '../web/domain.js';

const hmac = (key, value) => createHmac('sha256', key).update(value).digest();
const denied = () => new Problem(401, 'Откройте приложение из Telegram.');
function same(a, b) { return a.length === b.length && timingSafeEqual(a, b); }

export function readTelegram(raw, token, now) {
  if (typeof raw !== 'string' || raw.length > 10_000) throw denied();
  const values = new URLSearchParams(raw);
  const fields = [...values];
  if (new Set(fields.map(([key]) => key)).size !== fields.length) throw denied();
  const signature = values.get('hash');
  if (!signature || !/^[0-9a-f]{64}$/i.test(signature)) throw denied();
  const check = fields.filter(([key]) => key !== 'hash')
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, value]) => `${key}=${value}`).join('\n');
  if (!same(hmac(hmac('WebAppData', token), check), Buffer.from(signature, 'hex'))) throw denied();
  const date = Number(values.get('auth_date')) * 1000;
  if (!Number.isSafeInteger(date) || date < now - 300_000 || date > now + 30_000) throw denied();
  let user;
  try { user = JSON.parse(values.get('user')); } catch { throw denied(); }
  if (!Number.isSafeInteger(user?.id) || user.id <= 0) throw denied();
  return { id: String(user.id), start: values.get('start_param') ?? '' };
}

export function sessions(config) {
  const name = config.secure ? '__Host-closeup' : 'closeup';
  const lifetime = 8 * 60 * 60 * 1000;
  function actor(session) {
    return {
      id: session.id, author: session.id === config.author,
      invited: session.invited && (!config.inviteUntil || config.inviteUntil > config.now()),
      inviteCode: session.invited && (!config.inviteUntil || config.inviteUntil > config.now()) ? config.invite : null,
    };
  }
  return {
    actor,
    login(raw) {
      const identity = readTelegram(raw, config.botToken, config.now());
      const session = {
        id: identity.id, invited: Boolean(config.invite && identity.start === `invite_${config.invite}`),
        openBooking: /^review_([a-f0-9-]{36})$/.exec(identity.start)?.[1],
        exp: config.now() + lifetime,
      };
      const body = Buffer.from(JSON.stringify(session)).toString('base64url');
      const sign = hmac(config.sessionSecret, body).toString('base64url');
      const token = `${body}.${sign}`;
      const policy = config.secure ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax';
      const cookie = `${name}=${token}; Path=/; HttpOnly; ${policy}; Max-Age=${lifetime / 1000}`;
      return { session, cookie, token };
    },
    read(header, authorization) {
      const key = header?.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
      const token = authorization === undefined ? key?.slice(name.length + 1) : /^Bearer ([A-Za-z0-9._-]+)$/.exec(authorization)?.[1];
      const [body, sign, extra] = token?.split('.') ?? [];
      if (!body || !sign || extra !== undefined || !/^[A-Za-z0-9_-]+$/.test(sign)) throw denied();
      if (!same(hmac(config.sessionSecret, body), Buffer.from(sign, 'base64url'))) throw denied();
      let session;
      try { session = JSON.parse(Buffer.from(body, 'base64url').toString()); } catch { throw denied(); }
      if (session.exp <= config.now()) throw denied();
      return session;
    },
  };
}
