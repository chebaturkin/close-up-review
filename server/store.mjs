import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { GUIDE, HOLD_TIME, HOUR, UPDATE_WINDOW, Problem, nextSlots, pageUrl, reviewText, submission, text } from '../web/domain.js';

export function openStore(config) {
  const db = new DatabaseSync(join(config.data, 'close-up.sqlite'), { timeout: 5000 });
  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS slots (id TEXT PRIMARY KEY, due INTEGER UNIQUE NOT NULL, open INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS reservations (
      id TEXT PRIMARY KEY, slot TEXT NOT NULL REFERENCES slots(id), guest TEXT NOT NULL,
      expires INTEGER NOT NULL, state TEXT NOT NULL CHECK(state IN ('held','booked','released')), invitation TEXT
    );
    CREATE UNIQUE INDEX IF NOT EXISTS occupied_slot ON reservations(slot) WHERE state IN ('held','booked');
    CREATE UNIQUE INDEX IF NOT EXISTS current_hold ON reservations(guest) WHERE state='held';
    CREATE TABLE IF NOT EXISTS bookings (
      id TEXT PRIMARY KEY, reservation TEXT UNIQUE NOT NULL REFERENCES reservations(id),
      guest TEXT NOT NULL, slot TEXT NOT NULL REFERENCES slots(id), stamp INTEGER NOT NULL, body TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS bookings_guest ON bookings(guest);
    CREATE TABLE IF NOT EXISTS referrals (
      guest TEXT PRIMARY KEY, booking TEXT UNIQUE NOT NULL REFERENCES bookings(id),
      public_example TEXT NOT NULL, invitation TEXT NOT NULL, activated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS assets (
      id TEXT PRIMARY KEY, booking TEXT NOT NULL REFERENCES bookings(id), kind TEXT NOT NULL,
      filename TEXT, bytes BLOB, length INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS booking_events (
      id INTEGER PRIMARY KEY, booking TEXT NOT NULL REFERENCES bookings(id), action TEXT NOT NULL, at INTEGER NOT NULL, actor TEXT NOT NULL
    );
  `);
  const query = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const write = (sql, ...args) => db.prepare(sql).run(...args);
  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = action(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function record(id, actor, authorOnly = false) {
    if (authorOnly && !actor.author) throw new Problem(403, 'Доступно только автору.');
    const row = query('SELECT * FROM bookings WHERE id=?', id);
    if (!row || (!actor.author && row.guest !== actor.id)) throw new Problem(404, 'Разбор недоступен.');
    return { row, value: JSON.parse(row.body) };
  }
  function publicView(value, author) {
    const { authorDraft, videoStage, holdId, ...visible } = value;
    if (visible.review) {
      const { videoId, ...review } = visible.review;
      visible.review = { ...review, video: mediaPath(videoId) };
    }
    if (author) visible.authorDraft = authorDraft;
    if (visible.update) {
      const { key, ...update } = visible.update;
      visible.update = update;
    }
    return visible;
  }
  function save(value, action, actor) {
    write('UPDATE bookings SET body=? WHERE id=?', JSON.stringify(value), value.id);
    addEvent(value.id, action, actor);
  }
  function addEvent(id, action, actor) {
    write('INSERT INTO booking_events (booking, action, at, actor) VALUES (?,?,?,?)', id, action, config.now(), actor.id);
  }
  function expired() { write("UPDATE reservations SET state='released' WHERE state='held' AND expires<=?", config.now()); }
  function holdView(hold) { return hold ? { id: hold.id, slotId: hold.slot, expires: hold.expires, due: hold.due } : null; }
  function mediaPath(id) { return `./api/assets/${id}`; }
  function insertImage(id, shot) {
    if (!shot) return null;
    const asset = randomUUID();
    write('INSERT INTO assets (id,booking,kind,bytes,length) VALUES (?,?,?,?,?)', asset, id, 'image', shot.buffer, shot.buffer.length);
    return { src: mediaPath(asset), markers: shot.markers };
  }
  function authorSlots() { return all('SELECT * FROM slots ORDER BY due').map((slot) => ({ ...slot, open: Boolean(slot.open) })); }
  if (config.seed && !query('SELECT id FROM slots LIMIT 1')) {
    for (const slot of nextSlots(config.now())) write('INSERT INTO slots VALUES (?,?,1)', slot.id, slot.due);
  }

  return {
    close: () => db.close(),
    activationCount: () => query('SELECT count(*) AS total FROM referrals').total,
    slots(actor) {
      const hold = query(`
        SELECT reservations.*, slots.due FROM reservations JOIN slots ON reservations.slot=slots.id
        WHERE guest=? AND state='held' AND expires>?`, actor.id, config.now());
      if (!actor.invited && !hold) return { slots: [], hold: null };
      const slots = all(`
        SELECT slots.id,slots.due FROM slots
        WHERE slots.open=1 AND due>? AND NOT EXISTS (
          SELECT 1 FROM reservations r WHERE r.slot=slots.id AND (r.state='booked' OR (r.state='held' AND r.expires>? AND r.guest<>?))
        ) ORDER BY due`, config.now(), config.now(), actor.id);
      return { slots, hold: holdView(hold) };
    },
    reserve(actor, id) {
      if (!actor.invited) throw new Problem(403, 'Для записи нужно действующее приглашение.');
      return transaction(() => {
        expired();
        const slot = query('SELECT * FROM slots WHERE id=?', id);
        const occupant = query("SELECT * FROM reservations WHERE slot=? AND state IN ('held','booked')", id);
        if (occupant?.guest === actor.id && occupant.state === 'held') return holdView({ ...occupant, due: slot.due });
        if (!slot?.open || slot.due <= config.now() || occupant) throw new Problem(409, 'Эта дата уже занята. Выберите другую.');
        write("UPDATE reservations SET state='released' WHERE guest=? AND state='held'", actor.id);
        const hold = { id: randomUUID(), slot: id, due: slot.due, expires: Math.min(config.now() + HOLD_TIME, slot.due) };
        write("INSERT INTO reservations VALUES (?,?,?,?,'held',?)", hold.id, id, actor.id, hold.expires, actor.inviteCode);
        return holdView(hold);
      });
    },
    confirm(actor, input, shot) {
      const form = submission(input);
      return transaction(() => {
        expired();
        const past = query('SELECT body FROM bookings WHERE reservation=? AND guest=?', input.holdId, actor.id);
        if (past) return publicView(JSON.parse(past.body), actor.author);
        const hold = query("SELECT * FROM reservations WHERE id=? AND guest=? AND state='held'", input.holdId, actor.id);
        if (!hold) throw new Problem(409, 'Резерв истёк. Выберите дату ещё раз; ввод сохранён.');
        const { due } = query('SELECT due FROM slots WHERE id=?', hold.slot);
        write("UPDATE reservations SET state='booked' WHERE id=?", hold.id);
        const value = {
          id: randomUUID(), holdId: hold.id, slotId: hold.slot, due, created: config.now(),
          status: 'confirmed', ...form, screenshot: null, review: null, update: null,
        };
        write('INSERT INTO bookings VALUES (?,?,?,?,?,?)', value.id, hold.id, actor.id, hold.slot, value.created, JSON.stringify(value));
        value.screenshot = insertImage(value.id, shot);
        save(value, 'confirmed', actor);
        if (hold.invitation && actor.id !== config.author) {
          write('INSERT OR IGNORE INTO referrals VALUES (?,?,?,?,?)', actor.id, value.id, GUIDE, hold.invitation, config.now());
        }
        return publicView(value, actor.author);
      });
    },
    mine: (actor) => all('SELECT body FROM bookings WHERE guest=? ORDER BY stamp DESC', actor.id)
      .map((row) => publicView(JSON.parse(row.body), false)),
    get: (actor, id) => publicView(record(id, actor).value, actor.author),
    queue(actor) {
      if (!actor.author) throw new Problem(403, 'Доступно только автору.');
      return { bookings: all('SELECT body FROM bookings').map((row) => publicView(JSON.parse(row.body), true))
        .sort((a, b) => (a.update?.due ?? a.extendedDue ?? a.due) - (b.update?.due ?? b.extendedDue ?? b.due)), slots: authorSlots() };
    },
    slot(actor, input) {
      if (!actor.author) throw new Problem(403, 'Доступно только автору.');
      return transaction(() => {
        const existing = input.id ? query('SELECT * FROM slots WHERE id=?', input.id) : null;
        if (existing) {
          write('UPDATE slots SET open=? WHERE id=?', input.open === true ? 1 : 0, input.id);
          return { ...existing, open: input.open === true };
        }
        if (input.id) throw new Problem(404, 'Слот недоступен.');
        if (!Number.isSafeInteger(input.due) || input.due <= config.now()) throw new Problem(400, 'Укажите дату в будущем.');
        if (query('SELECT id FROM slots WHERE due=?', input.due)) throw new Problem(409, 'На эту дату уже есть слот.');
        const slot = { id: randomUUID(), due: input.due, open: true };
        write('INSERT INTO slots VALUES (?,?,1)', slot.id, slot.due);
        return slot;
      });
    },
    update(actor, id, input, shot) {
      return transaction(() => {
        const { row, value } = record(id, actor);
        if (actor.id !== row.guest) throw new Problem(404, 'Разбор недоступен.');
        if (value.update) {
          if (input.key && input.key === value.update.key) return publicView(value, false);
          throw new Problem(409, 'Можно отправить только один обновлённый вариант.');
        }
        if (value.status !== 'issued' || value.review.issued + UPDATE_WINDOW <= config.now()) {
          throw new Problem(409, 'Срок отправки обновления уже прошёл.');
        }
        value.update = {
          key: text(input.key, 100, 'Ключ отправки'), url: pageUrl(input.url),
          note: text(input.note, 500, 'Что изменилось'), due: config.now() + 48 * HOUR, screenshot: insertImage(id, shot),
        };
        value.status = 'recheck';
        save(value, 'updated', actor);
        return publicView(value, false);
      });
    },
    act(actor, id, action, input) {
      return transaction(() => {
        const { value } = record(id, actor, true);
        if (action === 'start' && value.status === 'confirmed') value.status = 'working';
        else if (action === 'issue' && value.review) return publicView(value, true);
        else if (action === 'issue' && value.status === 'working') {
          if (!value.videoStage) throw new Problem(400, 'Загрузите видео в MP4.');
          value.review = { ...reviewText(input), videoId: value.videoStage, issued: config.now() };
          value.authorDraft = undefined;
          value.status = 'issued';
        } else if (action === 'draft' && value.status === 'working') {
          value.authorDraft = {
            comment: text(input.comment, 3000, 'Комментарий', true), edits: (input.edits ?? []).slice(0, 3).map((edit) => text(edit, 500, 'Правка')),
            videoReady: Boolean(value.videoStage),
          };
        } else if (action === 'answer' && value.status === 'recheck') {
          value.update.answer = text(input.comment, 1500, 'Ответ'); value.status = 'finished';
        } else if ((action === 'cancel' || action === 'extend') && ['confirmed', 'working'].includes(value.status)) {
          const reason = text(input.reason, 500, 'Причина');
          if (action === 'cancel') {
            value.status = 'cancelled'; value.cancelReason = reason;
            write('UPDATE slots SET open=0 WHERE id=?', value.slotId);
            write("UPDATE reservations SET state='released' WHERE id=?", value.holdId);
          } else {
            if (!Number.isSafeInteger(input.due) || input.due <= config.now()) throw new Problem(400, 'Укажите дату в будущем.');
            value.extendedDue = input.due; value.extensionReason = reason;
          }
        } else throw new Problem(409, 'Это действие сейчас недоступно.');
        save(value, action, actor);
        return publicView(value, true);
      });
    },
    checkUpload(actor, id) {
      if (record(id, actor, true).value.status !== 'working') throw new Problem(409, 'Сначала возьмите заявку в работу.');
    },
    attachVideo(actor, id, video, length) {
      return transaction(() => {
        const { value } = record(id, actor, true);
        if (value.status !== 'working') throw new Problem(409, 'Сначала возьмите заявку в работу.');
        const old = value.videoStage;
        if (old) write('DELETE FROM assets WHERE id=?', old);
        write('INSERT INTO assets (id,booking,kind,filename,length) VALUES (?,?,?,?,?)', video, id, 'video', `${video}.mp4`, length);
        value.videoStage = video;
        save(value, 'video', actor);
        return { src: mediaPath(video), old };
      });
    },
    asset(actor, id) {
      const asset = query('SELECT * FROM assets WHERE id=?', id);
      if (!asset) throw new Problem(404, 'Разбор недоступен.');
      const { value } = record(asset.booking, actor);
      if (asset.kind === 'video' && !actor.author && value.review?.videoId !== id) {
        throw new Problem(404, 'Разбор недоступен.');
      }
      return asset;
    },
  };
}
